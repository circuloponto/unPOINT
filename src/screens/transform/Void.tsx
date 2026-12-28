/**
 * VOID: a no-input mixer. Eight channels feed themselves and one another through an 8 x 8 matrix; nothing comes in from
 * outside. The performer does not pick a sound, they set up the conditions a sound appears in. Engine:
 * src/dsp/void/void-engine.js (an audio worklet); values, macros and studies: src/dsp/void/void-state.ts.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent as RMouseEvent, PointerEvent as RPointerEvent } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel } from '../../components/ui';
import { loadWorklet } from '../../dsp/grm/worklets';
import { ABOUT, KNOBS, MACROS, MASTER_SHOW, NAMES, SHORT, STUDIES, WN, base, cloneV, lerpV, randomV, showGain, showLevel, showPan, toEngine, validV, wanderV } from '../../dsp/void/void-state';
import type { CK, Chan, MacKey, VState } from '../../dsp/void/void-state';
import { VOID_WORKLET } from '../../dsp/void/worklet';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const KEY = 'unpoint.void.v1';
interface Viz { pin: number[]; pout: number[]; rms: number[]; mp: [number, number]; gr: number; sc: Float32Array; fz: number; fzLen: number; run: boolean; cut: boolean; eff: number[] }
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const ACC = '#00ff9c';
/** Wander's speed knob, 0..1, as cycles per second (0.03 to 3 Hz) */
const wHz = (v: number) => 0.03 * Math.pow(100, v);
const dbPct = (p: number) => clamp((20 * Math.log10(Math.max(p, 1e-6)) + 60) / 60, 0, 1);

function load(): { S: VState; scenes: (VState | null)[] } {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { S?: unknown; scenes?: unknown[] } | null;
    if (o && validV(o.S)) {
      const sc = Array.isArray(o.scenes) && o.scenes.length === 8 ? o.scenes.map((x) => (validV(x) ? x : null)) : Array<VState | null>(8).fill(null);
      return { S: o.S, scenes: sc };
    }
  } catch { /* first visit */ }
  return { S: cloneV(STUDIES[0].S), scenes: Array<VState | null>(8).fill(null) };
}

/** a knob: drag up and down (shift for fine), double-click for its default */
function Knob({ value, onChange, label, show, size = 44, min = 0, max = 1, dflt, title }: { value: number; onChange: (v: number) => void; label: string; show: string; size?: number; min?: number; max?: number; dflt?: number; title?: string }) {
  const drag = useRef<{ y: number; v: number } | null>(null);
  const t = (value - min) / (max - min);
  const r = size / 2 - 4, cx = size / 2, cy = size / 2;
  const ang = (u: number) => ((-135 + 270 * u) * Math.PI) / 180;
  const pt = (u: number) => [cx + r * Math.sin(ang(u)), cy - r * Math.cos(ang(u))];
  const arc = (u0: number, u1: number) => { const [x0, y0] = pt(u0), [x1, y1] = pt(u1); return `M${x0},${y0} A${r},${r} 0 ${u1 - u0 > 2 / 3 ? 1 : 0} 1 ${x1},${y1}`; };
  const [px, py] = pt(t);
  return (
    <div title={title} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, width: Math.max(size, 56), userSelect: 'none' }}>
      <svg width={size} height={size} style={{ cursor: 'ns-resize', touchAction: 'none' }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, v: value }; }}
        onPointerMove={(e) => { const d = drag.current; if (!d) return; onChange(clamp(d.v + ((d.y - e.clientY) / (e.shiftKey ? 800 : 180)) * (max - min), min, max)); }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        onDoubleClick={() => dflt !== undefined && onChange(dflt)}>
        <path d={arc(0, 1)} stroke="var(--line-strong)" strokeWidth={3} fill="none" />
        {t > 0.002 && <path d={arc(0, Math.min(t, 0.999))} stroke={ACC} strokeWidth={3} fill="none" />}
        <line x1={cx} y1={cy} x2={px} y2={py} stroke="var(--fg)" strokeWidth={2} />
      </svg>
      <span style={{ fontSize: 10, color: 'var(--fg-dim)', lineHeight: 1.1, textAlign: 'center' }}>{label}</span>
      <span style={{ fontSize: 10, lineHeight: 1.1, textAlign: 'center' }}>{show}</span>
    </div>
  );
}

const mini: CSSProperties = { fontSize: 10, padding: '1px 5px', minWidth: 0 };

export function VoidView() {
  const setView = useApp((s) => s.setView);
  const first = useRef(load());
  const [S, setS] = useState<VState>(first.current.S);
  const SR = useRef(S);
  const [scenes, setScenes] = useState<(VState | null)[]>(first.current.scenes);
  const [sel, setSel] = useState(0);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cut, setCut] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [recording, setRecording] = useState(false);
  const [lastTake, setLastTake] = useState<string | null>(null);
  const [fzLen, setFzLen] = useState(2);
  const [fzLevel, setFzLevel] = useState(0.8);
  const [frozen, setFrozen] = useState(false);
  const [scopeSrc, setScopeSrc] = useState(0);
  const [scopeSt, setScopeSt] = useState(2);
  const [storeMode, setStoreMode] = useState(false);
  const [glideS, setGlideS] = useState(3);
  const [mA, setMA] = useState(0);
  const [mB, setMB] = useState(1);
  const [morph, setMorph] = useState(0);
  const [xy, setXy] = useState<[MacKey, MacKey]>(['cpl', 'fb']);
  const [midi, setMidi] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [wander, setWander] = useState(false);
  const [wAmt, setWAmt] = useState(0.6);
  const [wSpd, setWSpd] = useState(0.5);
  const wOpt = useRef({ amt: 0.6, spd: 0.5 });
  wOpt.current = { amt: wAmt, spd: wSpd };
  /** while wandering: base eases toward target (where edits, presets and scenes go), and every value circles around base */
  const Wd = useRef<{ base: VState; target: VState; ph: Float64Array; fr: Float64Array } | null>(null);
  const selected = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [inOn, setInOn] = useState(false);
  const [inLevel, setInLevel] = useState(0.5);
  const [jack, setJack] = useState(() => localStorage.getItem('unpoint.void.jack') !== 'off');
  const parked = useRef<number[]>(Array<number>(64).fill(0.5));

  const node = useRef<AudioWorkletNode | null>(null);
  const an = useRef<AnalyserNode | null>(null);
  const V = useRef<Viz | null>(null);
  const rec = useRef<TapRecorder | null>(null);
  const glide = useRef<number | null>(null);
  const midiStop = useRef<(() => void) | null>(null);
  const cvM = useRef<HTMLCanvasElement | null>(null);
  const cvF = useRef<HTMLCanvasElement | null>(null);
  const cvS = useRef<HTMLCanvasElement | null>(null);
  const cvP = useRef<HTMLCanvasElement | null>(null);
  const mIn = useRef<(HTMLDivElement | null)[]>([]);
  const mOut = useRef<(HTMLDivElement | null)[]>([]);
  const mMa = useRef<(HTMLDivElement | null)[]>([]);
  const grTxt = useRef<HTMLSpanElement | null>(null);
  const recTxt = useRef<HTMLSpanElement | null>(null);
  const fzBar = useRef<HTMLDivElement | null>(null);
  const selR = useRef(sel);
  selR.current = sel;
  const hoverR = useRef(hover);
  hoverR.current = hover;

  const say = (text: string, error = false) => setMsg(text ? { text, error } : null);
  const post = (m: object) => node.current?.port.postMessage(m);
  const commit = (n: VState) => { SR.current = n; setS(n); post(toEngine(n)); };
  const stopGlide = () => { if (glide.current !== null) cancelAnimationFrame(glide.current); glide.current = null; };
  const edit = (fn: (d: VState) => void) => {
    stopGlide();
    const w = Wd.current;
    if (w) { fn(w.target); fn(w.base); }
    const d = cloneV(SR.current); fn(d); commit(d);
  };
  const setCh = (i: number, k: CK, v: number) => edit((d) => { (d.ch[i] as unknown as Record<string, number>)[k] = v; });
  const flag = (i: number, k: 'on' | 'mute' | 'solo') => edit((d) => { d.ch[i][k] = !d.ch[i][k]; });
  const setMac = (k: MacKey, v: number) => edit((d) => { d.mac[k] = clamp(v, 0, 1); });

  /** moves from where the network is now to another state over some seconds */
  const glideTo = (to: VState, secs: number) => {
    stopGlide();
    if (Wd.current) { Wd.current.target = cloneV(to); return; } // wandering: the base eases there by itself
    if (secs <= 0.05) { commit(cloneV(to)); return; }
    const from = cloneV(SR.current), t0 = performance.now();
    const step = () => {
      const u = clamp((performance.now() - t0) / (secs * 1000), 0, 1);
      commit(lerpV(from, to, u * u * (3 - 2 * u)));
      glide.current = u < 1 ? requestAnimationFrame(step) : null;
    };
    glide.current = requestAnimationFrame(step);
  };

  // ---------------------------------------------------------------- the audio node
  useEffect(() => {
    let dead = false;
    void (async () => {
      const ctx = await engine.ensure();
      await loadWorklet(ctx, 'void-processor', VOID_WORKLET);
      if (dead) return;
      const n = new AudioWorkletNode(ctx, 'void-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      n.port.onmessage = (e: MessageEvent<{ t: string } & Record<string, unknown>>) => {
        const m = e.data;
        if (m.t === 'viz') { V.current = m as unknown as Viz; return; }
        if (m.t === 'fz') {
          if (m.none) { say('Nothing is frozen.', true); return; }
          const l = m.l as Float32Array, r = m.r as Float32Array, rate = m.rate as number;
          void addRendered({ channels: [l, r], sampleRate: rate, name: 'void_freeze', parents: [], tags: ['void', 'feedback', 'freeze'], recipe: [{ module: 'VOID frozen loop', params: { seconds: +(l.length / rate).toFixed(2) } }] })
            .then((s) => { useApp.getState().setLibraryTab('TRANSF'); say(`The frozen loop is in the library as ${s.name}.`); });
        }
      };
      n.onprocessorerror = () => say('The VOID audio engine hit an error and stopped. Reload the page.', true);
      n.connect(fxIn('void', ctx));
      const a = ctx.createAnalyser();
      a.fftSize = 4096;
      a.smoothingTimeConstant = 0.2;
      n.connect(a);
      node.current = n;
      an.current = a;
      n.port.postMessage(toEngine(SR.current));
      n.port.postMessage({ t: 'scope', src: 0, st: 2 });
      setReady(true);
    })().catch((err) => say(`VOID could not start its audio: ${err instanceof Error ? err.message : String(err)}`, true));
    return () => {
      dead = true;
      stopGlide();
      midiStop.current?.();
      const n = node.current;
      if (rec.current) { rec.current.stop(); rec.current = null; }
      if (n) {
        n.port.postMessage({ t: 'run', on: false });
        window.setTimeout(() => { n.port.postMessage({ t: 'kill' }); n.disconnect(); }, 120);
      }
      an.current?.disconnect();
      node.current = null;
      an.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // input: the selected library sound, looped, is fed into every channel of the network
  useEffect(() => {
    post({ t: 'ext', v: inOn ? inLevel : 0 });
  }, [inOn, inLevel, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const n = node.current;
    if (!inOn || !ready || !n || !selected) return;
    let dead = false;
    let src: AudioBufferSourceNode | null = null;
    void getBuffer(selected.id).then((b) => {
      if (dead || !b) return;
      src = n.context.createBufferSource();
      src.buffer = b;
      src.loop = true;
      src.connect(n);
      src.start();
    });
    return () => {
      dead = true;
      if (src) { try { src.stop(); } catch { /* not started */ } src.disconnect(); }
    };
  }, [inOn, ready, selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // wander: every knob drifts slowly around where it was, about 25 times a second
  useEffect(() => {
    if (!wander) { Wd.current = null; return; }
    stopGlide();
    const ph = new Float64Array(WN), fr = new Float64Array(WN);
    for (let q = 0; q < WN; q++) { ph[q] = Math.random() * Math.PI * 2; fr[q] = 0.5 + Math.random(); }
    Wd.current = { base: cloneV(SR.current), target: cloneV(SR.current), ph, fr };
    let raf = 0, last = performance.now(), tt = 0, acc = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      tt += dt * wHz(wOpt.current.spd); // 0.03 to 3 Hz
      acc += dt;
      const w = Wd.current;
      if (!w || acc < 0.04) return;
      w.base = lerpV(w.base, w.target, Math.min(1, acc * 1.5));
      acc = 0;
      commit(wanderV(w.base, tt, wOpt.current.amt, w.ph, w.fr));
    };
    raf = requestAnimationFrame(step);
    // leaving the screen mid-wander: what gets kept is your sound, not wherever the drift was
    return () => { cancelAnimationFrame(raf); if (Wd.current) SR.current = Wd.current.target; Wd.current = null; };
  }, [wander]); // eslint-disable-line react-hooks/exhaustive-deps

  /** stopping Wander glides every knob back to your sound (where you left it, with your moves during the wander) */
  const toggleWander = () => {
    if (!wander) { setWander(true); return; }
    const w = Wd.current;
    Wd.current = null;
    setWander(false);
    if (w) glideTo(w.target, 1);
  };

  // keep the state between visits: while wandering, your sound (not the drift) is what is kept
  const scR = useRef(scenes);
  scR.current = scenes;
  const saveT = useRef<number | null>(null);
  const saveNow = () => {
    if (saveT.current !== null) { window.clearTimeout(saveT.current); saveT.current = null; }
    try { localStorage.setItem(KEY, JSON.stringify({ S: Wd.current ? Wd.current.target : SR.current, scenes: scR.current })); } catch { /* storage full */ }
  };
  useEffect(() => {
    if (saveT.current === null) saveT.current = window.setTimeout(saveNow, 400);
  }, [S, scenes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    window.addEventListener('beforeunload', saveNow);
    return () => { window.removeEventListener('beforeunload', saveNow); saveNow(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    await engine.ensure();
    const on = !running;
    post({ t: 'run', on });
    setRunning(on);
    if (on) say('');
  };
  const doMute = (on: boolean) => { post({ t: 'mute', on }); setMuted(on); };
  const doCut = (on: boolean) => { post({ t: 'cut', on }); setCut(on); };
  const panic = () => { doCut(true); doMute(true); say('Feedback cut and output muted (Esc). Release them when you are ready.'); };

  // keys: Esc cuts and mutes, space starts and stops, 1-8 pick a channel
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement | null;
      if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'SELECT' || tg.tagName === 'TEXTAREA')) return;
      if (e.key === 'Escape') { e.preventDefault(); panic(); }
      else if (e.key === ' ') { e.preventDefault(); void start(); }
      else if (/^[1-8]$/.test(e.key)) setSel(+e.key - 1);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  // ---------------------------------------------------------------- recording and freeze
  const toggleRec = async () => {
    if (!recording) {
      if (!node.current) return;
      rec.current = new TapRecorder();
      await rec.current.start(node.current);
      setRecording(true);
      return;
    }
    const take = rec.current?.stop();
    rec.current = null;
    setRecording(false);
    if (!take) { say('Nothing was recorded.', true); return; }
    if (lastTake) URL.revokeObjectURL(lastTake);
    setLastTake(URL.createObjectURL(take.blob));
    const st = SR.current;
    const s = await addRendered({ channels: take.channels, sampleRate: take.sampleRate, name: 'void', parents: [], tags: ['void', 'feedback'], recipe: [{ module: 'VOID no-input mixer (played)', params: { feedback: +st.mac.fb.toFixed(2), resonance: +st.mac.res.toFixed(2), coupling: +st.mac.cpl.toFixed(2), instability: +st.mac.ins.toFixed(2) } }] });
    useApp.getState().setLibraryTab('TRANSF');
    say(`Saved ${s.name} to the library (${take.channels[0].length / take.sampleRate | 0} s).`);
  };
  const freeze = () => { post({ t: 'freeze', len: fzLen }); post({ t: 'fzlevel', v: fzLevel }); setFrozen(true); };
  const release = () => { post({ t: 'release' }); setFrozen(false); };

  // ---------------------------------------------------------------- MIDI: CC 1-4 (or 21-24) move the macros
  const toggleMidi = async () => {
    if (midi) { midiStop.current?.(); midiStop.current = null; setMidi(false); return; }
    if (!('requestMIDIAccess' in navigator)) { say('This browser has no MIDI.', true); return; }
    try {
      const access = await navigator.requestMIDIAccess();
      const keys: MacKey[] = ['fb', 'res', 'cpl', 'ins'];
      const h = (e: MIDIMessageEvent) => {
        const d = e.data;
        if (!d || d.length < 3 || (d[0] & 0xf0) !== 0xb0) return;
        const k = d[1] >= 1 && d[1] <= 4 ? d[1] - 1 : d[1] >= 21 && d[1] <= 24 ? d[1] - 21 : -1;
        if (k >= 0) setMac(keys[k], d[2] / 127);
      };
      const attach = () => access.inputs.forEach((i) => (i.onmidimessage = h));
      attach();
      access.onstatechange = attach;
      midiStop.current = () => { access.inputs.forEach((i) => (i.onmidimessage = null)); access.onstatechange = null; };
      setMidi(true);
    } catch { say('MIDI access was refused.', true); }
  };

  // ---------------------------------------------------------------- matrix editing
  const MX = 78, MY = 22, CS = 34;
  const cellAt = (e: RPointerEvent<HTMLCanvasElement> | RMouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), sx = e.currentTarget.width / r.width;
    const x = (e.clientX - r.left) * sx - MX, y = (e.clientY - r.top) * sx - MY;
    if (x < 0 || y < 0 || x >= CS * 8 || y >= CS * 8) return null;
    return ((y / CS) | 0) * 8 + ((x / CS) | 0);
  };
  const mDrag = useRef<{ k: number; y: number; v: number; moved: boolean } | null>(null);
  const setCell = (k: number, v: number) => edit((d) => { d.m[k] = clamp(v, -1, 1); });
  /** jack mode: a click plugs a cable into the cell (at the amount it had) or pulls it out, with bounce, pop and maybe hum */
  const plug = (k: number) => {
    const was = SR.current.m[k], on = Math.abs(was) < 0.001;
    if (!on) parked.current[k] = was;
    setCell(k, on ? parked.current[k] : 0);
    post({ t: 'jack', k, plug: on, amt: on ? toEngine(SR.current).m[k] : 0 });
  };

  // ---------------------------------------------------------------- drawing, about 60 times a second
  useEffect(() => {
    let raf = 0;
    const spec = new Float32Array(2048);
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const v = V.current, st = SR.current, now = performance.now() / 1000;
      const eff = v?.eff ?? toEngine(st).m, rms = v?.rms ?? Array<number>(8).fill(0);
      if (v) {
        if (running !== v.run) setRunning(v.run);
        for (let i = 0; i < 8; i++) {
          const a = mIn.current[i], b = mOut.current[i];
          if (a) a.style.height = `${dbPct(v.pin[i]) * 100}%`;
          if (b) { b.style.height = `${dbPct(v.pout[i]) * 100}%`; b.style.background = v.pout[i] > 1.3 ? 'var(--danger)' : ACC; }
        }
        for (let c = 0; c < 2; c++) { const m = mMa.current[c]; if (m) { m.style.height = `${dbPct(v.mp[c]) * 100}%`; m.style.background = v.mp[c] > 0.85 ? 'var(--danger)' : ACC; } }
        if (grTxt.current) grTxt.current.textContent = v.gr < 0.999 ? `limiter −${(-20 * Math.log10(v.gr)).toFixed(1)} dB` : 'limiter idle';
        if (fzBar.current) fzBar.current.style.width = v.fz >= 0 ? `${v.fz * 100}%` : '0%';
      }
      if (recTxt.current && rec.current) recTxt.current.textContent = `${rec.current.seconds().toFixed(1)} s`;

      // matrix
      const cm = cvM.current;
      if (cm) {
        const g = cm.getContext('2d')!;
        g.clearRect(0, 0, cm.width, cm.height);
        g.font = '11px IBM Plex Mono, monospace';
        g.fillStyle = '#888'; g.fillText('from ↓ to →', 2, 14);
        for (let i = 0; i < 8; i++) {
          g.fillStyle = i === selR.current ? ACC : '#bbb';
          g.fillText(`${i + 1} ${SHORT[i]}`, 4, MY + i * CS + 21);
          g.fillText(`${i + 1}`, MX + i * CS + 13, 15);
        }
        for (let k = 0; k < 64; k++) {
          const r = k >> 3, c = k & 7, x = MX + c * CS, y = MY + r * CS, val = st.m[k];
          g.strokeStyle = r === selR.current || c === selR.current ? '#3a3a3a' : '#222';
          g.strokeRect(x + 0.5, y + 0.5, CS - 1, CS - 1);
          if (r === c) { g.strokeStyle = '#333'; g.beginPath(); g.moveTo(x + 2, y + 2); g.lineTo(x + CS - 2, y + CS - 2); g.stroke(); }
          if (Math.abs(val) > 0.001) {
            const col = val > 0 ? '0,255,156' : '255,122,69';
            g.fillStyle = `rgba(${col},${0.12 + Math.abs(val) * 0.45})`;
            g.fillRect(x + 1, y + 1, CS - 2, CS - 2);
            const act = clamp(Math.sqrt(rms[r] * Math.abs(eff[k])) * 2.2, 0, 1); // what actually flows through this connection now
            const w = (CS - 8) * act;
            if (w > 0.5) { g.fillStyle = `rgba(${col},0.95)`; g.fillRect(x + (CS - w) / 2, y + (CS - w) / 2, w, w); }
            g.fillStyle = '#fff';
            g.fillText(`${val > 0 ? '+' : '−'}${Math.round(Math.abs(val) * 100)}`, x + 3, y + CS - 4);
          }
          if (hoverR.current === k) { g.strokeStyle = '#fff'; g.strokeRect(x + 1.5, y + 1.5, CS - 3, CS - 3); }
        }
      }

      // signal flow
      const cf = cvF.current;
      if (cf) {
        const g = cf.getContext('2d')!, W = cf.width, H = cf.height, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 34;
        g.clearRect(0, 0, W, H);
        const P = Array.from({ length: 8 }, (_, i) => { const a = (i / 8) * Math.PI * 2 - Math.PI / 2; return [cx + R * Math.cos(a), cy + R * Math.sin(a)]; });
        for (let k = 0; k < 64; k++) {
          const e = eff[k];
          if (Math.abs(e) < 0.005) continue;
          const j = k >> 3, i = k & 7, act = clamp(Math.sqrt(rms[j] * Math.abs(e)) * 2.2, 0, 1);
          const col = e > 0 ? '0,255,156' : '255,122,69';
          g.strokeStyle = `rgba(${col},${0.18 + act * 0.8})`;
          g.lineWidth = 1 + Math.min(Math.abs(e), 2) * 2;
          const [x0, y0] = P[j], [x1, y1] = P[i];
          if (i === j) { // self-feedback: a small loop outside the node
            const ox = (x0 - cx) / R, oy = (y0 - cy) / R;
            g.beginPath(); g.arc(x0 + ox * 22, y0 + oy * 22, 10, 0, Math.PI * 2); g.stroke();
            continue;
          }
          const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, nx = -(y1 - y0), ny = x1 - x0, nl = Math.hypot(nx, ny) || 1;
          const qx = mx + (nx / nl) * 26, qy = my + (ny / nl) * 26; // bent to one side, so a → b and b → a stay apart
          g.beginPath(); g.moveTo(x0, y0); g.quadraticCurveTo(qx, qy, x1, y1); g.stroke();
          const at = (u: number) => [(1 - u) * (1 - u) * x0 + 2 * (1 - u) * u * qx + u * u * x1, (1 - u) * (1 - u) * y0 + 2 * (1 - u) * u * qy + u * u * y1];
          const [ax, ay] = at(0.78), [bx, by] = at(0.72), an2 = Math.atan2(ay - by, ax - bx);
          g.fillStyle = `rgba(${col},${0.4 + act * 0.6})`;
          g.beginPath(); g.moveTo(ax, ay); g.lineTo(ax - 8 * Math.cos(an2 - 0.4), ay - 8 * Math.sin(an2 - 0.4)); g.lineTo(ax - 8 * Math.cos(an2 + 0.4), ay - 8 * Math.sin(an2 + 0.4)); g.fill();
          if (act > 0.02) for (let q = 0; q < 2; q++) { // dots travel in the direction of the signal, as fast as it is strong
            const u = (now * (0.2 + act * 1.2) + q * 0.5 + k * 0.137) % 1, [dx, dy] = at(u);
            g.beginPath(); g.arc(dx, dy, 2 + act * 2, 0, Math.PI * 2); g.fill();
          }
        }
        for (let i = 0; i < 8; i++) {
          const [x, y] = P[i], a = clamp(Math.sqrt(rms[i]) * 2, 0, 1);
          g.fillStyle = `rgba(0,255,156,${0.08 + a * 0.8})`;
          g.strokeStyle = i === selR.current ? '#fff' : st.ch[i].on ? '#666' : '#333';
          g.lineWidth = i === selR.current ? 2 : 1;
          g.beginPath(); g.arc(x, y, 17, 0, Math.PI * 2); g.fill(); g.stroke();
          g.fillStyle = st.ch[i].on ? '#fff' : '#555'; g.font = '10px IBM Plex Mono, monospace'; g.textAlign = 'center';
          g.fillText(SHORT[i], x, y + 4);
          g.textAlign = 'start';
        }
      }

      // oscilloscope
      const cs = cvS.current;
      if (cs) {
        const g = cs.getContext('2d')!, W = cs.width, H = cs.height;
        g.clearRect(0, 0, W, H);
        g.strokeStyle = '#222'; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
        if (v) {
          let pk = 0.05;
          for (let q = 0; q < 512; q++) pk = Math.max(pk, Math.abs(v.sc[q]));
          const sc = (H / 2 - 4) / pk;
          g.strokeStyle = ACC; g.lineWidth = 1.2; g.beginPath();
          for (let q = 0; q < 512; q++) { const x = (q / 511) * W, y = H / 2 - v.sc[q] * sc; if (q) g.lineTo(x, y); else g.moveTo(x, y); }
          g.stroke();
          g.fillStyle = '#888'; g.font = '10px IBM Plex Mono, monospace'; g.fillText(`peak ${pk.toFixed(3)}`, 4, 12);
        }
      }

      // spectrum of the output
      const cp = cvP.current, a = an.current;
      if (cp && a) {
        const g = cp.getContext('2d')!, W = cp.width, H = cp.height, ny = a.context.sampleRate / 2;
        g.clearRect(0, 0, W, H);
        a.getFloatFrequencyData(spec);
        g.fillStyle = '#555'; g.font = '10px IBM Plex Mono, monospace';
        [100, 1000, 10000].forEach((f) => { const x = (Math.log(f / 20) / Math.log(ny / 20)) * W; g.fillRect(x, 0, 1, H); g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x + 2, H - 3); });
        g.strokeStyle = ACC; g.lineWidth = 1.2; g.beginPath();
        let started = false;
        for (let x = 0; x < W; x++) {
          const f = 20 * Math.pow(ny / 20, x / W), b = Math.min(spec.length - 1, Math.round((f / ny) * spec.length));
          const y = H - clamp((spec[b] + 110) / 100, 0, 1) * H;
          if (started) g.lineTo(x, y); else { g.moveTo(x, y); started = true; }
        }
        g.stroke();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [running]);

  // ---------------------------------------------------------------- pieces of the page
  const ch = S.ch[sel];
  const kn = KNOBS[sel];
  const chKnob = (i: number, k: CK, size = 40) => {
    const c = S.ch[i], val = c[k] as number;
    if (k === 'gain') return <Knob key={k} size={size} label="gain" show={showGain(val)} value={val} dflt={0.45} onChange={(v) => setCh(i, k, v)} title="how much of what reaches this channel it amplifies: the feedback level" />;
    if (k === 'level') return <Knob key={k} size={size} label="level" show={showLevel(val)} value={val} dflt={0.6} onChange={(v) => setCh(i, k, v)} title="how much of this channel you hear (it still feeds the matrix at any level)" />;
    if (k === 'pan') return <Knob key={k} size={size} label="pan" show={showPan(val)} value={val} min={-1} max={1} dflt={0} onChange={(v) => setCh(i, k, v)} />;
    const d = KNOBS[i][k as 'freq' | 'res' | 'drive' | 'mod' | 'rate'];
    if (!d) return <div key={k} style={{ width: Math.max(size, 56) }} />;
    return <Knob key={k} size={size} label={d.label} show={d.show(val)} value={val} onChange={(v) => setCh(i, k, v)} />;
  };

  const strip = (c: Chan, i: number) => (
    <div key={i} onClick={() => setSel(i)} style={{ border: `1px solid ${i === sel ? ACC : 'var(--line-strong)'}`, padding: 6, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, opacity: c.on ? 1 : 0.45, minWidth: 0 }}>
      <div style={{ fontSize: 11, color: i === sel ? ACC : 'var(--fg)', whiteSpace: 'nowrap' }}>{i + 1} {NAMES[i]}</div>
      <div style={{ display: 'flex', gap: 3 }}>
        <button className={`btn small ${c.on ? 'active' : ''}`} style={mini} title="in the network or bypassed" onClick={(e) => { e.stopPropagation(); flag(i, 'on'); }}>on</button>
        <button className={`btn small ${c.mute ? 'active' : ''}`} style={mini} title="silence its output to the master; it still feeds the matrix" onClick={(e) => { e.stopPropagation(); flag(i, 'mute'); }}>M</button>
        <button className={`btn small ${c.solo ? 'active' : ''}`} style={mini} title="hear only soloed channels" onClick={(e) => { e.stopPropagation(); flag(i, 'solo'); }}>S</button>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'stretch' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          {chKnob(i, 'gain', 36)}
          {chKnob(i, 'freq', 36)}
          {chKnob(i, 'res', 36)}
          {chKnob(i, 'level', 36)}
        </div>
        <div title="input (after gain) and output meters" style={{ display: 'flex', gap: 2, height: 200, alignSelf: 'center' }}>
          {[mIn, mOut].map((ref, q) => (
            <div key={q} style={{ width: 6, height: '100%', background: '#111', position: 'relative', border: '1px solid #222' }}>
              <div ref={(el) => { ref.current[i] = el; }} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '0%', background: q ? ACC : '#5aa' }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  const xyPad = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); const r = e.currentTarget.getBoundingClientRect(); edit((d) => { d.mac[xy[0]] = clamp((e.clientX - r.left) / r.width, 0, 1); d.mac[xy[1]] = clamp(1 - (e.clientY - r.top) / r.height, 0, 1); }); }}
        onPointerMove={(e) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) return; const r = e.currentTarget.getBoundingClientRect(); edit((d) => { d.mac[xy[0]] = clamp((e.clientX - r.left) / r.width, 0, 1); d.mac[xy[1]] = clamp(1 - (e.clientY - r.top) / r.height, 0, 1); }); }}
        style={{ width: 170, height: 170, border: '1px solid var(--line-strong)', position: 'relative', touchAction: 'none', cursor: 'crosshair', background: 'repeating-linear-gradient(0deg,#0b0b0b 0 16px,#111 16px 17px)' }}>
        <div style={{ position: 'absolute', left: `${S.mac[xy[0]] * 100}%`, top: `${(1 - S.mac[xy[1]]) * 100}%`, width: 14, height: 14, marginLeft: -7, marginTop: -7, borderRadius: 7, background: ACC }} />
      </div>
      <div style={{ display: 'flex', gap: 4, fontSize: 11, alignItems: 'center' }}>
        X <select className="select" value={xy[0]} onChange={(e) => setXy([e.target.value as MacKey, xy[1]])}>{MACROS.map((m) => <option key={m.k} value={m.k}>{m.label}</option>)}</select>
        Y <select className="select" value={xy[1]} onChange={(e) => setXy([xy[0], e.target.value as MacKey])}>{MACROS.map((m) => <option key={m.k} value={m.k}>{m.label}</option>)}</select>
      </div>
    </div>
  );

  const hk = hover, hv = hk !== null ? S.m[hk] : 0;

  return (
    <ScreenFrame
      title="VOID"
      subtitle="instrument · no-input mixer: eight channels feeding themselves and each other; nothing comes in from outside"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Transform</Button>
            <Button primary={!running} active={running} disabled={!ready} onClick={() => void start()}>{running ? '■ Stop (space)' : '▶ Start (space)'}</Button>
            <Button active={cut} onClick={() => doCut(!cut)} title="stops all recirculation at once and empties the channels; release to let the network wake up again">{cut ? 'Feedback cut: release' : 'Cut feedback'}</Button>
            <Button active={muted} onClick={() => doMute(!muted)} title="silences the output; the network keeps going">{muted ? 'Muted: unmute' : 'Mute'}</Button>
            <Button onClick={panic} title="cut and mute together (Esc)">Panic (Esc)</Button>
            <Button active={recording} disabled={!ready} onClick={() => void toggleRec()}>{recording ? <>■ Stop · save to library <span ref={recTxt} /></> : '● Record output → library'}</Button>
            {lastTake && <a className="btn small" href={lastTake} download="void.wav">download last take (WAV)</a>}
            <Button small active={midi} onClick={() => void toggleMidi()} title="MIDI controllers CC 1–4 (or 21–24) move Feedback, Resonance, Coupling, Instability">{midi ? 'MIDI on' : 'MIDI CC → macros'}</Button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--danger)' }}>Feedback can get suddenly loud. Start with your monitors low. Esc cuts the feedback and mutes.</div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}

          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="label">Feedback matrix</span>
              <canvas ref={cvM} width={MX + CS * 8 + 2} height={MY + CS * 8 + 2} style={{ cursor: 'ns-resize', touchAction: 'none' }}
                onPointerDown={(e) => {
                  const k = cellAt(e);
                  if (k === null) return;
                  if (e.button === 2) return;
                  if (e.shiftKey) { setCell(k, -S.m[k]); return; }
                  e.currentTarget.setPointerCapture(e.pointerId);
                  mDrag.current = { k, y: e.clientY, v: S.m[k], moved: false };
                }}
                onPointerMove={(e) => {
                  const d = mDrag.current;
                  if (!d) { setHover(cellAt(e)); return; }
                  const dy = d.y - e.clientY;
                  if (Math.abs(dy) < 3 && !d.moved) return;
                  d.moved = true;
                  const sign = d.v < 0 ? -1 : 1;
                  setCell(d.k, sign * clamp(Math.abs(d.v) + dy / (e.shiftKey ? 600 : 150), 0, 1));
                }}
                onPointerUp={() => { const d = mDrag.current; mDrag.current = null; if (!d || d.moved) return; if (jack) plug(d.k); else if (Math.abs(d.v) < 0.001) setCell(d.k, 0.3); }}
                onPointerLeave={() => { if (!mDrag.current) setHover(null); }}
                onDoubleClick={(e) => { if (jack) return; const k = cellAt(e); if (k !== null) setCell(k, 0); }}
                onContextMenu={(e) => { e.preventDefault(); const k = cellAt(e); if (k !== null) setCell(k, -S.m[k]); }}
                onWheel={(e) => { const k = cellAt(e); if (k === null) return; const sign = S.m[k] < 0 ? -1 : 1; setCell(k, sign * clamp(Math.abs(S.m[k]) - Math.sign(e.deltaY) * 0.01, 0, 1)); }} />
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, maxWidth: MX + CS * 8, lineHeight: 1.4 }}>
                {hk !== null
                  ? `${(hk >> 3) + 1} ${NAMES[hk >> 3]} → ${(hk & 7) + 1} ${NAMES[hk & 7]}: ${hv === 0 ? 'off' : `${hv > 0 ? '+' : '−'}${Math.round(Math.abs(hv) * 100)} %`}`
                  : jack
                    ? 'Click a cell to plug or pull a cable: it clicks, pops and sometimes hums. Drag up or down to set how much it sends (shift: fine). Right-click or shift-click flips polarity (green +, orange −). The bright square is what flows through it now.'
                    : 'Drag a cell up or down to connect (shift: fine). Click an empty cell for 30 %. Right-click or shift-click flips polarity (green +, orange −). Double-click clears. The bright square is what flows through it now.'}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <Button small active={jack} onClick={() => { const n = !jack; setJack(n); localStorage.setItem('unpoint.void.jack', n ? 'on' : 'off'); }} title="on: a click on a cell plugs or pulls a cable, with contact bounce, a pop and sometimes mains hum. off: connections fade in and out silently">{jack ? 'cables: jacks (click and pop)' : 'cables: silent'}</Button>
                <Button small onClick={() => edit((d) => { d.m = d.m.map(() => 0); })} title="every connection off: the network falls silent">Clear matrix</Button>
                <Button small onClick={() => glideTo(base(), 1.5)} title="no connections, macros in the middle, master low">Safe state</Button>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="label">Signal flow (the actual signal)</span>
              <canvas ref={cvF} width={300} height={300} style={{ border: '1px solid var(--line-strong)' }} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 300px', minWidth: 280 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11 }}>
                <span className="label">Scope</span>
                <select className="select" value={scopeSrc} onChange={(e) => { const v = +e.target.value; setScopeSrc(v); post({ t: 'scope', src: v, st: scopeSt }); }}>
                  <option value={0}>master</option>
                  {NAMES.map((n, i) => <option key={i} value={i + 1}>{i + 1} {n}</option>)}
                </select>
                <select className="select" value={scopeSt} onChange={(e) => { const v = +e.target.value; setScopeSt(v); post({ t: 'scope', src: scopeSrc, st: v }); }}>
                  {[1, 2, 4, 8, 16].map((s) => <option key={s} value={s}>{((512 * s) / (engine.context?.sampleRate ?? 48000) * 1000).toFixed(0)} ms</option>)}
                </select>
              </div>
              <canvas ref={cvS} width={420} height={140} style={{ width: '100%', border: '1px solid var(--line-strong)' }} />
              <span className="label">Spectrum of the output</span>
              <canvas ref={cvP} width={420} height={120} style={{ width: '100%', border: '1px solid var(--line-strong)' }} />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start', borderTop: '1px solid var(--line-strong)', paddingTop: 10 }}>
            {MACROS.map((m) => (
              <div key={m.k} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 110 }}>
                <Knob size={72} label={m.label} show={`${Math.round(S.mac[m.k] * 100)} %`} value={S.mac[m.k]} dflt={m.k === 'ins' ? 0.15 : 0.5} onChange={(v) => setMac(m.k, v)} title={m.about} />
                <span style={{ fontSize: 10, color: 'var(--fg-dim)', textAlign: 'center', lineHeight: 1.3 }}>{m.about}</span>
              </div>
            ))}
            {xyPad}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
              <Button primary={!wander} active={wander} onClick={toggleWander} title="every knob drifts on its own around where you left it; your moves, presets and scenes still steer it. Stopping brings every knob back to your sound">{wander ? '■ Stop wandering' : '~ Wander'}</Button>
              <div style={{ display: 'flex', gap: 4 }}>
                <Knob label="how far" show={`${Math.round(wAmt * 100)} %`} value={wAmt} dflt={0.6} onChange={setWAmt} />
                <Knob label="how fast" show={`${wHz(wSpd).toFixed(2)} Hz`} value={wSpd} dflt={0.5} onChange={setWSpd} />
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, minmax(0, 1fr))', gap: 6 }}>{S.ch.map(strip)}</div>
        </>
      }
      right={
        <>
          <Panel title={`Channel ${sel + 1} · ${NAMES[sel]}`}>
            <div style={{ fontSize: 12, color: 'var(--fg-dim)', lineHeight: 1.4, marginBottom: 6 }}>{ABOUT[sel]}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {(['gain', 'freq', 'res', 'drive', 'mod', 'rate', 'pan', 'level'] as CK[]).filter((k) => !(k in kn) || kn[k as keyof typeof kn]).map((k) => chKnob(sel, k, 44))}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              <Button small active={ch.on} onClick={() => flag(sel, 'on')}>{ch.on ? 'in the network' : 'bypassed'}</Button>
              <Button small active={ch.mute} onClick={() => flag(sel, 'mute')}>mute</Button>
              <Button small active={ch.solo} onClick={() => flag(sel, 'solo')}>solo</Button>
              <Button small onClick={() => edit((d) => { for (let j = 0; j < 8; j++) { d.m[sel * 8 + j] = 0; d.m[j * 8 + sel] = 0; } })}>clear its connections</Button>
              <Button small onClick={() => post({ t: 'touch', i: sel })} title="a finger on the tip of a cable going into this channel: a burst of mains hum and a crackle">touch the jack tip</Button>
            </div>
          </Panel>

          <Panel title="Master">
            <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, flex: 1 }}>
                <Knob label="level" show={MASTER_SHOW.level(S.ms.level)} value={S.ms.level} dflt={0.35} onChange={(v) => edit((d) => { d.ms.level = v; })} />
                <Knob label="low cut" show={MASTER_SHOW.hp(S.ms.hp)} value={S.ms.hp} dflt={0} onChange={(v) => edit((d) => { d.ms.hp = v; })} />
                <Knob label="high cut" show={MASTER_SHOW.lp(S.ms.lp)} value={S.ms.lp} dflt={1} onChange={(v) => edit((d) => { d.ms.lp = v; })} />
                <Knob label="saturation" show={MASTER_SHOW.sat(S.ms.sat)} value={S.ms.sat} dflt={0} onChange={(v) => edit((d) => { d.ms.sat = v; })} />
                <Knob label="comp thresh" show={MASTER_SHOW.thr(S.ms.thr)} value={S.ms.thr} dflt={0.4} onChange={(v) => edit((d) => { d.ms.thr = v; })} />
              </div>
              <div title="master output L and R" style={{ display: 'flex', gap: 2, height: 120 }}>
                {[0, 1].map((c) => (
                  <div key={c} style={{ width: 8, height: '100%', background: '#111', position: 'relative', border: '1px solid #222' }}>
                    <div ref={(el) => { mMa.current[c] = el; }} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '0%', background: ACC }} />
                  </div>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
              <Button small active={S.ms.comp} onClick={() => edit((d) => { d.ms.comp = !d.ms.comp; })}>{S.ms.comp ? 'compressor on' : 'compressor off'}</Button>
              <span ref={grTxt} style={{ fontSize: 11, color: 'var(--fg-dim)' }}>limiter idle</span>
            </div>
            <div style={{ fontSize: 11, color: 'var(--fg-dim)', marginTop: 4, lineHeight: 1.4 }}>The limiter is a safety net at −1 dB, not a sound: if it works all the time, turn the feedback down.</div>
          </Panel>

          <Panel title="Input">
            <div style={{ fontSize: 11, color: 'var(--fg-dim)', lineHeight: 1.4, marginBottom: 6 }}>Feeds the sound selected in the library, looped, into every channel of the network: a recording of Vinyl loops, for example. Off, VOID is the no-input mixer it always was.</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button small active={inOn} disabled={!selected && !inOn} onClick={() => setInOn(!inOn)}>{inOn ? `input on${selected ? `: ${selected.name}` : ': select a sound'}` : 'input off'}</Button>
              <Knob label="input level" show={`${Math.round(inLevel * 100)} %`} value={inLevel} min={0} max={2} dflt={0.5} onChange={setInLevel} />
            </div>
          </Panel>

          <Panel title="Freeze">
            <div style={{ fontSize: 11, color: 'var(--fg-dim)', lineHeight: 1.4, marginBottom: 6 }}>Catches the last seconds of the master output (the live network, without anything already frozen) and loops it while you change the network.</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <Knob label="length" show={`${fzLen.toFixed(2)} s`} value={fzLen} min={0.25} max={8} dflt={2} onChange={setFzLen} />
              <Knob label="loop level" show={`${Math.round(fzLevel * 100)} %`} value={fzLevel} min={0} max={1.5} dflt={0.8} onChange={(v) => { setFzLevel(v); post({ t: 'fzlevel', v }); }} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <Button small primary disabled={!running} onClick={freeze}>{frozen ? 'Freeze again' : 'Freeze master'}</Button>
                <Button small disabled={!frozen} onClick={release}>Release</Button>
                <Button small disabled={!frozen} onClick={() => post({ t: 'fzget' })}>Frozen loop → library</Button>
              </div>
            </div>
            <div style={{ height: 4, background: '#111', marginTop: 6 }}><div ref={fzBar} style={{ height: '100%', width: '0%', background: ACC }} /></div>
            <div style={{ fontSize: 11, marginTop: 2 }}>{frozen ? `frozen: master output, ${fzLen.toFixed(2)} s loop` : 'nothing frozen'}</div>
          </Panel>

          <Panel title="Scenes">
            <div style={{ fontSize: 11, color: 'var(--fg-dim)', lineHeight: 1.4, marginBottom: 6 }}>A scene is the whole network: connections, channels, macros, master. Recalling glides every value, so the network itself changes rather than two sounds crossfading.</div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {scenes.map((sc, i) => (
                <Button key={i} small active={!!sc} onClick={() => {
                  if (storeMode || !sc) { setScenes((a) => a.map((x, j) => (j === i ? cloneV(SR.current) : x))); setStoreMode(false); say(`Scene ${'ABCDEFGH'[i]} stored.`); }
                  else glideTo(sc, glideS);
                }} title={sc ? 'glide to this scene' : 'empty: click to store the network here'}>{'ABCDEFGH'[i]}</Button>
              ))}
              <Button small active={storeMode} onClick={() => setStoreMode(!storeMode)}>{storeMode ? 'click a slot…' : 'store'}</Button>
            </div>
            <div style={{ marginTop: 6 }}>
              <Knob label="glide" show={`${glideS.toFixed(1)} s`} value={glideS} min={0} max={20} dflt={3} onChange={setGlideS} />
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6, fontSize: 11 }}>
              morph
              <select className="select" value={mA} onChange={(e) => setMA(+e.target.value)}>{'ABCDEFGH'.split('').map((l, i) => <option key={i} value={i} disabled={!scenes[i]}>{l}</option>)}</select>
              <input type="range" min={0} max={1} step={0.001} value={morph} disabled={!scenes[mA] || !scenes[mB]} style={{ accentColor: ACC, flex: 1 }}
                onChange={(e) => { const t = +e.target.value; setMorph(t); const a = scenes[mA], b = scenes[mB]; if (a && b) { stopGlide(); if (Wd.current) Wd.current.target = lerpV(a, b, t); else commit(lerpV(a, b, t)); } }} />
              <select className="select" value={mB} onChange={(e) => setMB(+e.target.value)}>{'ABCDEFGH'.split('').map((l, i) => <option key={i} value={i} disabled={!scenes[i]}>{l}</option>)}</select>
            </div>
          </Panel>

          <Panel title="Presets" foldKey="void-presets">
            <div style={{ fontSize: 11, color: 'var(--fg-dim)', lineHeight: 1.4, marginBottom: 6 }}>Starting conditions, not finished sounds. Loading one glides there in 1.5 s (while wandering, the wander drifts there).</div>
            <Button small onClick={() => { glideTo(randomV(), 1.5); say('A random network: a few connections, every channel somewhere new.'); }} title="a few random connections and channel settings, kept restrained">Random network</Button>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, marginTop: 4 }}>
              {STUDIES.map((s) => (
                <Button key={s.name} small onClick={() => { glideTo(s.S, 1.5); say(`${s.name}: ${s.about}.`); }} title={s.about} style={{ textAlign: 'left' }}>{s.name}</Button>
              ))}
            </div>
          </Panel>
        </>
      }
    />
  );
}
