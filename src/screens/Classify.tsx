import { useEffect, useRef, useState } from 'react';
import { engine } from '../audio/engine';
import { LoadAudioButton } from '../components/LoadAudioButton';
import { Button, Chip, Panel, Slider } from '../components/ui';
import { WaveEditor, type Region, type Tool } from '../components/WaveEditor';
import { secs } from '../lib/format';
import { confirmDeleteSound } from '../lib/ingest';
import { gainSound, peakDb, restoreOriginal, trimSound } from '../lib/trim';
import type { PhaseRole, Sound } from '../lib/types';
import { useApp } from '../state/store';
import { ScreenFrame } from './ScreenFrame';

const ROLES: PhaseRole[] = ['attack', 'continuation', 'ending'];
const f2 = (n: number) => n.toFixed(2);

// ---------------------------------------------------------------- trim

function TrimPanel({
  sound,
  trim,
  setTrim,
  loop,
}: {
  sound: Sound;
  trim: Region | null;
  setTrim: (r: Region | null) => void;
  loop: Region | null;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [auditionEnd, setAuditionEnd] = useState<number | null>(null);

  // audition stops itself at the out point
  useEffect(() => {
    if (auditionEnd === null) return;
    let raf = 0;
    const tick = () => {
      if (!engine.isPlaying() || engine.position() >= auditionEnd) {
        engine.pause();
        setAuditionEnd(null);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [auditionEnd]);

  const playhead = () => engine.position();
  const dur = sound.duration;
  const clamp = (n: number) => Math.min(dur, Math.max(0, n));

  const setIn = (t: number) => {
    t = clamp(t);
    const end = trim?.end ?? dur;
    if (t < end - 0.005) setTrim({ start: t, end });
  };
  const setOut = (t: number) => {
    t = clamp(t);
    const start = trim?.start ?? 0;
    if (t > start + 0.005) setTrim({ start, end: t });
  };

  const audition = async () => {
    if (!trim) return;
    engine.pause();
    engine.setLoop(false);
    engine.seek(trim.start);
    await engine.play();
    setAuditionEnd(trim.end);
  };

  const apply = async (mode: 'replace' | 'copy') => {
    if (!trim) return;
    if (
      mode === 'replace' &&
      sound.kind !== 'RAW' &&
      !confirm(
        `Trim ${sound.name} to ${f2(trim.start)} → ${f2(trim.end)} s?\n\nThe audio outside this region is discarded from this sound, but the untouched original is kept and "Restore original" brings it back.`,
      )
    )
      return;
    setBusy(true);
    setError('');
    try {
      const id = await trimSound(sound.id, trim.start, trim.end, mode);
      setTrim(null);
      if (id !== sound.id) useApp.getState().select(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'trim failed');
    }
    setBusy(false);
  };

  const num = (v: number, on: (n: number) => void, label: string) => (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span className="label">{label}</span>
      <input
        className="field"
        type="number"
        step={0.01}
        min={0}
        max={dur}
        style={{ width: 110 }}
        value={Number(v.toFixed(3))}
        onChange={(e) => e.target.value !== '' && on(Number(e.target.value))}
      />
      <span className="label">s</span>
    </label>
  );

  return (
    <Panel
      title="Trim"
      accent={!!trim}
      aside={
        <span className="label">
          {trim ? `keeps ${f2(trim.end - trim.start)} s of ${secs(dur)}` : 'drag on the waveform with the trim tool'}
        </span>
      }
    >
      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center' }}>
        {num(trim?.start ?? 0, setIn, 'In')}
        {num(trim?.end ?? dur, setOut, 'Out')}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button small onClick={() => setIn(playhead())}>Set in ▸ playhead</Button>
        <Button small onClick={() => setOut(playhead())}>Set out ▸ playhead</Button>
        <Button small disabled={!loop} onClick={() => loop && setTrim({ ...loop })}>Use loop region</Button>
        <Button small disabled={!trim} onClick={() => setTrim(null)}>Reset</Button>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button disabled={!trim} onClick={audition}>▶ Audition trim</Button>
        <Button primary disabled={!trim || busy} onClick={() => apply('replace')} title={sound.kind === 'RAW' ? 'raw sounds are never changed: this saves a trimmed copy instead' : 'trims this sound; the original is kept and can be restored'}>{sound.kind === 'RAW' ? 'Apply trim → new copy' : 'Apply trim'}</Button>
        {sound.edited && (
          <Button disabled={busy} onClick={async () => { setBusy(true); try { await restoreOriginal(sound.id); } catch (e) { setError(e instanceof Error ? e.message : 'restore failed'); } setBusy(false); }} title="put back the sound exactly as it was before it was trimmed">↺ Restore original</Button>
        )}
        <Button disabled={!trim || busy} onClick={() => apply('copy')}>Save as new</Button>
      </div>
      {error && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</div>}
    </Panel>
  );
}

// ---------------------------------------------------------------- gain

const dbTxt = (d: number) => (Number.isFinite(d) ? `${d >= 0 ? '+' : ''}${d.toFixed(1)} dB` : 'silent');

function GainPanel({ sound }: { sound: Sound }) {
  const rev = useApp((s) => s.audioRev);
  const [gain, setGain] = useState(0);
  const [peak, setPeak] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let dead = false;
    setPeak(null);
    void peakDb(sound.id).then((p) => { if (!dead) setPeak(p); });
    return () => { dead = true; };
  }, [sound.id, rev]);
  useEffect(() => { setGain(0); setError(''); }, [sound.id]);

  const after = peak === null ? null : peak + gain;
  const clips = after !== null && after > 0;

  const apply = async (mode: 'replace' | 'copy') => {
    if (!gain) return;
    setBusy(true);
    setError('');
    try {
      const id = await gainSound(sound.id, gain, mode);
      setGain(0);
      if (id !== sound.id) useApp.getState().select(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'gain failed');
    }
    setBusy(false);
  };

  return (
    <Panel
      title="Gain"
      accent={gain !== 0}
      aside={<span className="label">{peak === null ? 'measuring…' : `peak ${dbTxt(peak)}FS${gain ? ` → ${dbTxt(after!)}FS` : ''}`}</span>}
    >
      <Slider label="Gain" min={-36} max={36} step={0.1} value={gain} format={dbTxt} onChange={setGain} />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {[-6, -3, -1, 1, 3, 6].map((d) => (
          <Button small key={d} onClick={() => setGain(Math.max(-36, Math.min(36, +(gain + d).toFixed(1))))}>{d > 0 ? `+${d}` : d} dB</Button>
        ))}
        <Button small disabled={peak === null || !Number.isFinite(peak)} onClick={() => peak !== null && setGain(+Math.max(-36, Math.min(36, -1 - peak)).toFixed(1))} title="sets the gain so the loudest point lands at −1 dBFS">Normalize to −1 dB</Button>
        <Button small disabled={!gain} onClick={() => setGain(0)}>Reset</Button>
      </div>
      {clips && <div style={{ color: 'var(--danger)', fontSize: 13 }}>The loudest point would go over 0 dBFS and may distort when played or exported.</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button primary disabled={!gain || busy} onClick={() => apply('replace')} title={sound.kind === 'RAW' ? 'raw sounds are never changed: this saves a copy at the new level instead' : 'changes this sound\'s level; the original is kept and can be restored'}>{sound.kind === 'RAW' ? 'Apply gain → new copy' : 'Apply gain'}</Button>
        <Button disabled={!gain || busy} onClick={() => apply('copy')}>Save as new</Button>
      </div>
      {error && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</div>}
    </Panel>
  );
}

// ---------------------------------------------------------------- vocabulary

function ManageTerms({ onClose }: { onClose: () => void }) {
  const { vocabulary, sounds, renameTerm, deleteTerm } = useApp();
  const uses = (t: string) => sounds.filter((s) => s.tags.includes(t)).length;
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'grid', placeItems: 'center', zIndex: 10 }}
      onClick={onClose}
    >
      <div style={{ width: 520, maxHeight: '80vh', overflow: 'auto', background: 'var(--bg)' }} onClick={(e) => e.stopPropagation()}>
        <Panel title="Manage terms" accent aside={<Button small onClick={onClose}>Close</Button>}>
          <span className="label">rename a term to change it everywhere · renaming onto an existing term merges them</span>
          {vocabulary.map((t) => (
            <div key={t} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="field"
                defaultValue={t}
                spellCheck={false}
                onBlur={(e) => {
                  const v = e.target.value.trim().toLowerCase();
                  if (v && v !== t) renameTerm(t, v);
                  else e.target.value = t;
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
              <span className="label" style={{ whiteSpace: 'nowrap' }}>{uses(t)} used</span>
              <Button
                small
                onClick={() => {
                  if (uses(t) === 0 || confirm(`Remove "${t}" from ${uses(t)} sound(s)?`)) deleteTerm(t);
                }}
              >
                Delete
              </Button>
            </div>
          ))}
        </Panel>
      </div>
    </div>
  );
}

function VocabularyPanel({ sound }: { sound: Sound }) {
  const { vocabulary, addVocabulary, updateSound } = useApp();
  const [term, setTerm] = useState('');
  const [managing, setManaging] = useState(false);

  const toggle = (t: string) =>
    updateSound(sound.id, { tags: sound.tags.includes(t) ? sound.tags.filter((x) => x !== t) : [...sound.tags, t] });

  const addNew = () => {
    const t = term.trim().toLowerCase();
    if (!t) return;
    addVocabulary(t);
    if (!sound.tags.includes(t)) updateSound(sound.id, { tags: [...sound.tags, t] });
    setTerm('');
  };

  return (
    <Panel
      title="Your vocabulary"
      aside={
        <span style={{ display: 'flex', gap: 16, alignItems: 'baseline' }}>
          <span className="label">{sound.tags.length} applied · {vocabulary.length} terms</span>
          <Button small onClick={() => setManaging(true)}>Manage terms</Button>
        </span>
      }
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {vocabulary.map((t) => (
          <Chip key={t} on={sound.tags.includes(t)} onClick={() => toggle(t)}>
            {t}
          </Chip>
        ))}
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span className="label">New term</span>
        <input
          className="field"
          style={{ maxWidth: 320 }}
          placeholder="type, then enter"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addNew()}
        />
      </label>
      {managing && <ManageTerms onClose={() => setManaging(false)} />}
    </Panel>
  );
}

// ---------------------------------------------------------------- notes

function NotesPanel({ sound }: { sound: Sound }) {
  const updateSound = useApp((s) => s.updateSound);
  const [text, setText] = useState(sound.notes);
  const timer = useRef<number | undefined>(undefined);
  const idRef = useRef(sound.id);

  // switching sounds: flush nothing (saved on every pause below), load the new text
  useEffect(() => {
    idRef.current = sound.id;
    setText(sound.notes);
  }, [sound.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (v: string) => {
    setText(v);
    const id = idRef.current;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => updateSound(id, { notes: v }), 400);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <Panel title="Notes · this sound">
      <textarea
        className="field"
        style={{ minHeight: 160 }}
        value={text}
        placeholder="what you hear, what it could become"
        onChange={(e) => change(e.target.value)}
        onBlur={() => {
          window.clearTimeout(timer.current);
          updateSound(idRef.current, { notes: text });
        }}
      />
    </Panel>
  );
}

// ---------------------------------------------------------------- screen

export function Classify() {
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const sounds = useApp((s) => s.sounds);
  const libraryTab = useApp((s) => s.libraryTab);
  const select = useApp((s) => s.select);
  const updateSound = useApp((s) => s.updateSound);
  const latest = useApp((s) => s.diary[0]);
  const peaks = useApp((s) => (s.selectedId ? s.peaks[s.selectedId] : undefined));
  const parents = sound ? sounds.filter((x) => sound.parents.includes(x.id)).map((x) => x.name) : [];

  const [tool, setTool] = useState<Tool>('loop');
  const [trim, setTrim] = useState<Region | null>(null);

  // trim regions belong to one sound and one version of its audio
  const audioRev = useApp((s) => s.audioRev);
  useEffect(() => setTrim(null), [sound?.id, audioRev]);

  // a selection saved as its own sound: this file and the selection stay as they are
  const [kept, setKept] = useState('');
  const [keeping, setKeeping] = useState(false);
  useEffect(() => setKept(''), [sound?.id]);
  const keepSelection = async () => {
    const r = trim ?? (sound?.loop ? { start: sound.loop.start, end: sound.loop.end } : null);
    if (!sound || !r || keeping) return;
    setKeeping(true);
    try {
      const id = await trimSound(sound.id, r.start, r.end, 'copy', 'sel');
      const made = useApp.getState().sounds.find((x) => x.id === id);
      setKept(`saved ${made?.name ?? 'selection'} (${f2(r.end - r.start)} s)`);
    } catch (e) {
      setKept(e instanceof Error ? e.message : 'could not save the selection');
    }
    setKeeping(false);
  };

  // keep the engine's loop region in step with the sound
  const loop = sound?.loop ?? null;
  useEffect(() => {
    engine.setRegion(loop ? { start: loop.start, end: loop.end } : null);
  }, [loop?.start, loop?.end]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = sounds.filter((s) => s.kind === libraryTab);
  const idx = sound ? list.findIndex((s) => s.id === sound.id) : -1;
  const untagged = list.filter((s) => s.tags.length === 0 && s.id !== sound?.id);
  const nextUntagged = untagged.find((s) => list.indexOf(s) > idx) ?? untagged[0];

  const nav = (
    <div style={{ display: 'flex', gap: 8 }}>
      <Button disabled={!sound} onClick={() => sound && confirmDeleteSound(sound.id)}>Delete</Button>
      <Button disabled={idx <= 0} onClick={() => select(list[idx - 1].id)}>◀ Prev</Button>
      <Button primary disabled={!nextUntagged} onClick={() => nextUntagged && select(nextUntagged.id)}>
        Next untagged ({untagged.length}) ▶
      </Button>
    </div>
  );

  if (!sound) {
    return (
      <ScreenFrame
        title="Listen & Classify"
        subtitle="select a sound in the library"
        main={
          <div className="placeholder">
            {sounds.length === 0 ? 'the library is empty · load or record a sound first' : 'pick a sound from the library'}
            <div style={{ maxWidth: 220, margin: '16px auto 0' }}>
              <LoadAudioButton />
            </div>
          </div>
        }
      />
    );
  }

  return (
    <ScreenFrame
      title={sound.name}
      subtitle={`${sound.origin} · ${secs(sound.duration)} · ${(sound.sampleRate / 1000).toFixed(0)} kHz`}
      main={
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="label">Drag tool</span>
              <Button small active={tool === 'loop'} onClick={() => setTool('loop')}>Loop</Button>
              <Button small active={tool === 'trim'} onClick={() => setTool('trim')}>Trim</Button>
              <Button small disabled={(!trim && !sound.loop) || keeping} onClick={keepSelection} title="saves the selected part (the trim selection, or the loop if there is none) as a new sound in the library; this file is not changed, so you can select another part and save again">Selection → library</Button>
              {kept && <span className="label">{kept}</span>}
              <Button small disabled={!loop} onClick={() => updateSound(sound.id, { loop: undefined })}>Clear loop</Button>
            </div>
            {nav}
          </div>
          <WaveEditor
            duration={sound.duration}
            peaks={peaks}
            loop={loop}
            trim={trim}
            tool={tool}
            onLoop={(r) => {
              // drawing a loop region means you want to hear it loop
              if (r && !sound.loop) engine.setLoop(true);
              updateSound(sound.id, { loop: r ?? undefined });
            }}
            onTrim={setTrim}
          />
          <span className="label">
            drag to set {tool} · drag an edge to adjust · click to move playhead · shift-drag to scrub · listen until it stops being its source
          </span>
          <TrimPanel sound={sound} trim={trim} setTrim={setTrim} loop={loop} />
          <GainPanel sound={sound} />
          <VocabularyPanel sound={sound} />
          <Panel
            title="Phase role · open question"
            proposed
            aside={
              <span style={{ display: 'flex', gap: 8 }}>
                {ROLES.map((r) => (
                  <Button
                    key={r}
                    active={sound.phaseRole === r}
                    onClick={() => updateSound(sound.id, { phaseRole: sound.phaseRole === r ? undefined : r })}
                  >
                    {r}
                  </Button>
                ))}
              </span>
            }
          >
            <span className="label">which part of an object this sound can play · feeds compose</span>
          </Panel>
        </>
      }
      right={
        <>
          <NotesPanel sound={sound} />
          <Panel title="Diary · latest">
            {latest ? (
              <>
                <span className="label">{new Date(latest.at).toLocaleDateString()}</span>
                <span>{latest.text}</span>
              </>
            ) : (
              <span className="label">no entries yet · open the diary from the top bar</span>
            )}
          </Panel>
          <Panel title="Family tree · proposed" proposed>
            <span className="label">
              {parents.length
                ? `made from ${parents.join(', ')}`
                : 'raw recording · no transformations yet. sounds made from it appear here.'}
            </span>
          </Panel>
        </>
      }
    />
  );
}
