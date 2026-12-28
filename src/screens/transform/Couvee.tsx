/**
 * Couvée grain streams: up to 32 streams give birth to grains, from slow pulses to audible notes. Every value has its own
 * modulator (sine, ramps, eight drawn steps, random or agitation) and every grain has its own filter and drive. The sound
 * is the library sound you have selected, a recording, or the live microphone. Sixteen memories can be recalled with a
 * glide or morphed between. The audio engine is src/dsp/grm/couvee-engine.js, shared with the Couvée effect.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel } from '../../components/ui';
import { Engine } from '../../dsp/grm/couvee-engine';
import { FACT, FACT_NAMES, NOMOD, P, SH, SI, cloneC, cyc, show, validC } from '../../dsp/grm/couvee-state';
import type { CKey, CState } from '../../dsp/grm/couvee-state';
import { COUVEE_WORKLET, loadWorklet } from '../../dsp/grm/worklets';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const KEY = 'unpoint.couvee.v1';
interface CViz { src?: number; pl?: boolean; f: number[]; pk: Float32Array; n: Partial<Record<CKey, number>>; mode: string; rn: number; done: boolean; c: number; t: number }
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const sg = (x: number, d: number) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
const pc = (x: number) => `${Math.round(x * 100)} %`;
const rateText = (sh: number, cg: boolean, spd: number) => (sh === 4 ? 'each grain' : cg ? `${cyc(spd)} grains` : ((x) => `${x < 1 ? x.toFixed(2) : x.toFixed(1)} Hz`)(Engine.rate(spd)));

/** every number a glide or morph moves: each value, and each modulator's depth, rate, fan out and eight steps */
type Slot = [CKey, 'n' | 'amp' | 'spd' | 'ph' | number];
const SLOTS: Slot[] = P.flatMap(([k]) => [[k, 'n'], [k, 'amp'], [k, 'spd'], [k, 'ph'], ...Array.from({ length: 8 }, (_, i) => [k, i])] as Slot[]);
const getSlot = (s: CState, [k, f]: Slot) => (typeof f === 'number' ? s.p[k].st[f] : s.p[k][f]);
const setSlot = (s: CState, [k, f]: Slot, v: number) => { if (typeof f === 'number') s.p[k].st[f] = v; else s.p[k][f] = v; };

/** the sound the original page starts with: struck metal, a sliding voice and a noise breath */
function demo(): { l: Float32Array; r: Float32Array; rate: number } {
  const sr = 44100, n = sr * 8, l = new Float32Array(n), r = new Float32Array(n);
  const bell = (t0: number, f: number, a: number) => [1, 2.01, 2.76, 4.07, 5.4, 6.8].forEach((m, k) => {
    const d = 2.6 / (1 + k * 0.7), w = (2 * Math.PI * f * m) / sr, pan = 0.5 + 0.35 * Math.sin(k * 2 + t0);
    for (let i = (t0 * sr) | 0, j = 0; i < n && j < d * 3 * sr; i++, j++) {
      const v = (a / (1 + k * 0.8)) * Math.exp((-j / sr / d) * 2.2) * Math.sin(w * j) * Math.min(1, j / 90);
      l[i] += v * (1 - pan);
      r[i] += v * pan;
    }
  });
  bell(0.05, 220, 0.7); bell(1.3, 329.6, 0.55); bell(2.1, 146.8, 0.7); bell(6.1, 440, 0.4); bell(6.7, 293.7, 0.5);
  let ph = 0, lp = 0;
  for (let i = (2.9 * sr) | 0; i < 5.9 * sr; i++) {
    const u = (i / sr - 2.9) / 3, f = 130 + 70 * Math.sin(u * 5) + 4 * Math.sin((i / sr) * 34);
    ph += f / sr; ph %= 1;
    const x = ph * 2 - 1, c = 0.04 + 0.16 * Math.pow(Math.sin(u * Math.PI * 2), 2);
    lp += (x - lp) * c;
    const e = Math.sin(Math.PI * u) * 0.4;
    l[i] += lp * e; r[i] += lp * e * 0.85;
  }
  let b = 0;
  for (let i = (4.8 * sr) | 0; i < 6.6 * sr; i++) {
    const u = (i / sr - 4.8) / 1.8;
    b += ((Math.random() * 2 - 1) - b) * (0.05 + 0.4 * u);
    const e = u * u * (1 - u) * 1.6;
    l[i] += b * e * (1 - u); r[i] += b * e * u;
  }
  let m = 0;
  for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(l[i]), Math.abs(r[i]));
  for (let i = 0; i < n; i++) { l[i] *= 0.85 / m; r[i] *= 0.85 / m; }
  return { l, r, rate: sr };
}

const W = 1200;
const H = 340;
const R = 22;

export function CouveeView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [S, setS] = useState<CState>(() => {
    try { const o = JSON.parse(localStorage.getItem(KEY) ?? 'null'); if (validC(o?.S)) return o.S as CState; } catch { /* first visit */ }
    return cloneC(FACT[0]);
  });
  const [mem, setMem] = useState<CState[]>(() => {
    try { const o = JSON.parse(localStorage.getItem(KEY) ?? 'null'); if (Array.isArray(o?.mem) && o.mem.length === 14 && o.mem.every(validC)) return o.mem as CState[]; } catch { /* first visit */ }
    return cloneC(FACT);
  });
  const [G, setG] = useState<CKey>('birth');
  const [glide, setGlide] = useState(0.3);
  const [cur, setCur] = useState(0);
  const [store, setStore] = useState(false);
  const [mixA, setMixA] = useState(0);
  const [mixB, setMixB] = useState(1);
  const [mixX, setMixX] = useState(0);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [mode, setMode] = useState('idle');
  const [live, setLive] = useState<Partial<Record<CKey, number>> | null>(null);
  const [recording, setRecording] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  const SR = useRef(S);
  const node = useRef<AudioWorkletNode | null>(null);
  const mic = useRef<{ st: MediaStream; src: MediaStreamAudioSourceNode } | null>(null);
  const rec = useRef<TapRecorder | null>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const stp = useRef<HTMLCanvasElement>(null);
  const V = useRef<CViz | null>(null);
  const undo = useRef<string[]>([]);
  const T = useRef<{ from: number[]; to: number[]; skip: Set<CKey>; t0: number; d: number } | null>(null);
  const demoOn = useRef(false);
  const fileIn = useRef<HTMLInputElement>(null);
  const drag = useRef(false);
  const stepDrag = useRef(false);
  const stepSel = useRef(0);
  const lastLive = useRef(0);

  const say = (text: string, error = false) => setMsg(text ? { text, error } : null);
  const post = (m: object) => node.current?.port.postMessage(m);
  const commit = (n: CState) => { SR.current = n; setS(n); post({ t: 'state', s: n }); };
  const mark = () => { undo.current.push(JSON.stringify(SR.current)); if (undo.current.length > 60) undo.current.shift(); setCanUndo(true); };
  const edit = (fn: (d: CState) => void, doMark = true) => { if (doMark) mark(); const d = cloneC(SR.current); fn(d); commit(d); };
  const doUndo = () => { const u = undo.current.pop(); setCanUndo(undo.current.length > 0); if (u) { T.current = null; commit(JSON.parse(u) as CState); } };
  const setV = (d: CState, k: CKey, n: number) => { d.p[k].n = clamp(n, 0, 1); T.current?.skip.add(k); };

  // ---------------------------------------------------------------- the audio node
  useEffect(() => {
    let dead = false;
    void (async () => {
      const ctx = await engine.ensure();
      await loadWorklet(ctx, 'couvee', COUVEE_WORKLET);
      if (dead) return;
      const n = new AudioWorkletNode(ctx, 'couvee', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      n.port.onmessage = (e: MessageEvent<CViz>) => {
        const m = e.data;
        V.current = m;
        setMode(m.mode);
        if (m.done) { closeMic(); say('Recorded. It now loops through the streams.'); setPlaying(true); }
        const t = performance.now();
        if (t - lastLive.current > 80) { lastLive.current = t; setLive(m.n); }
      };
      n.onprocessorerror = () => say('The Couvée audio engine hit an error and stopped. Reload the page.', true);
      n.connect(fxIn('couvee', ctx));
      node.current = n;
      n.port.postMessage({ t: 'state', s: SR.current });
      setReady(true);
    })().catch((err) => say(`Couvée could not start its audio: ${err instanceof Error ? err.message : String(err)}`, true));
    return () => {
      dead = true;
      closeMic();
      node.current?.port.postMessage({ t: 'play', on: false });
      node.current?.disconnect();
      node.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the selected library sound is what the streams cut from
  useEffect(() => {
    if (!ready) return;
    if (!sound) {
      // nothing selected in the library: start with the made-up sound, as the original page does
      if (!demoOn.current && node.current) { demoOn.current = true; closeMic(); node.current.port.postMessage({ t: 'load', ...demo() }); say('A made-up sample sound is loaded. Press Play and drag the ball.'); }
      return;
    }
    demoOn.current = false;
    let dead = false;
    void getBuffer(sound.id).then((b) => {
      if (dead || !b || !node.current) return;
      const n = Math.min(b.length, Math.floor(b.sampleRate * 300));
      const l = b.getChannelData(0).slice(0, n);
      const r = b.numberOfChannels > 1 ? b.getChannelData(1).slice(0, n) : l;
      closeMic();
      node.current.port.postMessage({ t: 'load', l, r, rate: b.sampleRate });
      say(`${sound.name} goes through the streams${n < b.length ? ' (first five minutes)' : ''}.`);
    });
    return () => { dead = true; };
  }, [sound?.id, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { post({ t: 'play', on: playing }); }, [playing, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = window.setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify({ S, mem })); } catch { /* storage full */ } }, 250);
    return () => window.clearTimeout(id);
  }, [S, mem]);

  // glide towards a recalled memory
  useEffect(() => {
    const id = window.setInterval(() => {
      const t = T.current;
      if (!t) return;
      const u = t.d ? clamp((performance.now() - t.t0) / t.d, 0, 1) : 1;
      const d = cloneC(SR.current);
      SLOTS.forEach((sl, i) => { if (!t.skip.has(sl[0])) setSlot(d, sl, t.from[i] + (t.to[i] - t.from[i]) * u); });
      if (u >= 1) T.current = null;
      commit(d);
    }, 25);
    return () => window.clearInterval(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.code === 'Space' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'BUTTON' && tag !== 'CANVAS') { e.preventDefault(); setPlaying((p) => !p); }
      if (e.key === 'Escape') setPlaying(false);
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, []);

  // ---------------------------------------------------------------- input
  function closeMic() {
    const m = mic.current;
    if (!m) return;
    m.src.disconnect();
    m.st.getTracks().forEach((t) => t.stop());
    mic.current = null;
  }
  const openMic = async () => {
    if (!node.current) throw new Error('audio is still starting');
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('none');
    const ctx = await engine.ensure();
    const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const src = ctx.createMediaStreamSource(st);
    src.connect(node.current);
    mic.current = { st, src };
  };
  const input = async (m: 'take' | 'live') => {
    if (mode !== 'idle') {
      post({ t: 'stop' });
      closeMic();
      say(mode === 'take' ? 'Recorded. It now loops through the streams.' : 'Live input is off.');
      if (mode === 'take') setPlaying(true);
      if (mode === m) return;
    }
    try { await openMic(); } catch { say('The microphone is not available here. If you just allowed it, press the button again. Otherwise select a sound in the library.', true); return; }
    setPlaying(false);
    post({ t: 'rec', mode: m });
    say(m === 'take' ? 'Recording, up to one minute. Press again to stop.' : 'Your microphone is going through the streams. Use headphones.');
  };

  const openFile = async (f: File | undefined) => {
    if (!f || !node.current) return;
    try {
      const ctx = await engine.ensure();
      void ctx;
      const a = await decodeBlob(f);
      const n = Math.min(a.length, a.sampleRate * 300);
      closeMic();
      node.current.port.postMessage({ t: 'load', l: a.getChannelData(0).slice(0, n), r: a.getChannelData(Math.min(1, a.numberOfChannels - 1)).slice(0, n), rate: a.sampleRate });
      say(`Loaded ${f.name}${n < a.length ? ', first five minutes' : ''}. It stays until you select a library sound.`);
      if (!playing) setPlaying(true);
    } catch { say('That file could not be read as sound.', true); }
  };

  const toggleRec = async () => {
    if (!recording) {
      await engine.ensure();
      if (!engine.heard) return;
      rec.current = new TapRecorder();
      await rec.current.start(engine.heard);
      setRecording(true);
      return;
    }
    const take = rec.current?.stop();
    rec.current = null;
    setRecording(false);
    if (!take) { say('nothing was recorded', true); return; }
    const s = await addRendered({ channels: take.channels, sampleRate: take.sampleRate, name: `${sound?.name ?? 'sound'}_couvee`, parents: sound ? [sound.id] : [], tags: sound ? [...sound.tags] : [], recipe: [{ module: 'Couvée grain streams (played)', params: { streams: Engine.map('streams', SR.current.p.streams.n) } }] });
    useApp.getState().setLibraryTab('TRANSF');
    say(`saved ${s.name} to the library`);
  };

  // ---------------------------------------------------------------- memories
  const nudge = (wild: boolean): CState => {
    const o = cloneC(SR.current);
    const r = Math.random, scale = [0, 2, 3, 5, 7, 8, 10, 12];
    for (const [k] of P) {
      if (k === 'gain' || k === 'mix') continue;
      const q = o.p[k];
      if (!wild) { if (k !== 'streams' && k !== 'pitch') q.n = clamp(q.n + (r() - 0.5) * 0.14, 0, 1); continue; }
      const pick: Partial<Record<CKey, number>> = { birth: 0.3 + r() * 0.55, length: 0.35 + r() * 0.5, delay: r() * 0.7, pitch: [0.25, 0.5, 0.5, 0.5, 0.646, 0.75][(r() * 6) | 0], sweep: r() < 0.7 ? 0.5 : 0.3 + r() * 0.4, cut: 0.4 + r() * 0.6, res: r() * 0.8, drive: r() < 0.6 ? 0 : r() * 0.8, level: 1, pan: 0.5, soft: 0.3 + r() * 0.7, attack: r() < 0.3 ? 0.03 : r(), streams: r() * 0.8, stagger: r() < 0.7 ? 1 : r(), feedback: r() < 0.6 ? 0 : r() * 0.7 };
      q.n = pick[k] ?? q.n;
      const can = !['streams', 'stagger', 'feedback'].includes(k);
      q.on = can && r() < (k === 'pan' ? 0.9 : k === 'pitch' ? 0.7 : 0.3);
      q.sh = k === 'pitch' ? 3 : (r() * 6) | 0;
      q.amp = k === 'pitch' ? 0.5 : k === 'pan' ? 0.9 : k === 'birth' ? r() * 0.3 : 0.2 + r() * 0.6;
      q.spd = 0.1 + r() * 0.4;
      q.ph = r();
      q.cg = q.sh < 4 && r() < 0.5;
      if (q.cg) q.spd = [2, 6, 14, 30][(r() * 4) | 0] / 30;
      q.st = q.st.map(() => (k === 'pitch' ? (r() < 0.5 ? 1 : -1) * scale[(r() * 8) | 0] / 12 : r() * 2 - 1));
    }
    if (wild) { o.disc = true; o.hold = false; o.lock = r() < 0.4; o.filt = (r() * 3) | 0; o.run = true; }
    return o;
  };
  const recall = (i: number) => {
    if (store) {
      if (i > 13) { say('15 and 16 are always random. Pick 1 to 14.'); return; }
      const m = [...mem];
      m[i] = cloneC(SR.current);
      setMem(m);
      setStore(false);
      setCur(i);
      say(`Stored in memory ${i + 1}.`);
      return;
    }
    mark();
    setCur(i);
    const m = i === 14 ? nudge(false) : i === 15 ? nudge(true) : cloneC(mem[i]);
    const d = cloneC(m);
    const from = SLOTS.map((sl) => getSlot(SR.current, sl)), to = SLOTS.map((sl) => getSlot(m, sl));
    SLOTS.forEach((sl, i) => setSlot(d, sl, from[i]));
    T.current = { from, to, skip: new Set(), t0: performance.now(), d: Math.pow(glide, 2) * 10000 };
    commit(d);
  };
  const morph = (u: number) => {
    setMixX(u);
    T.current = null;
    const a = mem[mixA], b = mem[mixB];
    edit((d) => {
      for (const [k] of P) {
        const x = a.p[k], y = b.p[k], q = u < 0.5 ? x : y;
        d.p[k] = { ...q, n: x.n + (y.n - x.n) * u, amp: x.amp + (y.amp - x.amp) * u, spd: x.spd + (y.spd - x.spd) * u, ph: x.ph + (y.ph - x.ph) * u, st: x.st.map((v, i) => v + (y.st[i] - v) * u) };
      }
      const q = u < 0.5 ? a : b;
      d.hold = q.hold; d.lock = q.lock; d.disc = q.disc; d.filt = q.filt;
    }, false);
    setCur(-1);
  };

  // ---------------------------------------------------------------- the field: time ago across, pitch up
  const X = (d: number) => R + (1 - d) * (W - 2 * R);
  const Y = (p: number) => H / 2 - (clamp(p, -30, 30) / 24) * (H / 2 - R);
  const toPad = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const cx = ((e.clientX - b.left) / b.width) * W, cy = ((e.clientY - b.top) / b.height) * H;
    edit((d) => { setV(d, 'delay', Math.sqrt(clamp(1 - (cx - R) / (W - 2 * R), 0, 1))); setV(d, 'pitch', 1 - (cy - R) / (H - 2 * R)); }, false);
  };
  const padKey = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const d = ({ ArrowLeft: ['delay', 1], ArrowRight: ['delay', -1], ArrowUp: ['pitch', 1], ArrowDown: ['pitch', -1] } as Record<string, [CKey, number]>)[e.key];
    if (!d) return;
    e.preventDefault();
    edit((x) => setV(x, d[0], x.p[d[0]].n + d[1] * (d[0] === 'pitch' ? 1 / 48 : 0.01)), !e.repeat);
  };
  const stepAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const i = clamp(Math.floor(((e.clientX - b.left) / b.width) * 8), 0, 7);
    const v = 1 - (2 * (e.clientY - b.top - 6)) / (b.height - 12);
    stepSel.current = i;
    edit((d) => { d.p[G].st[i] = clamp(Math.abs(v) < 0.06 ? 0 : v, -1, 1); d.p[G].sh = 3; }, false);
  };

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = window.requestAnimationFrame(draw);
      const c = cv.current, g = c?.getContext('2d');
      if (!c || !g) return;
      const s = SR.current, v = V.current, on = playing || mode === 'live';
      const w = W - 2 * R, m = H / 2;
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      if (v?.pk) {
        g.fillStyle = s.hold ? '#1f4d44' : '#12332d';
        const bw = w / 130;
        v.pk.forEach((p, i) => { const y = Math.max(1, Math.min(1, p) * (m - 24)); g.fillRect(W - R - (i + 1) * bw, m - y, Math.max(1, bw - 1), y * 2); });
      }
      g.font = '11px "IBM Plex Mono", monospace';
      for (const st of [-12, 0, 12]) { g.fillStyle = '#1c1c1c'; g.fillRect(R, Y(st), w, 1); g.fillStyle = '#666'; g.fillText(st ? `${sg(st, 0)} st` : '0', 4 + R, Y(st) - 4); }
      if (on && v?.f) {
        for (let i = 0; i + 6 < v.f.length; i += 7) {
          const d = v.f[i], L = v.f[i + 1], p0 = v.f[i + 2], p1 = v.f[i + 3], e = v.f[i + 4], sIdx = v.f[i + 5], u = v.f[i + 6];
          const rx = clamp((L * w) / 2, 5, w * 0.16);
          g.globalAlpha = 0.12 + 0.75 * Math.min(1, e);
          g.fillStyle = ['#ffdf5a', '#fff6d1', '#ff9d6b', '#8ff0d0'][sIdx % 4];
          g.beginPath();
          g.ellipse(X(d), Y(p0 + (p1 - p0) * u) + (((sIdx * 0.618) % 1) - 0.5) * 16, rx, 4 + 7 * Math.min(1, e), 0, 0, 7);
          g.fill();
        }
        g.globalAlpha = 1;
      }
      const bx = X(s.p.delay.n ** 2), by = Y(s.p.pitch.n * 48 - 24);
      const lq = (k: CKey) => (drag.current || !on || !s.run || !s.p[k].on ? s.p[k].n : v?.n[k] ?? s.p[k].n);
      const lx = X(lq('delay') ** 2), ly = Y(lq('pitch') * 48 - 24);
      if (Math.hypot(lx - bx, ly - by) > 3) {
        g.strokeStyle = '#fff';
        g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(bx, by); g.lineTo(lx, ly); g.stroke();
        g.beginPath(); g.arc(lx, ly, 7, 0, 7); g.stroke();
      }
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(bx, by, 13, 0, 7);
      g.fill();
      g.fillStyle = '#000';
      g.beginPath();
      g.arc(bx, by, 5, 0, 7);
      g.fill();
      g.fillStyle = '#888';
      g.textAlign = 'left';
      g.fillText('4 s ago', R, H - 7);
      g.textAlign = 'right';
      g.fillText('now', W - R, H - 7);
      if (on) g.fillText(`${Math.floor((v?.f.length ?? 0) / 7)} grains sounding`, W - R, 17);
      g.textAlign = 'left';
      // the modulator of the value being edited
      const sc = stp.current, c2 = sc?.getContext('2d');
      if (!sc || !c2) return;
      const z = s.p[G], cw = sc.width, ch = sc.height, mid = ch / 2, sw = cw / 8, a = mid - 6;
      c2.fillStyle = '#000';
      c2.fillRect(0, 0, cw, ch);
      c2.fillStyle = '#2e2e2e';
      c2.fillRect(0, mid, cw, 1);
      const ph = (((z.cg ? ((v?.c || 1) - 1) / cyc(z.spd) : (v?.t || 0) * Engine.rate(z.spd)) % 1) + 1) % 1;
      const run = on && z.on && s.run && z.sh < 4;
      if (z.sh === 3) {
        z.st.forEach((val, i) => {
          c2.fillStyle = run && ph * 8 >= i && ph * 8 < i + 1 ? '#fff' : i === stepSel.current ? '#ff9d6b' : '#00ff9c';
          const y = mid - val * a;
          c2.fillRect(i * sw + 3, Math.min(y, mid) - 1, sw - 6, Math.max(3, Math.abs(y - mid)));
        });
      } else {
        c2.strokeStyle = '#00ff9c';
        c2.lineWidth = 2;
        c2.beginPath();
        for (let i = 0; i <= 120; i++) {
          const p = i / 120;
          const val = z.sh === 0 ? Math.sin(2 * Math.PI * p) : z.sh === 1 ? 2 * p - 1 : z.sh === 2 ? 1 - 2 * p : z.sh === 4 ? ((Math.sin(Math.floor(p * 16) * 91.7) * 43758.5) % 1) : Math.sin(p * 9) * 0.6 + Math.sin(p * 23 + 1) * 0.35;
          const y = mid - val * a;
          if (i) c2.lineTo(p * cw, y); else c2.moveTo(0, y);
        }
        c2.stroke();
        if (run) { c2.fillStyle = '#fff'; c2.fillRect(ph * cw - 1, 4, 2, ch - 8); }
      }
    };
    raf = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(raf);
  }, [playing, mode, G]);

  // ---------------------------------------------------------------- the rows of controls
  const mod = S.p[G];
  const moving = (k: CKey) => S.run && S.p[k].on && (playing || mode === 'live') && !!live && live[k] !== undefined;
  const agitateAll = (on: boolean) => edit((d) => { for (const [k] of P) if (!NOMOD.includes(k)) d.p[k].on = on; if (on) d.run = true; });
  const row = (k: CKey, label: string) => {
    const q = S.p[k];
    const shown = moving(k) ? (live?.[k] ?? q.n) : q.n;
    return (
      <div key={k} style={{ display: 'grid', gridTemplateColumns: '90px minmax(0,1fr) 100px 26px 26px', gap: 8, alignItems: 'center', minHeight: 30, borderBottom: '1px solid var(--line-strong)' }}>
        <label htmlFor={`cv-${k}`} style={{ fontSize: 12, color: k === G ? 'var(--accent)' : undefined }}>{label}</label>
        <input id={`cv-${k}`} type="range" min={0} max={1} step={0.001} value={shown} style={{ accentColor: moving(k) ? '#ffdf5a' : '#00ff9c' }}
          onPointerDown={() => mark()} onChange={(e) => edit((d) => setV(d, k, +e.target.value), false)}
          onDoubleClick={() => edit((d) => setV(d, k, P.find((p) => p[0] === k)![2]))} />
        <span style={{ fontSize: 12, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{show(k, shown, S)}</span>
        {NOMOD.includes(k) ? <span /> : (
          <button title="switch this value's modulator on or off" aria-pressed={q.on} onClick={() => { setG(k); edit((d) => { d.p[k].on = !d.p[k].on; }); }}
            style={{ width: 20, height: 20, borderRadius: '50%', border: '2px solid #ffdf5a', background: q.on ? '#ffdf5a' : 'transparent', cursor: 'pointer', padding: 0 }} />
        )}
        {NOMOD.includes(k) ? <span /> : (
          <button title="edit this value's modulator" onClick={() => setG(k)}
            style={{ width: 24, height: 22, background: k === G ? 'var(--accent)' : 'transparent', color: k === G ? '#000' : q.on ? '#ffdf5a' : 'var(--fg-dim)', border: '1px solid var(--line-strong)', cursor: 'pointer', fontSize: 12, padding: 0 }}>{SI[q.sh]}</button>
        )}
      </div>
    );
  };
  const small = (label: string, value: number, fmt: string, on: (v: number) => void, disabled = false) => (
    <div style={{ display: 'grid', gridTemplateColumns: '90px minmax(0,1fr) 100px', gap: 8, alignItems: 'center', minHeight: 30, opacity: disabled ? 0.4 : 1 }}>
      <span style={{ fontSize: 12 }}>{label}</span>
      <input type="range" min={0} max={1} step={0.002} value={value} disabled={disabled} style={{ accentColor: '#00ff9c' }} onPointerDown={() => mark()} onChange={(e) => on(+e.target.value)} />
      <span style={{ fontSize: 12, textAlign: 'right' }}>{fmt}</span>
    </div>
  );

  return (
    <ScreenFrame
      title="Couvée"
      subtitle="instrument · grain streams: up to 32 streams give birth to grains, every value has its own modulator"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button active={playing} onClick={() => setPlaying(!playing)}>{playing ? '■ Stop (space)' : '▶ Play (space)'}</Button>
            <Button active={mode === 'take'} onClick={() => void input('take')}>{mode === 'take' ? `■ Stop recording (${(V.current?.rn ?? 0) / (engine.context?.sampleRate ?? 48000) | 0} s)` : '● Record input'}</Button>
            <Button active={mode === 'live'} onClick={() => void input('live')}>{mode === 'live' ? 'Stop live input' : 'Live input'}</Button>
            <Button active={recording} onClick={() => void toggleRec()}>{recording ? '■ Stop · save to library' : '● Record performance → library'}</Button>
            <Button onClick={() => fileIn.current?.click()}>Open a sound file</Button>
            <input ref={fileIn} type="file" accept="audio/*,.aif,.aiff,.aifc" hidden onChange={(e) => { void openFile(e.target.files?.[0]); e.target.value = ''; }} />
            <Button small disabled={!canUndo} onClick={doUndo}>Undo</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.5fr) minmax(360px,1fr)', gap: 16, alignItems: 'start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
                Drag the ball: left and right is how long ago the grains are cut from (the right edge is now), up and down is their pitch. Birth sets how often each stream starts a grain: up to about 20 a second you hear a rhythm, faster than that the births become a note. Yellow shapes are grains sounding.
              </span>
              <canvas ref={cv} width={W} height={H} tabIndex={0} aria-label="Grain field. Left and right arrows change delay, up and down change pitch."
                onPointerDown={(e) => { mark(); drag.current = true; e.currentTarget.setPointerCapture(e.pointerId); toPad(e); }}
                onPointerMove={(e) => drag.current && toPad(e)} onPointerUp={() => { drag.current = false; }} onPointerCancel={() => { drag.current = false; }} onKeyDown={padKey}
                style={{ width: '100%', height: 'auto', aspectRatio: `${W} / ${H}`, border: '1px solid var(--line-strong)', touchAction: 'none', cursor: 'crosshair' }} />
              <div style={{ fontSize: 12 }}>
                {!ready ? 'starting the audio engine…' : V.current ? `${V.current.src ? `${V.current.src.toFixed(1)} s of sound in the engine` : 'no sound in the engine yet: select one in the library or open a file'} · ${playing || mode === 'live' ? `${Math.floor((V.current.f.length) / 7)} grains sounding` : 'stopped'}` : 'waiting for the engine…'}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <Button small active={S.hold} onClick={() => edit((d) => { d.hold = !d.hold; })} title="stop listening and keep cutting from the last few seconds">{S.hold ? 'Holding sound' : 'Hold sound'}</Button>
                <Button small active={S.lock} onClick={() => edit((d) => { d.lock = !d.lock; })} title="births snap to musical notes, so a fast birth rate plays a pitch">Birth plays notes</Button>
                <Button small active={S.disc} onClick={() => edit((d) => { d.disc = !d.disc; })} title="pitch and sweep move in whole semitones">Whole semitones</Button>
                <span className="label">Filter</span>
                <select className="select" value={S.filt} onChange={(e) => edit((d) => { d.filt = +e.target.value; })}>
                  <option value={0}>Low-pass</option><option value={1}>Band-pass</option><option value={2}>High-pass</option>
                </select>
              </div>
              <Panel title="Memories" foldKey="couvee-mem" fold>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, minmax(0,1fr))', gap: 6 }}>
                  {Array.from({ length: 16 }, (_, i) => <Button key={i} small active={i === cur} onClick={() => recall(i)} title={i === 14 ? 'nudge the sound a little' : i === 15 ? 'a full surprise' : i < FACT_NAMES.length ? `memory ${i + 1} (first made as: ${FACT_NAMES[i]})` : `memory ${i + 1}`}>{i + 1}</Button>)}
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                  <Button small active={store} onClick={() => { setStore(!store); say(store ? '' : 'Pick a memory from 1 to 14 to overwrite.'); }}>Store in a memory</Button>
                  <span className="label">Glide</span>
                  <input type="range" min={0} max={1} step={0.005} value={glide} onChange={(e) => setGlide(+e.target.value)} style={{ accentColor: '#00ff9c', width: 160 }} />
                  <span style={{ fontSize: 12 }}>{(glide * glide * 10).toFixed(1)} s</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0,1fr) auto', gap: 10, alignItems: 'center', marginTop: 8 }}>
                  <select className="select" value={mixA} onChange={(e) => setMixA(+e.target.value)} aria-label="Morph from">{Array.from({ length: 14 }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}</select>
                  <input type="range" min={0} max={1} step={0.001} value={mixX} onChange={(e) => morph(+e.target.value)} aria-label="Morph between two memories" style={{ accentColor: '#00ff9c' }} />
                  <select className="select" value={mixB} onChange={(e) => setMixB(+e.target.value)} aria-label="Morph to">{Array.from({ length: 14 }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}</select>
                </div>
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Memories hold every value and every modulator. They are kept in this browser. Memory 15 nudges the sound; 16 is a full surprise.</span>
              </Panel>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0, maxHeight: 'calc(100vh - 150px)', overflowY: 'auto', paddingRight: 6 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <Button small onClick={() => agitateAll(true)} title="switch every value's modulator on">Modulate all</Button>
                <Button small onClick={() => agitateAll(false)} title="switch every modulator off, so each value holds still">Remove all modulation</Button>
                <Button small active={S.run} onClick={() => edit((d) => { d.run = !d.run; })} title="mute or unmute all modulators without changing them">{S.run ? 'modulation running' : 'modulation paused'}</Button>
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{P.filter(([k]) => S.p[k].on).length} of {P.length - NOMOD.length} modulated</span>
              </div>
              <Panel title="Values" foldKey="couvee-vals" fold>{P.map(([k, l]) => row(k, l))}</Panel>
              <Panel title={`Modulator of ${P.find((p) => p[0] === G)![1]}`} foldKey="couvee-mod" fold aside={<Button small active={mod.on} onClick={() => edit((d) => { d.p[G].on = !d.p[G].on; })}>{mod.on ? 'active' : 'not active'}</Button>}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 6, marginBottom: 6 }}>
                  {SH.map((name, i) => <Button key={name} small active={mod.sh === i} onClick={() => edit((d) => { d.p[G].sh = i; if (i > 3) d.p[G].cg = false; if (d.p[G].amp > 0) d.p[G].on = true; })}>{SI[i]} {name}</Button>)}
                </div>
                {small('Depth', mod.amp, pc(mod.amp), (v) => edit((d) => { d.p[G].amp = v; d.p[G].on = v > 0; }, false))}
                {small('Rate', mod.spd, rateText(mod.sh, mod.cg, mod.spd), (v) => edit((d) => { d.p[G].spd = v; }, false), mod.sh === 4)}
                {small('Fan out', mod.ph, pc(mod.ph), (v) => edit((d) => { d.p[G].ph = v; }, false), mod.sh > 3)}
                <canvas ref={stp} width={600} height={92} tabIndex={0} aria-label="Eight steps. Press to draw them."
                  onPointerDown={(e) => { mark(); stepDrag.current = true; e.currentTarget.setPointerCapture(e.pointerId); stepAt(e); }}
                  onPointerMove={(e) => stepDrag.current && stepAt(e)} onPointerUp={() => { stepDrag.current = false; }} onPointerCancel={() => { stepDrag.current = false; }}
                  style={{ width: '100%', height: 92, border: '1px solid var(--line-strong)', marginTop: 6, touchAction: 'none', cursor: 'ns-resize' }} />
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <Button small active={mod.cg} disabled={mod.sh > 3} onClick={() => edit((d) => { d.p[G].cg = !d.p[G].cg; })} title="a cycle lasts a number of grains, so with 8 grains each step lands on one grain">Count grains</Button>
                </div>
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Press the circle beside a value to switch its modulator on, and the symbol next to it to edit it here. Fan out gives every stream a different place in the cycle, so 32 streams can spread into a chord, a pan or a sweep. Drawing on the step display turns the shape into steps.</span>
              </Panel>
            </div>
          </div>
        </>
      }
    />
  );
}
