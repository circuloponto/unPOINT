/**
 * Alignment of a transcript to a recording: when each word, and each phone, is said.
 * The app never depends on it. A provider is an optional helper running on your own machine (the Montreal Forced Aligner
 * needs Python and its models, so it cannot run in a browser tab); with no helper, words and phones are placed by hand.
 * Whatever a provider returns is a first estimate to be corrected by ear.
 */
import { encodeWav } from './wav';

export interface AlignedWord { w: string; a: number; b: number }
export interface AlignedPhone { p: string; a: number; b: number }
export interface AlignmentResult { words: AlignedWord[]; phones: AlignedPhone[]; provider: string; model?: string }

export interface AlignmentProvider {
  readonly name: string;
  /** says whether the provider can be reached at all */
  check(): Promise<{ ok: boolean; note: string }>;
  align(input: { channels: Float32Array[]; sampleRate: number; transcript: string; language?: string }): Promise<AlignmentResult>;
}

/** MFA marks speech it could not match with these labels */
const UNSURE = new Set(['spn', '<unk>', 'unk', 'noise', 'ns']);
const SILENCE = new Set(['', 'sil', 'sp', '<eps>', 'silence']);

/** a phone the user should check before trusting: unmatched speech, or too short to be a real articulation */
export const doubtful = (p: { p: string; a: number; b: number }) => UNSURE.has(p.p.toLowerCase()) || p.b - p.a < 0.025;
export const isSilence = (p: string) => SILENCE.has(p.toLowerCase());

/** reads the JSON that `mfa align --output_format json` writes (or the same shape from another aligner) */
export function parseAlignment(j: unknown, provider: string, model?: string): AlignmentResult {
  const o = j as { words?: AlignedWord[]; phones?: AlignedPhone[]; tiers?: Record<string, { entries?: [number, number, string][] }> };
  if (o.words || o.phones) return { words: o.words ?? [], phones: o.phones ?? [], provider, model };
  const t = o.tiers ?? {};
  const tier = (k: string) => (t[k]?.entries ?? []).map(([a, b, l]) => ({ a: +a, b: +b, l: String(l) }));
  const w = tier('words').filter((x) => !isSilence(x.l)).map((x) => ({ w: x.l, a: x.a, b: x.b }));
  const p = tier('phones').filter((x) => !isSilence(x.l)).map((x) => ({ p: x.l, a: x.a, b: x.b }));
  if (!w.length && !p.length) throw new Error('the helper answered, but with no words or phones in it');
  return { words: w, phones: p, provider, model };
}

const b64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** the helper in tools/mfa-helper.py, which runs the Montreal Forced Aligner on this machine */
export class LocalHelper implements AlignmentProvider {
  readonly name = 'Montreal Forced Aligner (local helper)';
  constructor(private url: string, private dictionary: string, private acoustic: string) {}
  private base() { return this.url.replace(/\/+$/, ''); }
  async check() {
    try {
      const r = await fetch(`${this.base()}/health`, { signal: AbortSignal.timeout(2500) });
      const j = (await r.json()) as { ok?: boolean; mfa?: string; note?: string };
      return j.ok ? { ok: true, note: j.mfa ? `helper ready (MFA ${j.mfa})` : 'helper ready' } : { ok: false, note: j.note ?? 'the helper answered but says it is not ready' };
    } catch {
      return { ok: false, note: `no helper answers at ${this.base()}. Start it with: python3 tools/mfa-helper.py` };
    }
  }
  async align(i: { channels: Float32Array[]; sampleRate: number; transcript: string; language?: string }) {
    const n = i.channels[0]?.length ?? 0;
    const mono = new Float32Array(n);
    for (const c of i.channels) for (let k = 0; k < n; k++) mono[k] += c[k] / i.channels.length;
    if (n / i.sampleRate > 600) throw new Error('that recording is longer than 10 minutes; harvest a shorter passage first');
    const wav = new Uint8Array(await encodeWav([mono], i.sampleRate).arrayBuffer());
    const r = await fetch(`${this.base()}/align`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: b64(wav), transcript: i.transcript, language: i.language, dictionary: this.dictionary, acoustic: this.acoustic }),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) throw new Error((j as { error?: string } | null)?.error ?? `the helper failed (${r.status})`);
    return parseAlignment(j, this.name, this.acoustic);
  }
}
