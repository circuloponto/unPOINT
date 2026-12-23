/**
 * Vocal gestures: the recording workflow (several takes, preview, trim, save as sound objects) and the inspector that
 * edits the metadata of a gesture. Both work on ordinary library sounds.
 */
import { useEffect, useRef, useState } from 'react';
import { Recorder } from '../audio/recorder';
import { decodeBlob } from '../audio/buffers';
import { ingestBlob } from '../lib/ingest';
import { timecode } from '../lib/format';
import { trimSound } from '../lib/trim';
import type { VocalGestureMetadata } from '../lib/types';
import { CATEGORIES, DELIVERY, PUNCT, SOURCES, STARTERS, VOICING, nextTake, setVocal } from '../lib/vocal';
import { useApp } from '../state/store';
import { Button, Panel, Select } from './ui';

const row: React.CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' };
const lab: React.CSSProperties = { width: 96, flexShrink: 0 };

function Field({ label, value, onChange, placeholder, wide, list }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; wide?: boolean; list?: string }) {
  return (
    <label style={row}>
      <span className="label" style={lab}>{label}</span>
      <input className="field" list={list} style={{ flex: wide ? 1 : undefined, minWidth: 0 }} value={value} placeholder={placeholder} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const opts = (xs: string[], blank?: string) => [...(blank !== undefined ? [{ value: '', label: blank }] : []), ...xs.map((x) => ({ value: x, label: x }))];

function Cats() {
  return <datalist id="vocal-cats">{CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist>;
}

interface Take { key: number; blob: Blob; dur: number; url: string; start: number; end: number; delivery: string; saved?: string }

export function VocalRecordPanel() {
  const [ipa, setIpa] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [place, setPlace] = useState('');
  const [manner, setManner] = useState('');
  const [voicing, setVoicing] = useState('');
  const [language, setLanguage] = useState('');
  const [speaker, setSpeaker] = useState('');
  const [delivery, setDelivery] = useState('neutral');
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [takes, setTakes] = useState<Take[]>([]);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const rec = useRef<Recorder | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const stopTimer = useRef<number | null>(null);
  const counter = useRef(0);
  const takesRef = useRef<Take[]>([]);
  takesRef.current = takes;

  useEffect(() => {
    if (!recording) return;
    let raf = 0;
    const tick = () => { setElapsed(rec.current?.seconds() ?? 0); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [recording]);

  useEffect(() => () => {
    void rec.current?.stop();
    audio.current?.pause();
    for (const t of takesRef.current) URL.revokeObjectURL(t.url);
  }, []);

  const pick = (i: string) => {
    const s = STARTERS[Number(i)];
    if (!s) return;
    setIpa(s.ipa); setName(s.name); setCategory(s.category); setPlace(s.place ?? ''); setManner(s.manner ?? ''); setVoicing(s.voicing ?? '');
  };

  const toggle = async () => {
    if (!recording) {
      try {
        const r = new Recorder();
        await r.start();
        rec.current = r;
        setRecording(true);
        setMsg(null);
      } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'could not start recording', error: true }); }
      return;
    }
    const r = rec.current;
    rec.current = null;
    setRecording(false);
    const take = r ? await r.stop() : null;
    if (!take) { setMsg({ text: 'nothing was captured', error: true }); return; }
    try {
      const b = await decodeBlob(take.blob);
      setTakes((t) => [...t, { key: ++counter.current, blob: take.blob, dur: b.duration, url: URL.createObjectURL(take.blob), start: 0, end: b.duration, delivery }]);
    } catch { setMsg({ text: 'that take could not be decoded', error: true }); }
  };

  const play = (t: Take) => {
    audio.current?.pause();
    if (stopTimer.current != null) clearTimeout(stopTimer.current);
    const a = new Audio(t.url);
    audio.current = a;
    a.currentTime = t.start;
    void a.play();
    stopTimer.current = window.setTimeout(() => a.pause(), Math.max(0, (t.end - t.start) * 1000));
  };

  const patch = (key: number, p: Partial<Take>) => setTakes((ts) => ts.map((t) => (t.key === key ? { ...t, ...p } : t)));

  const save = async (t: Take) => {
    const label = (name || ipa || 'gesture').trim();
    const n = nextTake(ipa.trim(), label, t.delivery);
    const slug = `${label.replace(/\s+/g, '_')}_${t.delivery}_t${n}`;
    const meta: Partial<VocalGestureMetadata> = {
      ipaSymbol: ipa.trim() || undefined, displayName: label, category, articulationPlace: place || undefined, articulationManner: manner || undefined,
      voicing: (voicing || undefined) as VocalGestureMetadata['voicing'], language: language || undefined, speakerLabel: speaker || undefined,
      delivery: t.delivery as VocalGestureMetadata['delivery'], takeNumber: n, sourceType: 'self-recorded',
    };
    // the untouched take is always kept; a trim is saved next to it as a copy that points back to it
    const s = await ingestBlob(t.blob, slug, 'REC');
    setVocal(s.id, meta);
    let finalId = s.id;
    if (t.start > 0.002 || t.end < t.dur - 0.002) {
      finalId = await trimSound(s.id, t.start, t.end, 'copy');
      setVocal(finalId, meta);
    }
    const app = useApp.getState();
    app.setLibraryTab('RAW');
    app.select(finalId);
    patch(t.key, { saved: slug });
    setMsg({ text: `saved ${slug}${finalId !== s.id ? ' (and its trimmed copy)' : ''}` });
  };

  const drop = (t: Take) => { URL.revokeObjectURL(t.url); setTakes((ts) => ts.filter((x) => x.key !== t.key)); };

  return (
    <Panel title="Vocal gestures · record">
      <Cats />
      <div style={row}>
        <span className="label" style={lab}>starting point</span>
        <select className="select" defaultValue="" onChange={(e) => { pick(e.target.value); e.target.value = ''; }}>
          <option value="">choose from the starter list (optional)…</option>
          {STARTERS.map((s, i) => <option key={i} value={i}>{s.ipa ? `${s.ipa}  ` : ''}{s.name}</option>)}
        </select>
      </div>
      <Field label="IPA symbol" value={ipa} onChange={setIpa} placeholder="ǀ  ʔ  ɬ …" />
      <Field label="name" value={name} onChange={setName} placeholder="dental click" wide />
      <Field label="category" value={category} onChange={setCategory} list="vocal-cats" wide />
      <div style={row}>
        <span className="label" style={lab}>delivery</span>
        <Select value={delivery} options={opts(DELIVERY)} onChange={setDelivery} />
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>(applies to the next take)</span>
      </div>
      <details>
        <summary className="label" style={{ cursor: 'pointer' }}>more detail (all optional)</summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
          <Field label="place" value={place} onChange={setPlace} placeholder="dental, uvular…" />
          <Field label="manner" value={manner} onChange={setManner} placeholder="click, fricative…" />
          <div style={row}><span className="label" style={lab}>voicing</span><Select value={voicing} options={opts(VOICING, 'not stated')} onChange={setVoicing} /></div>
          <Field label="language" value={language} onChange={setLanguage} />
          <Field label="speaker" value={speaker} onChange={setSpeaker} />
        </div>
      </details>
      <div style={row}>
        <Button primary={!recording} active={recording} onClick={() => void toggle()}>{recording ? '■ stop' : '● record a take'}</Button>
        <span className="time">{timecode(elapsed)}</span>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>dry: no echo cancel, noise suppression or auto gain; nothing is processed</span>
      </div>
      {takes.map((t, i) => (
        <div key={t.key} style={{ border: '1px solid var(--line-strong)', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={row}>
            <span>take {i + 1}</span>
            <span className="label">{t.delivery} · {t.dur.toFixed(2)} s</span>
            <Button small onClick={() => play(t)}>▶ play {t.start > 0 || t.end < t.dur ? 'trimmed' : ''}</Button>
            <Button small disabled={!!t.saved} onClick={() => void save(t)}>{t.saved ? 'saved' : 'save as sound object'}</Button>
            <Button small onClick={() => drop(t)}>discard</Button>
          </div>
          <div style={row}>
            <span className="label" style={lab}>start {t.start.toFixed(2)} s</span>
            <input type="range" min={0} max={t.dur} step={0.005} value={t.start} onChange={(e) => patch(t.key, { start: Math.min(Number(e.target.value), t.end - 0.01) })} style={{ flex: 1 }} />
          </div>
          <div style={row}>
            <span className="label" style={lab}>end {t.end.toFixed(2)} s</span>
            <input type="range" min={0} max={t.dur} step={0.005} value={t.end} onChange={(e) => patch(t.key, { end: Math.max(Number(e.target.value), t.start + 0.01) })} style={{ flex: 1 }} />
          </div>
        </div>
      ))}
      {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
        Each saved take is a sound in the library (RAW tab) and is never overwritten. If a take is trimmed, the whole take is saved too, and the trimmed piece is saved beside it as a copy that points back to it.
      </span>
    </Panel>
  );
}

/** edits the vocal-gesture record of the selected sound; a plain sound can be turned into a gesture here */
export function VocalInspector() {
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  if (!sound) return null;
  const v = sound.vocal;
  if (!v) {
    return (
      <Panel title="Vocal gesture">
        <Button small onClick={() => setVocal(sound.id, { displayName: sound.name })} title="gives the selected sound a vocal-gesture record, so it can be found and used by category, IPA and role">mark "{sound.name}" as a vocal gesture</Button>
      </Panel>
    );
  }
  const set = (p: Partial<VocalGestureMetadata>) => setVocal(sound.id, p);
  const roles = sound.punct ?? [];
  const toggleRole = (r: string) => setVocal(sound.id, {}, roles.includes(r) ? roles.filter((x) => x !== r) : [...roles, r]);
  const unclear = !v.sourceType || v.sourceType === 'unknown' || v.sourceType === 'reference' || v.sourceType === 'other';
  return (
    <Panel title="Vocal gesture" accent>
      <Cats />
      <Field label="IPA symbol" value={v.ipaSymbol ?? ''} onChange={(x) => set({ ipaSymbol: x || undefined })} />
      <Field label="name" value={v.displayName} onChange={(x) => set({ displayName: x })} wide />
      <Field label="category" value={v.category} onChange={(x) => set({ category: x })} list="vocal-cats" wide />
      <Field label="place" value={v.articulationPlace ?? ''} onChange={(x) => set({ articulationPlace: x || undefined })} />
      <Field label="manner" value={v.articulationManner ?? ''} onChange={(x) => set({ articulationManner: x || undefined })} />
      <div style={row}><span className="label" style={lab}>voicing</span><Select value={v.voicing ?? ''} options={opts(VOICING, 'not stated')} onChange={(x) => set({ voicing: (x || undefined) as VocalGestureMetadata['voicing'] })} /></div>
      <Field label="airflow" value={v.airflow ?? ''} onChange={(x) => set({ airflow: x || undefined })} />
      <Field label="language" value={v.language ?? ''} onChange={(x) => set({ language: x || undefined })} />
      <Field label="variety" value={v.dialectOrVariety ?? ''} onChange={(x) => set({ dialectOrVariety: x || undefined })} />
      <Field label="speaker" value={v.speakerLabel ?? ''} onChange={(x) => set({ speakerLabel: x || undefined })} />
      <div style={row}><span className="label" style={lab}>delivery</span><Select value={v.delivery ?? ''} options={opts(DELIVERY, 'not stated')} onChange={(x) => set({ delivery: (x || undefined) as VocalGestureMetadata['delivery'] })} /></div>
      <span className="label">punctuation role (your own musical meaning; several allowed)</span>
      <div style={row}>
        {PUNCT.map(([r, d]) => <Button key={r} small active={roles.includes(r)} title={d} onClick={() => toggleRole(r)}>{r}</Button>)}
      </div>
      <span className="label">source and rights</span>
      <div style={row}><span className="label" style={lab}>source</span><Select value={v.sourceType ?? 'unknown'} options={opts(SOURCES)} onChange={(x) => set({ sourceType: x as VocalGestureMetadata['sourceType'] })} /></div>
      <Field label="URL" value={v.sourceUrl ?? ''} onChange={(x) => set({ sourceUrl: x || undefined })} wide />
      <Field label="licence" value={v.licence ?? ''} onChange={(x) => set({ licence: x || undefined })} wide />
      <Field label="attribution" value={v.attribution ?? ''} onChange={(x) => set({ attribution: x || undefined })} wide />
      {unclear && <span className="label" style={{ color: 'var(--danger)', textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Rights are not established for this sound, so Clatter's DAW export leaves it out. Set the source to self-recorded, public-domain or licensed-recording once that is true.</span>}
    </Panel>
  );
}
