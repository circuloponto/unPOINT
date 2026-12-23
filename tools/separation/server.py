#!/usr/bin/env python3
"""
A small local server that lets unPOINT's Object Study ask for a sound to be isolated from a passage.

  python server.py --mock                      # plumbing test, no model: returns the chosen time span as the target
  python server.py --model facebook/sam-audio-small --device auto

It listens on 127.0.0.1 only; audio never leaves this computer. The real backend needs the SAM Audio package and its
(gated) checkpoints: see README.md. The SAM Audio calls below follow that project's README; if your installed version
differs, this is the one place to adjust.
"""
import argparse, base64, io, json, struct, sys, tempfile, threading, time, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOCK = threading.Lock()
STATE = {"backend": "mock", "model": None, "device": "cpu", "obj": None}


def read_wav(b):
    """16-bit PCM wav bytes -> (list of channel lists of floats, sample rate)"""
    with wave.open(io.BytesIO(b)) as w:
        n, ch, sr, sw = w.getnframes(), w.getnchannels(), w.getframerate(), w.getsampwidth()
        if sw != 2:
            raise ValueError("send 16-bit PCM")
        raw = w.readframes(n)
    vals = struct.unpack("<%dh" % (len(raw) // 2), raw)
    return [[v / 32768.0 for v in vals[c::ch]] for c in range(ch)], sr


def write_wav(chans, sr):
    n = len(chans[0])
    out = bytearray()
    for i in range(n):
        for c in chans:
            out += struct.pack("<h", max(-32768, min(32767, int(c[i] * 32767))))
    bio = io.BytesIO()
    with wave.open(bio, "wb") as w:
        w.setnchannels(len(chans)); w.setsampwidth(2); w.setframerate(sr); w.writeframes(bytes(out))
    return bio.getvalue()


def separate_mock(audio_b64, prompt, span, opts):
    """no model: with a span, the target is that stretch of time; without one, it is the part of the sound below about 800 Hz"""
    import math
    chans, sr = read_wav(base64.b64decode(audio_b64))
    n = len(chans[0])
    fade = int(0.01 * sr)
    tgt, res = [], []
    alpha = 1 - math.exp(-2 * math.pi * 800 / sr)
    for c in chans:
        if span:
            a, z = int(span[0] * sr), int(span[1] * sr)
            t = [0.0] * n
            for i in range(max(0, a), min(n, z)):
                g = min(1.0, (i - a) / fade if fade else 1.0, (z - i) / fade if fade else 1.0)
                t[i] = c[i] * max(0.0, g)
        else:
            t, y = [0.0] * n, 0.0
            for i in range(n):
                y += alpha * (c[i] - y)
                t[i] = y
        tgt.append(t); res.append([c[i] - t[i] for i in range(n)])
    note = "MOCK: nothing was separated. " + ("The target is only the time span you chose." if span else "The target is only the part of the sound below 800 Hz.")
    return write_wav(tgt, sr), write_wav(res, sr), sr, {"note": note}


def load_real(model_name, device):
    import torch
    from sam_audio import SAMAudio, SAMAudioProcessor
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else ("mps" if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available() else "cpu")
    model = SAMAudio.from_pretrained(model_name)
    processor = SAMAudioProcessor.from_pretrained(model_name)
    model = model.eval().to(device)
    STATE.update(backend="sam-audio", model=model_name, device=device, obj=(model, processor, torch))


def separate_real(audio_b64, prompt, span, opts):
    model, processor, torch = STATE["obj"]
    import torchaudio
    dev = STATE["device"]
    with tempfile.NamedTemporaryFile(suffix=".wav") as f:
        f.write(base64.b64decode(audio_b64)); f.flush()
        kw = {"audios": [f.name], "descriptions": [prompt]}
        if span:
            kw["anchors"] = [[["+", float(span[0]), float(span[1])]]]
        batch = processor(**kw).to(dev)
        with torch.inference_mode():
            result = model.separate(batch, predict_spans=bool(opts.get("predict_spans")), reranking_candidates=int(opts.get("candidates", 1)))
    sr = processor.audio_sampling_rate
    outs = []
    for t in (result.target, result.residual):
        t = t.detach().float().cpu()
        if t.dim() == 1:
            t = t.unsqueeze(0)
        bio = io.BytesIO()
        torchaudio.save(bio, t, sr, format="wav", encoding="PCM_S", bits_per_sample=16)
        outs.append(bio.getvalue())
    return outs[0], outs[1], sr, {}


class H(BaseHTTPRequestHandler):
    def _cors(self):
        o = self.headers.get("Origin", "")
        if o.startswith("http://localhost") or o.startswith("http://127.0.0.1"):
            self.send_header("Access-Control-Allow-Origin", o)
            self.send_header("Access-Control-Allow-Headers", "content-type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _json(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self._cors()
        self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def do_GET(self):
        if self.path.startswith("/health"):
            self._json(200, {"ok": True, "backend": STATE["backend"], "model": STATE["model"], "device": STATE["device"]})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self.path.startswith("/separate"):
            self._json(404, {"error": "not found"}); return
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            span = body.get("span")
            t0 = time.time()
            with LOCK:
                fn = separate_mock if STATE["backend"] == "mock" else separate_real
                tgt, res, sr, extra = fn(body["audio"], body.get("prompt", ""), span, body)
            self._json(200, {"target": base64.b64encode(tgt).decode(), "residual": base64.b64encode(res).decode(), "sampleRate": sr,
                             "backend": STATE["backend"], "model": STATE["model"], "device": STATE["device"], "seconds": round(time.time() - t0, 2), **extra})
        except Exception as e:  # report, never crash the server
            self._json(500, {"error": "%s: %s" % (type(e).__name__, e)})

    def log_message(self, *a):
        sys.stderr.write("[separation] " + (a[0] % a[1:]) + "\n")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--model", default="facebook/sam-audio-small")
    ap.add_argument("--device", default="auto", help="auto, cuda, mps or cpu")
    ap.add_argument("--mock", action="store_true", help="no model: returns the selected time span, to test the connection")
    a = ap.parse_args()
    if not a.mock:
        print("loading", a.model, "(first run downloads the checkpoint)...", flush=True)
        load_real(a.model, a.device)
    print("ready:", STATE["backend"], STATE["model"], STATE["device"], "on http://127.0.0.1:%d" % a.port, flush=True)
    ThreadingHTTPServer(("127.0.0.1", a.port), H).serve_forever()
