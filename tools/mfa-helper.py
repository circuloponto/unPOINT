#!/usr/bin/env python3
"""
Local helper for unPOINT's phonetic harvest: runs the Montreal Forced Aligner on a recording and a transcript.

It is optional. The app works without it (words and phones are then placed by hand).

Setup, once (see https://montreal-forced-aligner.readthedocs.io):
    conda create -n aligner -c conda-forge montreal-forced-aligner
    conda activate aligner
    mfa model download dictionary english_mfa
    mfa model download acoustic english_mfa

Run (leave it running while you use the app):
    python3 tools/mfa-helper.py            # listens on http://localhost:8765

Nothing leaves your machine. It only answers requests from this computer.
"""
import base64, json, os, shutil, subprocess, sys, tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = int(os.environ.get("PORT", "8765"))


def mfa_version():
    try:
        return subprocess.run(["mfa", "version"], capture_output=True, text=True, timeout=30).stdout.strip() or None
    except Exception:
        return None


def tts_engine():
    for e in ("say", "espeak-ng"):
        if shutil.which(e):
            return e
    return None


def tts_voices():
    try:
        if tts_engine() == "say":
            out = subprocess.run(["say", "-v", "?"], capture_output=True, text=True, timeout=20).stdout
            return [l.split("  ")[0].strip() for l in out.splitlines() if l.strip()]
        if tts_engine() == "espeak-ng":
            out = subprocess.run(["espeak-ng", "--voices"], capture_output=True, text=True, timeout=20).stdout
            return [l.split()[3] for l in out.splitlines()[1:] if len(l.split()) > 3]
    except Exception:
        pass
    return []


class H(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        if self.path.startswith("/voices"):
            return self._send(200, {"engine": tts_engine(), "voices": tts_voices()})
        if self.path.startswith("/health"):
            v = mfa_version()
            self._send(200, {"ok": bool(v), "mfa": v, "note": None if v else "the `mfa` command was not found: activate the environment MFA is installed in"})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path.startswith("/tts"):
            return self._tts()
        if not self.path.startswith("/align"):
            return self._send(404, {"error": "not found"})
        tmp = tempfile.mkdtemp(prefix="unpoint-align-")
        try:
            n = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(n))
            corpus, out = os.path.join(tmp, "corpus"), os.path.join(tmp, "out")
            os.makedirs(corpus)
            with open(os.path.join(corpus, "take.wav"), "wb") as f:
                f.write(base64.b64decode(req["audio"]))
            with open(os.path.join(corpus, "take.lab"), "w", encoding="utf-8") as f:
                f.write(req.get("transcript", "").strip())
            d, a = req.get("dictionary") or "english_mfa", req.get("acoustic") or "english_mfa"
            cmd = ["mfa", "align", "--clean", "--single_speaker", "--output_format", "json", corpus, d, a, out]
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
            files = [x for x in os.listdir(out)] if os.path.isdir(out) else []
            js = [x for x in files if x.endswith(".json")]
            if p.returncode != 0 or not js:
                tail = (p.stderr or p.stdout or "").strip().splitlines()[-6:]
                return self._send(500, {"error": "MFA could not align this: " + " | ".join(tail)})
            with open(os.path.join(out, js[0]), encoding="utf-8") as f:
                self._send(200, json.load(f))
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": str(e)})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def _tts(self):
        """Speech to a WAV file you can keep: macOS `say`, or espeak-ng where that is installed."""
        tmp = tempfile.mkdtemp(prefix="unpoint-tts-")
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            text, voice = (req.get("text") or "").strip(), (req.get("voice") or "").strip()
            if not text:
                return self._send(400, {"error": "no text"})
            eng, out = tts_engine(), os.path.join(tmp, "take.wav")
            if eng == "say":
                cmd = ["say", "-o", out, "--data-format=LEI16@44100"] + (["-v", voice] if voice else []) + ["--", text]
            elif eng == "espeak-ng":
                cmd = ["espeak-ng", "-w", out] + (["-v", voice] if voice else []) + ["--", text]
            else:
                return self._send(500, {"error": "no speech engine found: install espeak-ng, or use macOS"})
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
            if p.returncode != 0 or not os.path.exists(out):
                return self._send(500, {"error": (p.stderr or "the speech engine produced nothing").strip()[:300]})
            with open(out, "rb") as f:
                self._send(200, {"audio": base64.b64encode(f.read()).decode(), "engine": eng, "voice": voice})
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": str(e)})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    print(f"unPOINT alignment helper on http://localhost:{PORT} (MFA: {mfa_version() or 'not found'})", file=sys.stderr)
    HTTPServer(("127.0.0.1", PORT), H).serve_forever()
