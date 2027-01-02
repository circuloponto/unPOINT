/**
 * Bare turntable: a turntable with the music taken away. Four pickups are dragged over two spinning platters, the motor and
 * the things on the bench; the platter is prepared with pieces of material. It runs as its own page
 * (public/turntable/index.html) inside this screen, but it plays in unPOINT's own audio: its sound goes into the FX channel
 * of this screen (the dock in the corner), so it can be processed and recorded like any other instrument.
 *
 * Library sounds go onto the materials of the platter: a piece of a material that carries a sound plays that sound when it
 * passes under a pickup, at the speed and in the direction the platter turns, louder the harder the pickup presses.
 */
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { fxIn } from '../../audio/fxChannel';
import { Button, Select } from '../../components/ui';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

/** the materials that can be laid on the platter, by their number in the page's engine */
const SURFACES: [number, string][] = [[1, 'Record A'], [2, 'Record B'], [3, 'Sanded record'], [4, 'Ironed record'], [5, 'Sandpaper'], [6, 'Foil'], [7, 'Tape'], [8, 'Rubber'], [9, 'Screws'], [0, 'Bare metal (the whole platter)']];
const KEY = 'unpoint.turntable.samples';
const MAX_SECS = 30;

/** what the page finds on this window: unPOINT's audio context, where to send its sound, and its running sound engine */
interface Host { ensure(): Promise<AudioContext>; out(ctx: AudioContext): AudioNode; Node: typeof AudioWorkletNode; loaded?: boolean; node?: AudioWorkletNode | ScriptProcessorNode | null }
const host = (): Host => {
  const w = window as unknown as { __unpointTurntable?: Host };
  return (w.__unpointTurntable ??= { ensure: () => engine.ensure(), out: (ctx) => fxIn('turntable', ctx), Node: AudioWorkletNode });
};
const readMap = (): Record<string, string> => { try { const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown; return o && typeof o === 'object' ? (o as Record<string, string>) : {}; } catch { return {}; } };

export function TurntableView() {
  const setView = useApp((s) => s.setView);
  const sounds = useApp((s) => s.sounds);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const frame = useRef<HTMLIFrameElement>(null);
  const [map, setMap] = useState<Record<string, string>>(readMap);
  const [surface, setSurface] = useState('1');
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  host();

  const keep = (m: Record<string, string>) => { setMap(m); try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* storage full */ } };

  /** one library sound, mixed to mono and at most thirty seconds, goes onto one material */
  const put = async (m: number, id: string, quiet: boolean): Promise<boolean> => {
    const s = useApp.getState().sounds.find((x) => x.id === id);
    const b = s ? await getBuffer(id) : null;
    if (!s || !b) return false;
    const n = Math.min(b.length, Math.floor(b.sampleRate * MAX_SECS));
    const mono = new Float32Array(n);
    for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / b.numberOfChannels; }
    frame.current?.contentWindow?.postMessage({ type: 'unpoint-sample', m, b: mono, rate: b.sampleRate, name: s.name, quiet }, '*', [mono.buffer]);
    return true;
  };

  /** a different library sound on every material, at random */
  const fill = async () => {
    const all = useApp.getState().sounds.filter((s) => s.duration > 0.3);
    if (!all.length) { setMsg({ text: 'the library is empty: add sounds first', error: true }); return; }
    const pool = [...all].sort(() => Math.random() - 0.5);
    const m: Record<string, string> = {};
    for (let i = 0; i < SURFACES.length - 1; i++) {
      const s = pool[i % pool.length];
      if (await put(SURFACES[i][0], s.id, true)) m[String(SURFACES[i][0])] = s.id;
    }
    keep(m);
    setMsg({ text: `${Object.keys(m).length} library sounds are on the materials of the platter. "Surprise me" or a setup lays pieces of them down.` });
  };
  const fillRef = useRef(fill);
  fillRef.current = fill;

  /** when the page is ready it gets the sounds it had last time, or a first random set from the library */
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.type !== 'unpoint-turntable-ready') return;
      const m = readMap();
      if (Object.keys(m).length) {
        void (async () => {
          const ok: Record<string, string> = {};
          for (const [k, id] of Object.entries(m)) if (await put(Number(k), id, true)) ok[k] = id;
          keep(ok);
        })();
      } else if (useApp.getState().sounds.length) void fillRef.current();
    };
    window.addEventListener('message', on);
    return () => {
      window.removeEventListener('message', on);
      // leaving the screen stops the instrument's engine, which lives in unPOINT's audio
      const h = host();
      const n = h.node;
      h.node = null;
      if (n) {
        try { if ('port' in n) n.port.postMessage({ t: 'die' }); else n.onaudioprocess = null; n.disconnect(); } catch { /* already gone */ }
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const putSelected = async () => {
    if (!sound) { setMsg({ text: 'select a sound in the library first', error: true }); return; }
    if (!(await put(Number(surface), sound.id, false))) { setMsg({ text: 'could not load that sound', error: true }); return; }
    keep({ ...map, [surface]: sound.id });
    setMsg({ text: `${sound.name} is on ${SURFACES.find((x) => String(x[0]) === surface)?.[1] ?? 'the platter'}${sound.duration > MAX_SECS ? ` (first ${MAX_SECS} seconds)` : ''}` });
  };
  const clear = () => {
    frame.current?.contentWindow?.postMessage({ type: 'unpoint-clear' }, '*');
    keep({});
    setMsg({ text: 'your sounds are off the platter: the records are the built-in ones again' });
  };

  const names = SURFACES.filter(([m]) => map[String(m)]).map(([m, label]) => `${label}: ${sounds.find((s) => s.id === map[String(m)])?.name ?? '(gone from the library)'}`);

  return (
    <ScreenFrame
      title="Bare turntable"
      subtitle="instrument · four pickups over two prepared platters that carry your sounds and turn against each other"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button primary onClick={() => void fill()} title="a different library sound, chosen at random, on every material of the platter">⚄ library sounds on every material</Button>
            <Select value={surface} onChange={setSurface} options={SURFACES.map(([m, label]) => ({ value: String(m), label }))} />
            <Button disabled={!sound} onClick={() => void putSelected()} title="the sound selected in the library goes on the material chosen at the left">→ put the selected library sound on it</Button>
            <Button disabled={!Object.keys(map).length} onClick={clear}>✕ take my sounds off</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          {names.length > 0 && <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>On the platter · {names.join(' · ')}</span>}
          <iframe
            ref={frame}
            src="/turntable/index.html"
            title="Bare turntable"
            style={{ width: '100%', height: 'calc(100vh - 190px)', minHeight: 1100, border: '1px solid var(--line-strong)', background: '#000' }}
          />
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            There are two platters, each with its own speed, direction and pieces; the hold pads (keys Q W E R and U I O P) stop, reverse, halve or double one of them while held, and scenes keep whole setups to jump between. Click inside the instrument before using its keys. A piece of material that carries one of your sounds plays it when it passes under a pickup: the platter's speed and direction set the pitch, the pickup's Pressure sets how loud, and turning the platter by hand scrubs it. Where the piece lies decides which part of the sound is heard. The instrument plays through this screen's FX channel (the dock in the corner): put effects or a random chain there, and record takes to the library from it.
          </span>
        </>
      }
    />
  );
}
