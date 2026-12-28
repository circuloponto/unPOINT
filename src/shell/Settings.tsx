import { useState } from 'react';
import { Button, Panel } from '../components/ui';
import { loadSessionFile, saveSessionFile } from '../lib/session';
import { useApp } from '../state/store';
import { BackupSection } from './Backup';

const ACCENTS = ['#00ff9c', '#ff9c3a', '#35c7ff', '#ff4fa3', '#c8ff3a', '#b58cff'];

/** Schaeffer-style typomorphology: how a sound is made (facture) and what it is made of (mass), as listening terms. */
export const TYPOMORPHOLOGY = ['impulsive', 'sustained', 'iterative', 'tonic', 'complex', 'varied', 'granular', 'stable', 'evolving', 'dense', 'thin', 'resonant'];

export function SettingsOverlay({ onClose, onTour }: { onClose: () => void; onTour: () => void }) {
  const accent = useApp((s) => s.accent);
  const setAccent = useApp((s) => s.setAccent);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const lowCpu = useApp((s) => s.lowCpu);
  const setLowCpu = useApp((s) => s.setLowCpu);
  const addVocabulary = useApp((s) => s.addVocabulary);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await saveSessionFile();
      setMsg({ text: `saved ${r.name}: ${r.sounds} sounds, ${(r.bytes / 1e6).toFixed(1)} MB` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'could not save', error: true });
    }
    setBusy(false);
  };
  const load = async (f: File | undefined) => {
    if (!f) return;
    if (!confirm('Loading a session replaces your current library and settings. Save the current session first if you want to keep it. Continue?')) return;
    setBusy(true);
    setMsg(null);
    try {
      const n = await loadSessionFile(f, (t) => setMsg({ text: t }));
      setMsg({ text: `loaded ${f.name}: ${n} sounds restored` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'could not load', error: true });
    }
    setBusy(false);
  };

  return (
    <div role="dialog" aria-label="Settings" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'grid', placeItems: 'center', zIndex: 10 }} onClick={onClose}>
      <div style={{ width: 560, maxHeight: '88vh', overflow: 'auto', background: 'var(--bg)' }} onClick={(e) => e.stopPropagation()}>
        <Panel title="Settings and session" accent aside={<Button small onClick={onClose}>Close</Button>}>
          <span className="label">Look</span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button active={theme === 'dark'} onClick={() => setTheme('dark')}>Dark</Button>
            <Button active={theme === 'light'} onClick={() => setTheme('light')}>Light</Button>
            <span className="label" style={{ marginLeft: 10 }}>Highlight</span>
            {ACCENTS.map((c) => (
              <button key={c} aria-label={`highlight ${c}`} onClick={() => setAccent(c)} style={{ width: 22, height: 22, background: c, border: accent === c ? '2px solid var(--fg)' : '1px solid var(--line-strong)', cursor: 'pointer', padding: 0 }} />
            ))}
            <input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} aria-label="custom highlight colour" style={{ width: 30, height: 24, background: 'none', border: '1px solid var(--line-strong)', padding: 0 }} />
          </div>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The light theme is new: a few drawings (waveforms, graphs) keep their dark backgrounds for now.</span>

          <span className="label" style={{ marginTop: 6 }}>Performance</span>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={lowCpu} onChange={(e) => setLowCpu(e.target.checked)} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Low-CPU mode: slower preview re-render, fewer renders for modulated settings in previews, calmer meters. Committed renders stay full quality.</span>
          </label>

          <span className="label" style={{ marginTop: 6 }}>Listening vocabulary</span>
          <div>
            <Button onClick={() => { TYPOMORPHOLOGY.forEach(addVocabulary); setMsg({ text: 'typomorphology terms added to your vocabulary' }); }}>Add typomorphology terms</Button>
          </div>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{TYPOMORPHOLOGY.join(' · ')}. They become ordinary tags you can rename or delete, and appear in the library's typomorphology filter.</span>

          <BackupSection />
          <span className="label" style={{ marginTop: 6 }}>Session</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button primary disabled={busy} onClick={save}>Save session file</Button>
            <label className={`btn ${busy ? 'disabled' : ''}`} style={{ cursor: 'pointer' }}>
              Load session file…
              <input type="file" accept=".zip" hidden disabled={busy} onChange={(e) => { void load(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <Button onClick={() => { onClose(); onTour(); }}>Guided tour</Button>
          </div>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Your work saves itself in this browser as you go. A session file is a backup you can keep or move to another computer: it holds the library with its audio, tags, notes, diary, chain and all instrument settings.</span>
          {msg && <span className="label" style={{ textTransform: 'none', letterSpacing: 0, color: msg.error ? '#ff5c5c' : 'var(--accent)' }}>{msg.text}</span>}
        </Panel>
      </div>
    </div>
  );
}
