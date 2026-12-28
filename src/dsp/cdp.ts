/**
 * CDP (Composers' Desktop Project) programs compiled to WebAssembly with Emscripten (Tier C).
 *
 * The wasm build itself is made OFFLINE by scripts/build-cdp.sh and placed in public/cdp/ (cdp.js + cdp.wasm).
 * Until that exists these modules appear in the palette and explain what is missing instead of failing silently.
 * Contract with the build: cdp.js is an ES module whose default export is an Emscripten factory (MODULARIZE,
 * EXPORT_ES6, EXPORTED_RUNTIME_METHODS=FS,callMain), and every CDP program is reachable as
 * `callMain([group, program, mode, infile, outfile, ...args])` on a virtual file system.
 *
 * Programs are listed in CDP_PROGRAMS. The command lines below follow the CDP manual's conventions but are NOT
 * verified against a real build: check each against the binary once public/cdp exists, then add more rows.
 */
import { encodeWav } from '../lib/wav';
import { P, SEL, mk } from './spectral';
import type { Audio, ModuleDef, PaletteTab, Values } from './types';

interface CdpFactory {
  FS: { writeFile(p: string, d: Uint8Array): void; readFile(p: string): Uint8Array; unlink(p: string): void };
  callMain(args: string[]): number;
}
let loading: Promise<CdpFactory> | null = null;

async function loadCdp(): Promise<CdpFactory> {
  if (!loading) {
    loading = (async () => {
      const url = `${import.meta.env.BASE_URL}cdp/cdp.js`;
      const head = await fetch(url, { method: 'HEAD' });
      // a dev server answers a missing file with the app's page (status 200): only a script counts as the build
      if (!head.ok || !/javascript|ecmascript/.test(head.headers.get('content-type') ?? '')) throw new Error('CDP is not built yet: run scripts/build-cdp.sh (needs the Emscripten SDK and the CDP sources) and put cdp.js and cdp.wasm in public/cdp/');
      const mod = await import(/* @vite-ignore */ url);
      return (await mod.default({ noInitialRun: true, locateFile: (f: string) => `${import.meta.env.BASE_URL}cdp/${f}` })) as CdpFactory;
    })();
    loading.catch(() => { loading = null; });
  }
  return loading;
}

/** minimal WAV reader for what CDP writes back: 16/24-bit PCM or 32-bit float */
function readWav(b: Uint8Array): Audio {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 12;
  let ch = 1; let sr = 44100; let bits = 16; let fmt = 1;
  let data: [number, number] | null = null;
  while (p + 8 <= b.length) {
    const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    const sz = dv.getUint32(p + 4, true);
    if (id === 'fmt ') { fmt = dv.getUint16(p + 8, true); ch = dv.getUint16(p + 10, true); sr = dv.getUint32(p + 12, true); bits = dv.getUint16(p + 22, true); }
    if (id === 'data') { data = [p + 8, Math.min(sz, b.length - p - 8)]; break; }
    p += 8 + sz + (sz & 1);
  }
  if (!data) throw new Error('CDP: the output file has no audio');
  const bytes = bits / 8;
  const frames = Math.floor(data[1] / (bytes * ch));
  const out = Array.from({ length: ch }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) {
    const o = data[0] + (i * ch + c) * bytes;
    out[c][i] = fmt === 3 ? dv.getFloat32(o, true) : bits === 16 ? dv.getInt16(o, true) / 32768 : bits === 24 ? ((dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getInt8(o + 2) << 16)) / 8388608) : dv.getInt32(o, true) / 2147483648;
  }
  return { ch: out, sr };
}

interface CdpProgram {
  id: string;
  tab: PaletteTab;
  name: string;
  blurb: string;
  about: string;
  /** command words before the files, e.g. ['modify', 'speed', '1'] */
  cmd: string[];
  /** numeric parameters appended after the files, in order */
  args: { id: string; label: string; min: number; max: number; step: number; def: number }[];
  /** true when CDP wants a mono input */
  mono?: boolean;
}

export const CDP_PROGRAMS: CdpProgram[] = [
  { id: 'cdp-speed', tab: 'time', name: 'CDP · speed', blurb: 'change speed and pitch together (CDP modify speed)', about: 'CDP\'s tape-speed change. Needs the CDP wasm build.', cmd: ['modify', 'speed', '1'], args: [{ id: 'ratio', label: 'Speed ratio', min: 0.1, max: 8, step: 0.01, def: 1.5 }] },
  { id: 'cdp-multiply', tab: 'distort', name: 'CDP · waveset multiply', blurb: 'waveset multiplication (CDP distort multiply)', about: 'CDP\'s own waveset multiply, for comparison with the built-in waveset operations. Needs the CDP wasm build.', cmd: ['distort', 'multiply'], args: [{ id: 'n', label: 'Multiply by', min: 2, max: 16, step: 1, def: 2 }], mono: true },
  { id: 'cdp-avrg', tab: 'spectral', name: 'CDP · blur average', blurb: 'spectral blur by averaging (CDP blur avrg)', about: 'CDP\'s spectral blur. Needs the CDP wasm build.', cmd: ['blur', 'avrg'], args: [{ id: 'n', label: 'Window count', min: 2, max: 64, step: 1, def: 8 }] },
];

function cdpModule(p: CdpProgram): ModuleDef {
  return mk(
    p.id, p.tab, p.name, p.blurb, `${p.about} (Runs the original C program compiled to WebAssembly.)`,
    [SEL('src', 'Status', 'info', [['info', 'needs public/cdp/cdp.wasm (see scripts/build-cdp.sh)']]), ...p.args.map((a) => P(a.id, a.label, a.min, a.max, a.step, a.def))],
    (v: Values) => p.args.map((a) => `${a.label} ${v[a.id]}`),
    async (a: Audio, v: Values): Promise<Audio> => {
      const cdp = await loadCdp();
      const ch = p.mono && a.ch.length > 1 ? [a.ch[0].map((x, i) => (x + a.ch[1][i]) / 2)] : a.ch;
      const wav = encodeWav(ch, a.sr, [], { bits: 32 });
      const bytes = new Uint8Array(await wav.arrayBuffer());
      cdp.FS.writeFile('in.wav', bytes);
      const code = cdp.callMain([...p.cmd, 'in.wav', 'out.wav', ...p.args.map((x) => String(v[x.id]))]);
      if (code !== 0) throw new Error(`${p.name}: the CDP program reported an error (code ${code})`);
      const out = readWav(cdp.FS.readFile('out.wav'));
      cdp.FS.unlink('in.wav');
      cdp.FS.unlink('out.wav');
      return out;
    },
  );
}

export const CDP_MODULES: ModuleDef[] = CDP_PROGRAMS.map(cdpModule);
