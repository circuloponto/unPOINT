/**
 * Evolution: the timbre of the sound is sampled at intervals, and the output glides from one sampled timbre to the next,
 * so the colour of the sound stays and its attacks go. Scale (pitch) and Shift move the result; Purity keeps the strongest
 * partials and Grain shakes them. It runs as its own page (public/evolution.html) inside this screen; a library sound is
 * sent into it, and what it plays can be recorded back into the library.
 */
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { Button } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

export function EvolutionView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const frame = useRef<HTMLIFrameElement>(null);
  const sent = useRef<{ id: string; name: string } | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  /** a recording made inside Evolution arrives here and is stored in the library, with the sound that was sent in as its parent */
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.type !== 'unpoint-save') return;
      const { l, r, rate } = e.data as { l: Float32Array; r: Float32Array; rate: number };
      const from = sent.current;
      void addRendered({
        channels: [l, r], sampleRate: rate, name: from ? `${from.name}_evolution` : 'evolution', parents: from ? [from.id] : [], tags: [],
        recipe: [{ module: 'Evolution (played)', params: {} }],
      }).then((s) => {
        useApp.getState().setLibraryTab('TRANSF');
        setMsg({ text: `saved ${s.name} to the library` });
      }).catch((err: unknown) => setMsg({ text: err instanceof Error ? err.message : 'could not save the recording', error: true }));
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);

  const send = async () => {
    if (!sound) { setMsg({ text: 'select a sound in the library first', error: true }); return; }
    const b = await getBuffer(sound.id);
    if (!b) { setMsg({ text: 'could not load that sound', error: true }); return; }
    const n = Math.min(b.length, Math.floor(b.sampleRate * 300));
    const l = b.getChannelData(0).slice(0, n);
    const r = b.getChannelData(Math.min(1, b.numberOfChannels - 1)).slice(0, n);
    frame.current?.contentWindow?.postMessage({ type: 'unpoint-load', name: sound.name, l, r, rate: b.sampleRate }, '*', [l.buffer, r.buffer]);
    sent.current = { id: sound.id, name: sound.name };
    setMsg({ text: `${sound.name} sent to Evolution${n < b.length ? ' (first five minutes)' : ''}` });
  };

  return (
    <ScreenFrame
      title="Evolution"
      subtitle="instrument · a timbre sampled at intervals, gliding from one to the next"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button primary disabled={!sound} onClick={() => void send()} title="the sound selected in the library replaces the one playing in Evolution">→ send the selected library sound</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <iframe
            ref={frame}
            src="/evolution.html"
            title="Evolution"
            allow="microphone; autoplay"
            style={{ width: '100%', height: 'calc(100vh - 190px)', minHeight: 900, border: '1px solid var(--line-strong)', background: '#000' }}
          />
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Evolution has its own sound engine: it does not pass through unPOINT's master or FX channels. Use its "Record output" button to put what it plays into the library (Transform tab). Its settings and memories are remembered by the browser; the sound you send is not, so send it again after a reload.
          </span>
        </>
      }
    />
  );
}
