/**
 * Oblique: up to eight tilted reading heads over a scrolling sonogram of the last ten seconds. Each head is a delay and a
 * band of frequencies with its own feedback and pan; tilted, it reads high and low frequencies at different times, so
 * sounds smear into glides. It runs as its own page (public/oblique.html) inside this screen; a library sound is sent
 * into it, and what it plays can be recorded back into the library.
 */
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { Button } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

export function ObliqueView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const frame = useRef<HTMLIFrameElement>(null);
  const sent = useRef<{ id: string; name: string } | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  /** a recording made inside Oblique arrives here and is stored in the library, with the sound that was sent in as its parent */
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.type !== 'unpoint-save') return;
      const { l, r, rate } = e.data as { l: Float32Array; r: Float32Array; rate: number };
      const from = sent.current;
      void addRendered({
        channels: [l, r], sampleRate: rate, name: from ? `${from.name}_oblique` : 'oblique', parents: from ? [from.id] : [], tags: [],
        recipe: [{ module: 'Oblique (played)', params: {} }],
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
    setMsg({ text: `${sound.name} sent to Oblique${n < b.length ? ' (first five minutes)' : ''}` });
  };

  return (
    <ScreenFrame
      title="Oblique"
      subtitle="instrument · tilted reading heads over the spectrum"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button primary disabled={!sound} onClick={() => void send()} title="the sound selected in the library replaces the one playing in Oblique">→ send the selected library sound</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <iframe
            ref={frame}
            src="/oblique.html"
            title="Oblique"
            allow="microphone; autoplay"
            style={{ width: '100%', height: 'calc(100vh - 190px)', minHeight: 900, border: '1px solid var(--line-strong)', background: '#000' }}
          />
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Oblique has its own sound engine: it does not pass through unPOINT's master or FX channels. Use its "Record output" button to put what it plays into the library (Transform tab). Its settings and memories are remembered by the browser; the sound you send is not, so send it again after a reload.
          </span>
        </>
      }
    />
  );
}
