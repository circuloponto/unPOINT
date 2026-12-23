/**
 * The separation backend contract. Object Study asks a replaceable backend to isolate a described sound from a passage;
 * the backend returns a target and a residual. The one implemented here talks to the local server in tools/separation.
 * A separation is an estimate: `verify` gathers practical checks, and none of them says that it is correct.
 */
import { decodeBlob } from '../audio/buffers';
import { encodeWav } from './wav';

export const DEFAULT_URL = 'http://127.0.0.1:8765';

export interface SepRequest { ch: Float32Array[]; sr: number; prompt: string; span?: [number, number]; predictSpans: boolean; candidates: number }
export interface SepResult { target: Float32Array[]; residual: Float32Array[]; sr: number; backend: string; model: string | null; device: string | null; seconds: number; note?: string }
export interface Health { ok: boolean; backend?: string; model?: string | null; device?: string; error?: string }

export async function health(url: string, signal?: AbortSignal): Promise<Health> {
  try {
    const r = await fetch(`${url.replace(/\/$/, '')}/health`, { signal });
    return (await r.json()) as Health;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'no answer' };
  }
}

const b64 = async (blob: Blob) => {
  const u = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type: 'audio/wav' }); };
const channels = async (b: Blob) => { const d = await decodeBlob(b); return { ch: Array.from({ length: d.numberOfChannels }, (_, c) => d.getChannelData(c).slice()), sr: d.sampleRate }; };

export async function separate(url: string, req: SepRequest, signal: AbortSignal): Promise<SepResult> {
  const audio = await b64(await encodeWav(req.ch, req.sr, [], { bits: 16 }));
  const r = await fetch(`${url.replace(/\/$/, '')}/separate`, {
    method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audio, prompt: req.prompt, span: req.span ?? null, predict_spans: req.predictSpans, candidates: req.candidates }),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error ?? `the server answered ${r.status}`);
  const t = await channels(fromB64(j.target));
  const s = await channels(fromB64(j.residual));
  return { target: t.ch, residual: s.ch, sr: t.sr, backend: j.backend, model: j.model, device: j.device, seconds: j.seconds, note: j.note };
}

export interface Check { label: string; value: string; warn?: boolean }

const energy = (ch: Float32Array[], a = 0, z = Infinity) => { let s = 0; for (const c of ch) for (let i = Math.max(0, a); i < Math.min(c.length, z); i++) s += c[i] * c[i]; return s; };

/** practical checks on a result; they describe what came back, not whether it is the sound that was asked for */
export function verify(res: SepResult, req: SepRequest): Check[] {
  const out: Check[] = [];
  const db = (e: number, n: number) => 10 * Math.log10(Math.max(1e-12, e / Math.max(1, n)));
  const n = res.target[0]?.length ?? 0;
  const et = energy(res.target);
  out.push({ label: 'the model returned a target', value: n > 0 ? 'yes' : 'no', warn: n === 0 });
  if (n > 0) {
    const level = db(et, n * res.target.length);
    out.push({ label: 'target energy', value: `${level.toFixed(1)} dB (mean square)`, warn: level < -70 });
    let pk = 0; for (const c of res.target) for (const v of c) if (Math.abs(v) > pk) pk = Math.abs(v);
    out.push({ label: 'target peak', value: `${(20 * Math.log10(Math.max(1e-9, pk))).toFixed(1)} dBFS`, warn: pk >= 0.999 || pk < 0.003 });
    if (pk >= 0.999) out.push({ label: 'clipped', value: 'the target reaches full scale', warn: true });
    if (pk < 0.003) out.push({ label: 'silent', value: 'the target is almost silent', warn: true });
    if (req.span) {
      const a = Math.floor(req.span[0] * res.sr), z = Math.floor(req.span[1] * res.sr);
      const outside = energy(res.target, 0, a) + energy(res.target, z);
      const share = et > 0 ? outside / et : 0;
      out.push({ label: 'target energy outside the chosen span', value: `${(share * 100).toFixed(0)}%`, warn: share > 0.3 });
    }
  }
  out.push({ label: 'a residual is available', value: res.residual[0]?.length ? 'yes' : 'no', warn: !res.residual[0]?.length });
  out.push({ label: 'backend', value: `${res.backend}${res.model ? ' · ' + res.model : ''}${res.device ? ' · ' + res.device : ''} · ${res.seconds} s` });
  if (res.note) out.push({ label: 'backend note', value: res.note, warn: true });
  return out;
}
