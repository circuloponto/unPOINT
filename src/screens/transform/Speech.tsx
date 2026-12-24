/**
 * Speech generation: a voice says some text, and the take can be kept as a library sound to harvest from.
 * The browser's own voice can be heard but not captured (the browser does not give that audio to the page), so a take you can keep
 * comes from the local helper (tools/mfa-helper.py), which uses macOS `say` or espeak-ng. A generated voice is synthetic: it is
 * source material to cut up, not a reliable source of isolated, linguistically exact phonemes.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Panel, Select } from '../../components/ui';
import { decodeBlob } from '../../audio/buffers';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';

const input: React.CSSProperties = { background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px', font: 'inherit', fontSize: 12, minWidth: 0 };
const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' };

export function Speech() {
  const [text, setText] = useState('The consonants arrive before the meaning.');
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voice, setVoice] = useState('');
  const [url, setUrl] = useState(() => { try { return localStorage.getItem('unpoint.align.url') ?? 'http://localhost:8765'; } catch { return 'http://localhost:8765'; } });
  const [hVoices, setHVoices] = useState<string[]>([]);
  const [hVoice, setHVoice] = useState('');
  const [state, setState] = useState<'idle' | 'speaking' | 'making'>('idle');
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const hasBrowser = typeof speechSynthesis !== 'undefined';

  useEffect(() => {
    if (!hasBrowser) return;
    const f = () => setVoices(speechSynthesis.getVoices());
    f();
    speechSynthesis.addEventListener('voiceschanged', f);
    return () => { speechSynthesis.removeEventListener('voiceschanged', f); speechSynthesis.cancel(); abort.current?.abort(); };
  }, [hasBrowser]);

  const stop = () => { if (hasBrowser) speechSynthesis.cancel(); abort.current?.abort(); setState('idle'); };
  const say = () => {
    if (!hasBrowser) { setMsg({ t: 'this browser has no speech voices', err: true }); return; }
    if (!text.trim()) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = voices.find((x) => x.name === voice);
    if (v) { u.voice = v; u.lang = v.lang; }
    u.onend = () => setState('idle');
    u.onerror = (e) => { setState('idle'); if (e.error !== 'canceled' && e.error !== 'interrupted') setMsg({ t: `the voice failed: ${e.error}`, err: true }); };
    setState('speaking');
    setMsg({ t: 'speaking with the browser voice: you can hear it, but it cannot be kept. Use "Make a take" for that.' });
    speechSynthesis.speak(u);
  };

  const base = url.replace(/\/+$/, '');
  const look = async () => {
    try {
      localStorage.setItem('unpoint.align.url', url);
      const r = await fetch(`${base}/voices`, { signal: AbortSignal.timeout(3000) });
      const j = (await r.json()) as { engine: string | null; voices: string[] };
      if (!j.engine) { setMsg({ t: 'the helper is running but has no speech engine (macOS say or espeak-ng)', err: true }); return; }
      setHVoices(j.voices); setMsg({ t: `helper ready: ${j.engine}, ${j.voices.length} voices` });
    } catch { setMsg({ t: `no helper answers at ${base}. Start it with: python3 tools/mfa-helper.py`, err: true }); }
  };
  const make = async () => {
    if (!text.trim()) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setState('making'); setMsg({ t: 'making the take…' });
    try {
      const r = await fetch(`${base}/tts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice: hVoice }), signal: ac.signal });
      const j = (await r.json().catch(() => null)) as { audio?: string; engine?: string; error?: string } | null;
      if (!r.ok || !j?.audio) throw new Error(j?.error ?? `the helper failed (${r.status})`);
      const bytes = Uint8Array.from(atob(j.audio), (c) => c.charCodeAt(0));
      const buf = await decodeBlob(new Blob([bytes], { type: 'audio/wav' }));
      if (buf.duration < 0.05 || !buf.getChannelData(0).some((x) => Math.abs(x) > 1e-4)) throw new Error('the voice produced silence');
      const name = text.trim().slice(0, 28).replace(/\s+/g, '_');
      const s = await addRendered({ channels: Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c).slice()), sampleRate: buf.sampleRate, name: `tts_${name}`, parents: [], tags: ['tts', 'synthetic'], recipe: [{ module: 'Speech generation', params: { engine: j.engine ?? '', voice: hVoice || 'default', text: text.slice(0, 200) } }] });
      useApp.getState().updateSound(s.id, { notes: `synthetic speech · ${j.engine} · voice ${hVoice || 'default'} · “${text.slice(0, 200)}”` });
      useApp.getState().select(s.id);
      setMsg({ t: `kept as “${s.name}” and selected. Open Phonetic harvest to cut it into pieces.` });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setMsg({ t: `no take: ${(e as Error).message}`, err: true });
    } finally { setState('idle'); }
  };

  return (
    <Panel title="Speech: a voice says your text" foldKey="clatter-speech" fold defaultShut aside={<span className="label">{state === 'idle' ? 'ready' : state}</span>}>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} spellCheck={false} aria-label="text to speak" style={{ ...input, width: '100%', resize: 'vertical' }} />
      <div style={row}>
        <Select value={voice} options={[{ value: '', label: hasBrowser ? (voices.length ? 'default browser voice' : 'default browser voice (none listed yet)') : 'no browser voices' }, ...voices.map((v) => ({ value: v.name, label: `${v.name} (${v.lang})` }))]} onChange={setVoice} />
        <Button active={state === 'speaking'} onClick={say}>▶ Say it (listen only)</Button>
        <Button small onClick={stop}>Stop</Button>
      </div>
      <div style={row}>
        <input style={{ ...input, width: 190 }} value={url} onChange={(e) => setUrl(e.target.value)} aria-label="helper address" />
        <Button small onClick={() => void look()}>Check the helper</Button>
        {hVoices.length > 0 && <Select value={hVoice} options={[{ value: '', label: 'default voice' }, ...hVoices.map((v) => ({ value: v, label: v }))]} onChange={setHVoice} />}
        <Button disabled={state === 'making'} onClick={() => void make()}>Make a take I can keep</Button>
      </div>
      {msg && <div style={{ color: msg.err ? 'var(--danger)' : 'var(--accent)', fontSize: 12 }}>{msg.t}</div>}
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The browser voice only plays. A take you can keep comes from the helper on this computer (tools/mfa-helper.py, using macOS say or espeak-ng) and becomes a library sound tagged tts and synthetic, with its voice and text in the notes. Synthetic speech is source material to cut up, not a source of clean isolated phonemes.</span>
    </Panel>
  );
}
