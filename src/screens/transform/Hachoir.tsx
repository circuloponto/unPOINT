/**
 * Hachoir: a fragment shuffler in the manner of the GRM shuffling tools. The last three seconds of sound are chopped into
 * fragments that are replayed at random delays, with several sounds (tabs) playing together, per-fragment EQ,
 * agitation, memories and morphing. It runs as its own page (public/hachoir.html) inside this screen; library sounds
 * are sent into it, and what it plays can be recorded back into the library.
 */
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { Button } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

export function HachoirView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const frame = useRef<HTMLIFrameElement>(null);
  const sent = useRef<string[]>([]);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  /** a recording made inside Hachoir arrives here and is stored in the library, with the sounds that were sent in as its parents */
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.type !== 'unpoint-save') return;
      const { l, r, rate } = e.data as { l: Float32Array; r: Float32Array; rate: number };
      void addRendered({
        channels: [l, r], sampleRate: rate, name: 'hachoir', parents: [...new Set(sent.current)], tags: [],
        recipe: [{ module: 'Hachoir (played)', params: { sounds: new Set(sent.current).size } }],
      }).then((s) => {
        useApp.getState().setLibraryTab('TRANSF');
        setMsg({ text: `saved ${s.name} to the library` });
      });
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);

  const send = async (replace: boolean) => {
    if (!sound) { setMsg({ text: 'select a sound in the library first', error: true }); return; }
    const b = await getBuffer(sound.id);
    if (!b) { setMsg({ text: 'could not load that sound', error: true }); return; }
    const n = Math.min(b.length, Math.floor(b.sampleRate * 300));
    const l = b.getChannelData(0).slice(0, n);
    const r = b.getChannelData(Math.min(1, b.numberOfChannels - 1)).slice(0, n);
    frame.current?.contentWindow?.postMessage({ type: 'unpoint-load', name: sound.name, l, r, rate: b.sampleRate, replace }, '*', [l.buffer, r.buffer]);
    sent.current.push(sound.id);
    setMsg({ text: `${sound.name} sent to Hachoir${n < b.length ? ' (first five minutes)' : ''}` });
  };

  return (
    <ScreenFrame
      title="Hachoir"
      subtitle="instrument · fragment shuffler"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button primary disabled={!sound} onClick={() => void send(false)} title="opens a new tab in Hachoir with the sound selected in the library">+ selected library sound as a new tab</Button>
            <Button disabled={!sound} onClick={() => void send(true)} title="replaces the sound of the tab that is open in Hachoir">↻ replace this tab's sound</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <iframe
            ref={frame}
            src="/hachoir.html"
            title="Hachoir"
            allow="microphone; autoplay"
            style={{ width: '100%', height: 'calc(100vh - 190px)', minHeight: 760, border: '1px solid var(--line-strong)', background: '#2140c8' }}
          />
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Hachoir has its own sound engine. Use its "Record output" button to put what it plays into the library (Transform tab). Its sounds and settings are remembered by the browser; the library sounds you send are only kept inside Hachoir.
          </span>
        </>
      }
    />
  );
}
