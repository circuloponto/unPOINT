/**
 * Cut-up turntables: four turntables spin discs glued from slices of sound, with a beat, VOID at the joins, scenes, effects
 * per sound and hold pads played from the keyboard. It runs as its own page (public/cutup/index.html) inside this screen,
 * but it plays in unPOINT's own audio: its sound goes into the FX channel of this screen (the dock in the corner), so it
 * can be processed and recorded like any other instrument.
 *
 * The library is the page's folder of sounds: "Randomise" builds the four records from library sounds, and one selected
 * sound can be put into the crate of one record from here.
 */
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { fxIn } from '../../audio/fxChannel';
import { Button, Select } from '../../components/ui';
import { encodeWav } from '../../lib/wav';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

/** the page takes 43 seconds of a sound at most, from its middle; longer sounds are cut before they are handed over */
const MAX_SECS = 120;

/** what the page finds on this window: unPOINT's audio context and its rate, where to send its sound, and the library */
interface Host {
  ensure(): Promise<AudioContext>;
  out(ctx: AudioContext): AudioNode;
  Node: typeof AudioWorkletNode;
  rate: number;
  library(): { id: string; name: string }[];
  wav(id: string): Promise<ArrayBuffer>;
  loaded?: boolean;
  node?: AudioWorkletNode | ScriptProcessorNode | null;
}
const host = (): Host => {
  const w = window as unknown as { __unpointCutup?: Host };
  return (w.__unpointCutup ??= {
    ensure: () => engine.ensure(),
    out: (ctx) => fxIn('cutup', ctx),
    Node: AudioWorkletNode,
    rate: 0,
    library: () => useApp.getState().sounds.filter((s) => s.duration > 0.05).map((s) => ({ id: s.id, name: s.name })),
    wav: async (id) => {
      const b = await getBuffer(id);
      if (!b) throw new Error('sound not found');
      const n = Math.min(b.length, Math.floor(b.sampleRate * MAX_SECS));
      const o = Math.floor((b.length - n) / 2);
      const ch: Float32Array[] = [];
      for (let c = 0; c < b.numberOfChannels; c++) ch.push(b.getChannelData(c).slice(o, o + n));
      return encodeWav(ch, b.sampleRate).arrayBuffer();
    },
  });
};

export function CutupView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const count = useApp((s) => s.sounds.length);
  const frame = useRef<HTMLIFrameElement>(null);
  const [rate, setRate] = useState(0);
  const [to, setTo] = useState('0');
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  /** the page builds its own sounds at the audio rate as it opens, so it is shown only once unPOINT's audio is there */
  useEffect(() => {
    let alive = true;
    const h = host();
    void engine.ensure().then((ctx) => { h.rate = ctx.sampleRate; if (alive) setRate(ctx.sampleRate); }).catch(() => { if (alive) setMsg({ text: 'audio could not start: click anywhere and open the instrument again', error: true }); });
    return () => {
      alive = false;
      // leaving the screen stops the instrument's engine, which lives in unPOINT's audio
      const n = h.node;
      h.node = null;
      if (n) {
        try { if ('port' in n) n.port.postMessage({ t: 'die' }); else n.onaudioprocess = null; n.disconnect(); } catch { /* already gone */ }
      }
    };
  }, []);

  const add = () => {
    if (!sound) { setMsg({ text: 'select a sound in the library first', error: true }); return; }
    frame.current?.contentWindow?.postMessage({ type: 'unpoint-add', id: sound.id, name: sound.name, to: Number(to) }, '*');
    setMsg({ text: `${sound.name} goes into ${to === '-1' ? 'the crates of all four records' : `the crate of Record ${Number(to) + 1}`}: tap slices to glue it in` });
  };

  return (
    <ScreenFrame
      title="Cut-up turntables"
      subtitle="instrument · four turntables of glued slices, a beat, scenes and hold pads, fed by your library"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Select value={to} onChange={setTo} options={[{ value: '0', label: 'Record 1' }, { value: '1', label: 'Record 2' }, { value: '2', label: 'Record 3' }, { value: '3', label: 'Record 4' }, { value: '-1', label: 'All four records' }]} />
            <Button primary disabled={!sound || !rate} onClick={add} title="the sound selected in the library goes into the crate of the record chosen at the left">→ put the selected library sound in its crate</Button>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{count ? `Randomise (key D) draws from the ${count} sounds of the library` : 'the library is empty: the records use the built-in sounds'}</span>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          {rate > 0 && (
            <iframe
              ref={frame}
              src="/cutup/index.html"
              title="Cut-up turntables"
              style={{ width: '100%', height: 'calc(100vh - 170px)', minHeight: 1200, border: '1px solid var(--line-strong)', background: '#000' }}
            />
          )}
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Click inside the instrument before using its keys: 1–4 switch the records, Q W E R throw them, Space starts and stops, B the beat, N VOID, arrows change scene, D randomises. The instrument plays through this screen's FX channel (the dock in the corner): put effects or a random chain there, and record takes to the library from it.
          </span>
        </>
      }
    />
  );
}
