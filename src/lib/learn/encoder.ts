/* Learning: the pretrained audio encoder (CLAP, the "htsat-unfused" model, 8-bit weights of about 35 MB).
   It runs in this browser. The model is downloaded once from huggingface.co and then kept by the browser; the audio is
   never sent anywhere. It turns five seconds of sound into 512 numbers that say what the sound is like; it is a
   listener's ear of a general kind, not a judge of anything. */

export const ENC_VERSION = 'clap-htsat-unfused-q8';
export const ENC_DIMS = 512;
const MODEL = 'Xenova/clap-htsat-unfused';
const RATE = 48000;
const WIN = 5;
export const ENC_HOP = 2.5;

/** one row of 512 numbers for every 2.5 s of the excerpt (each row listens to 5 s) */
export interface Emb { version: string; hop: number; n: number; data: number[] }

type Enc = { processor: (a: Float32Array) => Promise<Record<string, unknown>>; model: (x: Record<string, unknown>) => Promise<{ audio_embeds: { data: ArrayLike<number> } }> };
let enc: Promise<Enc> | null = null;

/** loads the encoder (the first time this downloads the model); say reports what is happening */
export function loadEncoder(say: (text: string) => void): Promise<Enc> {
  if (!enc) {
    enc = (async () => {
      say('loading the encoder…');
      const T = await import('@huggingface/transformers');
      const progress = (p: unknown) => {
        const q = p as { status?: string; file?: string; progress?: number };
        if (q.status === 'progress' && typeof q.progress === 'number') say(`downloading the encoder: ${q.file ?? ''} ${Math.round(q.progress)}%`);
      };
      const processor = (await T.AutoProcessor.from_pretrained(MODEL, { progress_callback: progress })) as unknown as Enc['processor'];
      const model = (await T.ClapAudioModelWithProjection.from_pretrained(MODEL, { dtype: 'q8', progress_callback: progress })) as unknown as Enc['model'];
      return { processor, model };
    })();
    // a failed load (no connection) can be tried again
    enc.catch(() => { enc = null; });
  }
  return enc;
}

/** the excerpt as one channel at the rate the encoder expects */
async function mono48(buf: AudioBuffer, start: number, end: number) {
  const dur = Math.max(0.1, Math.min(end, start + 180) - start);
  const off = new OfflineAudioContext(1, Math.ceil(dur * RATE), RATE);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start(0, start, dur);
  return (await off.startRendering()).getChannelData(0);
}

/** the rows of an excerpt (at most its first three minutes); step is called before each window */
export async function embed(buf: AudioBuffer, start: number, end: number, say: (text: string) => void, label = ''): Promise<Emb> {
  const { processor, model } = await loadEncoder(say);
  const x = await mono48(buf, start, end);
  const win = WIN * RATE, hop = ENC_HOP * RATE;
  const n = Math.max(1, Math.ceil((x.length - win) / hop) + 1);
  const data: number[] = [];
  for (let k = 0; k < n; k++) {
    say(`encoding ${label} · ${k + 1} of ${n}`);
    // let the screen breathe between windows
    await new Promise((r) => setTimeout(r, 0));
    const a = Math.min(k * hop, Math.max(0, x.length - win));
    const out = await model(await processor(x.slice(a, Math.min(x.length, a + win))));
    const e = out.audio_embeds.data;
    let norm = 0;
    for (let i = 0; i < ENC_DIMS; i++) norm += e[i] * e[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < ENC_DIMS; i++) data.push(Math.round((e[i] / norm) * 10000) / 10000);
  }
  return { version: ENC_VERSION, hop: ENC_HOP, n, data };
}

const rowOf = (m: Emb, k: number) => m.data.slice(k * ENC_DIMS, (k + 1) * ENC_DIMS);
const cos = (a: number[], b: number[]) => { let s = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return s / (Math.sqrt(na * nb) || 1); };

/** the average row: what the excerpt as a whole is like */
export function meanRow(m: Emb): number[] {
  const out = new Array<number>(ENC_DIMS).fill(0);
  for (let k = 0; k < m.n; k++) for (let i = 0; i < ENC_DIMS; i++) out[i] += m.data[k * ENC_DIMS + i] / m.n;
  return out;
}
/** how alike two excerpts are to the encoder: 1 the same, 0 unrelated */
export const alike = (a: Emb, b: Emb) => cos(meanRow(a), meanRow(b));

export const EMB_DEV_NAMES = ['encoder: drift from start to end', 'encoder: average change between windows', 'encoder: largest change between windows', 'encoder: recurrence', 'encoder: variety'];
/** how the excerpt moves in the encoder's space over time: five numbers */
export function embDev(m: Emb): number[] {
  const rows = Array.from({ length: m.n }, (_, k) => rowOf(m, k));
  if (m.n < 2) return [0, 0, 0, 0, 0];
  const third = Math.max(1, Math.floor(m.n / 3));
  const avg = (rs: number[][]) => rs[0].map((_, i) => rs.reduce((s, r) => s + r[i], 0) / rs.length);
  const drift = 1 - cos(avg(rows.slice(0, third)), avg(rows.slice(m.n - third)));
  const steps = rows.slice(1).map((r, i) => 1 - cos(r, rows[i]));
  let rec = 0, cnt = 0;
  for (let i = 0; i < m.n; i++) for (let j = i + 2; j < m.n; j++) { cnt++; if (cos(rows[i], rows[j]) > 0.9) rec++; }
  const mean = meanRow(m);
  const variety = rows.reduce((s, r) => s + (1 - cos(r, mean)), 0) / m.n;
  return [drift, steps.reduce((s, v) => s + v, 0) / steps.length, Math.max(...steps), cnt ? rec / cnt : 0, variety];
}

/** 512 numbers brought down to 16 by a fixed random projection, so a model trained on a few comparisons is not drowned in numbers */
let proj: number[][] | null = null;
export function project(v: number[]): number[] {
  if (!proj) {
    let s = 20261231;
    const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    proj = Array.from({ length: 16 }, () => Array.from({ length: ENC_DIMS }, () => (r() + r() + r() + r() - 2) * 1.7));
  }
  return proj.map((p) => p.reduce((acc, w, i) => acc + w * v[i], 0));
}
