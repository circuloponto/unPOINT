/**
 * Disk copy: everything the app keeps in the browser's storage is also written to a folder on the computer
 * (~/unPOINT-data), through the server the app is started with (see store-server.js). The browser may clear its
 * storage, for example when the disk is nearly full; at the next start whatever the browser lacks is brought back
 * from the folder, before the app reads anything.
 *
 * Nothing is asked of the user: no folder to choose, no permission. Without that server (a plain web host) this
 * does nothing.
 */
import type { IDBPDatabase } from 'idb';
import { create } from 'zustand';

type Db = IDBPDatabase<unknown>;
const STORES = ['session', 'sounds', 'audio', 'peaks', 'corpus', 'refaudio', 'clatter', 'clatterfiles', 'capmeta', 'capsrc', 'soundmap'] as const;
/** stores whose records carry their own key */
const KEYED = new Set(['sounds', 'capmeta']);
const H = { 'x-unpoint': '1' };

export const useDisk = create<{ on: boolean; root: string; note: string; error: string; restored: number; waiting: number }>(() => ({ on: false, root: '', note: '', error: '', restored: 0, waiting: 0 }));
const setD = (p: Partial<ReturnType<typeof useDisk.getState>>) => useDisk.setState(p);

let on = false;
let raw: (() => Promise<Db>) | null = null;

/* ---------- turning a record into a file and back ---------- */

const EXT: Record<string, string> = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/ogg': 'ogg',
  'audio/webm': 'webm', 'audio/aiff': 'aif', 'audio/x-aiff': 'aif',
};
const TYPE: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', webm: 'audio/webm', aif: 'audio/aiff', bin: '' };
const ARR = { f32: Float32Array, f64: Float64Array, u8: Uint8Array, i16: Int16Array, i32: Int32Array, u32: Uint32Array } as const;
type ArrKind = keyof typeof ARR;
const kindOf = (x: unknown): ArrKind | null => {
  for (const k of Object.keys(ARR) as ArrKind[]) if (x instanceof ARR[k]) return k;
  return null;
};

/** audio stays an ordinary audio file; other records are JSON, with their number arrays appended as raw bytes */
function pack(v: unknown): { body: Blob; ext: string } {
  if (v instanceof Blob) return { body: v, ext: EXT[v.type.split(';')[0]] ?? 'bin' };
  const parts: ArrayBuffer[] = [];
  let off = 0;
  const json = JSON.stringify(v === undefined ? null : v, (_k, x: unknown) => {
    const kind = kindOf(x);
    if (!kind) return x;
    const a = x as Float32Array;
    const buf = a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength) as ArrayBuffer;
    const ref = { $bin: kind, o: off, n: buf.byteLength };
    parts.push(buf);
    off += buf.byteLength;
    return ref;
  });
  if (!parts.length) return { body: new Blob([json], { type: 'application/json' }), ext: 'json' };
  const head = new TextEncoder().encode(json);
  const len = new Uint32Array([head.byteLength]);
  return { body: new Blob([len, head, ...parts]), ext: 'pack' };
}

async function unpack(ext: string, body: Blob): Promise<unknown> {
  if (ext === 'json') return JSON.parse(await body.text());
  if (ext !== 'pack') return new Blob([body], { type: TYPE[ext] ?? '' });
  const buf = await body.arrayBuffer();
  const n = new Uint32Array(buf.slice(0, 4))[0];
  const base = 4 + n;
  const json = new TextDecoder().decode(new Uint8Array(buf, 4, n));
  return JSON.parse(json, (_k, x: unknown) => {
    const r = x as { $bin?: ArrKind; o?: number; n?: number } | null;
    if (r && typeof r === 'object' && typeof r.$bin === 'string' && r.$bin in ARR && typeof r.o === 'number' && typeof r.n === 'number') return new (ARR[r.$bin] as Float32ArrayConstructor)(buf.slice(base + r.o, base + r.o + r.n));
    return x;
  });
}

/* ---------- talking to the server ---------- */

const url = (op: string, s: string, k?: string, ext?: string) => `/__store/${op}?s=${encodeURIComponent(s)}${k !== undefined ? `&k=${encodeURIComponent(k)}` : ''}${ext ? `&ext=${ext}` : ''}`;
async function listDisk(s: string): Promise<{ k: string; ext: string }[]> {
  const r = await fetch(url('list', s), { headers: H, cache: 'no-store' });
  if (!r.ok) throw new Error(`list ${s}: ${r.status}`);
  return (await r.json()) as { k: string; ext: string }[];
}

/* ---------- following the app's writes ---------- */

type Job = { s: string; k: string; del?: boolean; clear?: boolean };
const jobs = new Map<string, Job>();
let working = false;
let retry = 0;

async function run(j: Job) {
  if (j.clear) {
    for (const f of await listDisk(j.s)) await fetch(url('del', j.s, f.k), { method: 'DELETE', headers: H });
    return;
  }
  if (j.del) {
    const r = await fetch(url('del', j.s, j.k), { method: 'DELETE', headers: H });
    if (!r.ok) throw new Error(`delete: ${r.status}`);
    return;
  }
  // read at the moment of writing: always the newest value, and nothing large waits in memory
  const v = await (await raw!()).get(j.s, j.k);
  if (v === undefined) return;
  const { body, ext } = pack(v);
  const r = await fetch(url('put', j.s, j.k, ext), { method: 'PUT', headers: H, body });
  if (!r.ok) {
    let why = String(r.status);
    try { why = ((await r.json()) as { error?: string }).error ?? why; } catch { /* */ }
    throw new Error(why);
  }
}

async function work() {
  if (working || !on) return;
  working = true;
  try {
    while (jobs.size) {
      const [id, j] = jobs.entries().next().value as [string, Job];
      jobs.delete(id);
      try { await run(j); if (useDisk.getState().error) { setD({ error: '' }); banner(null); } }
      catch (e) {
        // kept for later: the server may be stopped, or the disk full
        if (!jobs.has(id)) jobs.set(id, j);
        setD({ error: `the disk copy is behind (${e instanceof Error ? e.message : String(e)}): ${jobs.size} to write`, waiting: jobs.size });
        banner(`unPOINT: ${useDisk.getState().error}. Your work is still in the browser, but not yet safe on the disk.`);
        window.clearTimeout(retry);
        retry = window.setTimeout(() => void work(), 15000);
        return;
      }
      setD({ waiting: jobs.size });
    }
  } finally { working = false; }
}
const add = (j: Job) => {
  if (!on) return;
  jobs.set(`${j.s}\n${j.clear ? '*' : j.k}`, j);
  window.setTimeout(() => void work(), 200);
};

/** called by the storage layer after each write */
export const diskPut = (s: string, k: string) => add({ s, k });
export const diskDel = (s: string, k: string) => add({ s, k, del: true });
export const diskClear = (s: string) => add({ s, k: '', clear: true });

/* ---------- small settings (presets, liked chains…) ---------- */

const localKeys = () => { const out: string[] = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('unpoint')) out.push(k); } return out; };
const localNow = () => JSON.stringify(Object.fromEntries(localKeys().sort().map((k) => [k, localStorage.getItem(k)])));
let localSent = '';
async function saveLocal() {
  if (!on) return;
  const now = localNow();
  if (now === localSent) return;
  try {
    const r = await fetch(url('put', 'local', 'all', 'json'), { method: 'PUT', headers: H, body: now });
    if (r.ok) localSent = now;
  } catch { /* next time */ }
}

/* ---------- start ---------- */

function banner(text: string | null) {
  let el = document.getElementById('disk-note');
  if (!text) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'disk-note';
    el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99;padding:8px 12px;font:12px/1.4 ui-monospace,monospace;background:#111;color:#eee;border-top:1px solid #555';
    document.body.appendChild(el);
  }
  el.textContent = text;
}

/** is the disk copy there? Brings the small settings back before any screen reads them. */
export async function startDisk(): Promise<void> {
  try {
    const c = new AbortController();
    const t = window.setTimeout(() => c.abort(), 2500);
    const r = await fetch('/__store/ping', { headers: H, cache: 'no-store', signal: c.signal });
    window.clearTimeout(t);
    const j = r.ok ? ((await r.json()) as { ok?: boolean; root?: string }) : null;
    if (!j?.ok) return;
    on = true;
    setD({ on: true, root: j.root ?? '' });
  } catch { return; }
  try {
    const r = await fetch(url('get', 'local', 'all'), { headers: H, cache: 'no-store' });
    if (r.ok) {
      const kept = (await r.json()) as Record<string, string | null>;
      for (const [k, v] of Object.entries(kept)) if (v !== null && localStorage.getItem(k) === null) localStorage.setItem(k, v);
    }
  } catch { /* nothing kept yet */ }
  localSent = '';
  window.setInterval(() => void saveLocal(), 10000);
  document.addEventListener('visibilitychange', () => void saveLocal());
}

/** before the app reads its storage: what the browser lacks comes back from the disk, what the disk lacks is written to it */
export async function restoreFromDisk(open: () => Promise<Db>): Promise<void> {
  raw = open;
  if (!on) return;
  let back = 0;
  try {
    const d = await open();
    for (const s of STORES) {
      let files: { k: string; ext: string }[];
      try { files = await listDisk(s); } catch { continue; }
      const have = new Set((await d.getAllKeys(s)).map(String));
      const lost = files.filter((f) => !have.has(f.k));
      const onDisk = new Set(files.map((f) => f.k));
      for (let i = 0; i < lost.length; i++) {
        const f = lost[i];
        if (i % 5 === 0) banner(`unPOINT: the browser storage lacks things that are on the disk. Bringing them back (${s}: ${i + 1} of ${lost.length}). Please wait…`);
        try {
          const r = await fetch(url('get', s, f.k), { headers: H, cache: 'no-store' });
          if (!r.ok) continue;
          const v = await unpack(r.headers.get('X-Ext') ?? f.ext, await r.blob());
          if (KEYED.has(s)) await d.put(s, v);
          else await d.put(s, v, f.k);
          back++;
        } catch (e) { console.error('unPOINT: could not bring back from the disk', s, f.k, e); }
      }
      // what is only in the browser so far is written to the disk (in the background)
      for (const k of have) if (!onDisk.has(k)) add({ s, k });
    }
  } catch (e) {
    console.error('unPOINT: the disk copy could not be read', e);
    setD({ error: `the disk copy could not be read: ${e instanceof Error ? e.message : String(e)}` });
  }
  banner(null);
  setD({ restored: back, note: back ? `${back} items were brought back from the disk copy` : '' });
}
