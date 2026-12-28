/**
 * Phonetic harvest, step one: take a short vocal articulation out of a longer recording you are allowed to use.
 * The selected library sound is the source and is never changed. Mark a range, keep a little context around it,
 * listen, label it (IPA, category, tags, where it came from) and it becomes an ordinary library sound that
 * remembers its source and time range. From there it goes to a Clatter bank like any other sound.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { LocalHelper, doubtful } from '../../lib/align';
import { addRendered } from '../../lib/ingest';
import type { Sound, VocalGestureMetadata } from '../../lib/types';
import { CATEGORIES, DELIVERY, SOURCES, VOICING, nextTake, setVocal } from '../../lib/vocal';
import { HOP, findGestures, mono, rmsEnv } from '../../lib/voice';
import { useApp } from '../../state/store';

interface Range { a: number; b: number }
type Word = { w: string; a: number; b: number; reviewed?: boolean };
type Phone = { p: string; a: number; b: number; reviewed?: boolean };
const ls = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };

/**
 * A first guess at when each word is said: the stretch where there is speech is shared out by how long each word is written,
 * and each boundary slides to the quietest moment nearby. When the recording has exactly as many separate sounds as words,
 * they are taken one to one. Only an estimate: it is meant to be corrected by ear.
 */
function estimateWords(text: string, buf: AudioBuffer): Word[] {
  const ws = text.split(/\s+/).filter(Boolean);
  if (!ws.length) return [];
  const x = mono(Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)));
  const env = rmsEnv(x, buf.sampleRate);
  const gs = findGestures(env, 0.45, 40, 120);
  if (!gs.length) return [];
  if (gs.length === ws.length) return ws.map((w, i) => ({ w, a: gs[i].t0, b: gs[i].t1 }));
  const a0 = gs[0].t0, b0 = gs[gs.length - 1].t1;
  const weight = ws.map((w) => Math.max(1, [...w.replace(/[^\p{L}\p{N}]/gu, '')].length));
  const total = weight.reduce((p, q) => p + q, 0);
  const cuts = [a0];
  let acc = 0;
  for (let i = 0; i < ws.length - 1; i++) {
    acc += weight[i];
    const t = a0 + ((b0 - a0) * acc) / total;
    const k0 = Math.max(0, Math.round((t - 0.12) / HOP)), k1 = Math.min(env.length - 1, Math.round((t + 0.12) / HOP));
    let best = Math.round(t / HOP);
    for (let k = k0; k <= k1; k++) if (env[k] < env[best]) best = k;
    cuts.push(Math.max(cuts[cuts.length - 1] + 0.02, best * HOP));
  }
  cuts.push(b0);
  return ws.map((w, i) => ({ w, a: cuts[i], b: Math.max(cuts[i] + 0.02, cuts[i + 1]) }));
}
const opts = (xs: readonly string[]) => xs.map((x) => ({ value: x, label: x }));
const input: React.CSSProperties = { background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px', font: 'inherit', fontSize: 12, minWidth: 0 };
const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' };

export function Harvest({ addToBank }: { addToBank: (bank: 'P' | 'Q', sounds: Sound[]) => void }) {
  const sounds = useApp((s) => s.sounds);
  const selectedId = useApp((s) => s.selectedId);
  const src = sounds.find((x) => x.id === selectedId);
  const [buf, setBuf] = useState<AudioBuffer | null>(null);
  const [view, setView] = useState<Range>({ a: 0, b: 1 });
  const [range, setRange] = useState<Range | null>(null);
  const [padB, setPadB] = useState(15);
  const [padA, setPadA] = useState(40);
  const [gestures, setGestures] = useState<{ t0: number; t1: number }[]>([]);
  const [gi, setGi] = useState(-1);
  const [msg, setMsg] = useState<string | null>(null);
  const [made, setMade] = useState<Sound[]>([]);
  // what the clip is
  const [label, setLabel] = useState('');
  const [ipa, setIpa] = useState('');
  const [category, setCategory] = useState('Plosives');
  const [voicing, setVoicing] = useState<NonNullable<VocalGestureMetadata['voicing']>>('voiceless');
  const [delivery, setDelivery] = useState<NonNullable<VocalGestureMetadata['delivery']>>('neutral');
  const [orth, setOrth] = useState('');
  const [context, setContext] = useState('');
  const [language, setLanguage] = useState('');
  const [speaker, setSpeaker] = useState('');
  const [tags, setTags] = useState('');
  const [rights, setRights] = useState<NonNullable<VocalGestureMetadata['sourceType']>>('unknown');
  const [licence, setLicence] = useState('');
  const [url, setUrl] = useState('');
  // transcript and word timing
  const [text, setText] = useState('');
  const [words, setWords] = useState<Word[]>([]);
  const [wsel, setWsel] = useState(-1);
  const [phones, setPhones] = useState<Phone[]>([]);
  const [psel, setPsel] = useState(-1);
  const [helperUrl, setHelperUrl] = useState(() => ls('unpoint.align.url', 'http://localhost:8765'));
  const [dict, setDict] = useState(() => ls('unpoint.align.dict', 'english_mfa'));
  const [acoustic, setAcoustic] = useState(() => ls('unpoint.align.acoustic', 'english_mfa'));
  const [helperNote, setHelperNote] = useState<string | null>(null);
  const [aligning, setAligning] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ kind: 'new' | 'a' | 'b'; anchor: number } | null>(null);
  const playing = useRef<AudioBufferSourceNode | null>(null);

  const dur = buf?.duration ?? 0;
  const W = 900, H = 120;

  // the source: load it, show all of it, take over what is known about where it comes from
  useEffect(() => {
    let off = false;
    stopHear();
    setBuf(null); setRange(null); setGestures([]); setGi(-1); setView({ a: 0, b: 1 });
    if (!src) return;
    void getBuffer(src.id).then((b) => { if (!off && b) { setBuf(b); setView({ a: 0, b: b.duration }); } }).catch(() => undefined);
    setText(src.transcript?.text ?? ''); setWords(src.transcript?.words ?? []); setWsel(-1); setPhones(src.transcript?.phones ?? []); setPsel(-1);
    setRights(src.vocal?.sourceType ?? (src.origin === 'REC' ? 'self-recorded' : 'unknown'));
    setLicence(src.vocal?.licence ?? ''); setUrl(src.vocal?.sourceUrl ?? '');
    setLanguage(src.vocal?.language ?? ''); setSpeaker(src.vocal?.speakerLabel ?? '');
    return () => { off = true; stopHear(); };
  }, [src?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const peaks = useMemo(() => {
    if (!buf) return null;
    const x = mono(Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)));
    const sr = buf.sampleRate;
    const out = new Float32Array(W * 2);
    for (let i = 0; i < W; i++) {
      const s0 = Math.floor((view.a + ((view.b - view.a) * i) / W) * sr);
      const s1 = Math.max(s0 + 1, Math.floor((view.a + ((view.b - view.a) * (i + 1)) / W) * sr));
      let lo = 0, hi = 0;
      const step = Math.max(1, Math.floor((s1 - s0) / 64));
      for (let k = s0; k < s1 && k < x.length; k += step) { const v = x[k]; if (v < lo) lo = v; if (v > hi) hi = v; }
      out[i * 2] = lo; out[i * 2 + 1] = hi;
    }
    return out;
  }, [buf, view.a, view.b]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !peaks) return;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const px = (t: number) => ((t - view.a) / (view.b - view.a)) * W;
    if (range) {
      g.fillStyle = 'rgba(255,170,60,0.12)';
      g.fillRect(px(range.a - padB / 1000), 0, px(range.b + padA / 1000) - px(range.a - padB / 1000), H);
      g.fillStyle = 'rgba(0,255,156,0.18)';
      g.fillRect(px(range.a), 0, px(range.b) - px(range.a), H);
    }
    g.fillStyle = '#b8b8b8';
    for (let i = 0; i < W; i++) {
      const lo = peaks[i * 2], hi = peaks[i * 2 + 1];
      g.fillRect(i, H / 2 - hi * (H / 2) * 0.95, 1, Math.max(1, (hi - lo) * (H / 2) * 0.95));
    }
    // the words, as a strip along the bottom
    words.forEach((w, i) => {
      const x0 = px(w.a), x1 = px(w.b);
      if (x1 < 0 || x0 > W) return;
      g.fillStyle = i === wsel ? 'rgba(0,255,156,0.35)' : w.reviewed ? 'rgba(90,160,255,0.28)' : 'rgba(255,255,255,0.14)';
      g.fillRect(x0, H - 16, Math.max(1, x1 - x0 - 1), 16);
      if (x1 - x0 > 22) { g.fillStyle = '#fff'; g.font = '11px ui-monospace, Menlo, monospace'; g.fillText(w.w, x0 + 3, H - 4, Math.max(8, x1 - x0 - 6)); }
    });
    phones.forEach((p, i) => {
      const x0 = px(p.a), x1 = px(p.b);
      if (x1 < 0 || x0 > W) return;
      g.fillStyle = i === psel ? 'rgba(0,255,156,0.45)' : doubtful(p) ? 'rgba(255,90,90,0.35)' : p.reviewed ? 'rgba(90,160,255,0.3)' : 'rgba(255,200,80,0.22)';
      g.fillRect(x0, H - 33, Math.max(1, x1 - x0 - 1), 16);
      if (x1 - x0 > 12) { g.fillStyle = '#fff'; g.font = '11px ui-monospace, Menlo, monospace'; g.fillText(p.p, x0 + 2, H - 21, Math.max(6, x1 - x0 - 3)); }
    });
    g.fillStyle = 'rgba(255,255,255,0.35)';
    for (const x of gestures) g.fillRect(px(x.t0), 0, 1, 6);
    if (range) {
      g.fillStyle = '#00ff9c';
      g.fillRect(px(range.a) - 1, 0, 2, H);
      g.fillRect(px(range.b) - 1, 0, 2, H);
    }
  }, [peaks, range, padA, padB, gestures, words, wsel, phones, psel, view.a, view.b]);

  const timeAt = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return Math.min(dur, Math.max(0, view.a + ((e.clientX - r.left) / r.width) * (view.b - view.a)));
  };
  const down = (e: React.PointerEvent) => {
    if (!buf) return;
    const t = timeAt(e);
    const r = canvas.current!.getBoundingClientRect();
    const near = (x: number) => Math.abs(((x - view.a) / (view.b - view.a)) * r.width - (e.clientX - r.left)) < 9;
    canvas.current!.setPointerCapture(e.pointerId);
    if (range && near(range.a)) drag.current = { kind: 'a', anchor: range.b };
    else if (range && near(range.b)) drag.current = { kind: 'b', anchor: range.a };
    else { drag.current = { kind: 'new', anchor: t }; setRange({ a: t, b: t }); }
    setGi(-1);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const t = timeAt(e);
    setRange({ a: Math.min(d.anchor, t), b: Math.max(d.anchor, t) });
  };
  const up = () => {
    drag.current = null;
    setRange((r) => (r && r.b - r.a < 0.004 ? null : r));
  };

  function stopHear() {
    try { playing.current?.stop(); } catch { /* already stopped */ }
    playing.current = null;
  }
  const bounds = (r: Range) => ({ a: Math.max(0, r.a - padB / 1000), b: Math.min(dur, r.b + padA / 1000) });
  /** plays the range with its context; without the context when `bare` */
  const hear = async (r: Range, bare = false) => {
    if (!buf) return;
    stopHear();
    const ctx = await engine.ensure();
    const s = ctx.createBufferSource();
    s.buffer = buf;
    const g = ctx.createGain();
    const { a, b } = bare ? r : bounds(r);
    const fi = Math.min(0.005, (b - a) / 3), fo = Math.min(0.025, (b - a) / 3);
    g.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
    g.gain.setValueAtTime(0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(1, ctx.currentTime + fi);
    g.gain.setValueAtTime(1, ctx.currentTime + Math.max(fi, b - a - fo));
    g.gain.linearRampToValueAtTime(0, ctx.currentTime + b - a);
    s.connect(g).connect(engine.input ?? ctx.destination);
    s.onended = () => { if (playing.current === s) playing.current = null; };
    s.start(0, a, b - a);
    playing.current = s;
  };

  const saveText = (t: string, ws: Word[], machine = false, ph: Phone[] = phones) => {
    if (!src) return;
    useApp.getState().updateSound(src.id, { transcript: { ...src.transcript, text: t, language: language || undefined, machine: machine || undefined, words: ws, phones: ph } });
  };
  const checkHelper = async () => {
    try { localStorage.setItem('unpoint.align.url', helperUrl); localStorage.setItem('unpoint.align.dict', dict); localStorage.setItem('unpoint.align.acoustic', acoustic); } catch { /* not stored */ }
    setHelperNote('looking for the helper…');
    const r = await new LocalHelper(helperUrl, dict, acoustic).check();
    setHelperNote(r.note);
  };
  const runAlign = async () => {
    if (!buf || !src) return;
    if (!text.trim()) { setMsg('type or paste the transcript first: the aligner needs to know what is said'); return; }
    setAligning(true);
    setMsg('aligning… this can take a while for a long recording');
    try {
      const h = new LocalHelper(helperUrl, dict, acoustic);
      const c = await h.check();
      if (!c.ok) { setHelperNote(c.note); setMsg(`no alignment: ${c.note}. You can still place the words by estimate and correct them by hand.`); return; }
      const r = await h.align({ channels: Array.from({ length: buf.numberOfChannels }, (_, k) => buf.getChannelData(k)), sampleRate: buf.sampleRate, transcript: text, language: language || undefined });
      const ws: Word[] = r.words.map((w) => ({ ...w }));
      const ph: Phone[] = r.phones.map((p) => ({ ...p }));
      setWords(ws); setPhones(ph); setWsel(-1); setPsel(-1);
      useApp.getState().updateSound(src.id, { transcript: { text, language: language || undefined, words: ws, phones: ph, alignment: { provider: r.provider, model: r.model, at: Date.now() } } });
      const bad = ph.filter(doubtful).length;
      setMsg(`${ws.length} words and ${ph.length} phones from ${r.provider}. ${bad ? `${bad} phones are marked red (unmatched or very short): check those first. ` : ''}It is an estimate: listen and correct before you harvest.`);
    } catch (e) { setMsg(`alignment failed: ${(e as Error).message}. Nothing was changed.`); }
    finally { setAligning(false); }
  };
  const pickPhone = (i: number) => {
    const p = phones[i];
    if (!p) return;
    setPsel(i);
    setRange({ a: p.a, b: p.b });
    setIpa(/^[A-Z0-9]+$/.test(p.p) ? '' : p.p); // ARPAbet labels are not IPA: leave the symbol for you to set
    const span = Math.max(p.b - p.a, 0.2) * 5, mid = (p.a + p.b) / 2;
    setView({ a: Math.max(0, mid - span / 2), b: Math.min(dur, mid + span / 2) });
    void hear({ a: p.a, b: p.b });
  };
  const setPhoneTime = () => {
    if (!range || psel < 0) return;
    const ph = phones.map((p, i) => (i === psel ? { ...p, a: range.a, b: range.b, reviewed: true } : p));
    setPhones(ph); saveText(text, words, false, ph);
  };
  const estimate = () => {
    if (!buf) return;
    const ws = estimateWords(text, buf);
    if (!ws.length) { setMsg(text.trim() ? 'could not find speech to place the words in' : 'type or paste the transcript first'); return; }
    setWords(ws); setWsel(-1); saveText(text, ws);
    setMsg(`${ws.length} words placed by estimate, not by listening: click each word and correct its edges`);
  };
  const pickWord = (i: number) => {
    const w = words[i];
    if (!w) return;
    setWsel(i);
    setRange({ a: w.a, b: w.b });
    setContext(w.w);
    const span = Math.max(w.b - w.a, 0.3) * 4, mid = (w.a + w.b) / 2;
    setView({ a: Math.max(0, mid - span / 2), b: Math.min(dur, mid + span / 2) });
    void hear({ a: w.a, b: w.b });
  };
  const setWordTime = () => {
    if (!range || wsel < 0) return;
    const ws = words.map((w, i) => (i === wsel ? { ...w, a: range.a, b: range.b, reviewed: true } : w));
    setWords(ws); saveText(text, ws);
    setMsg(`“${words[wsel].w}” now runs ${range.a.toFixed(3)}–${range.b.toFixed(3)} s`);
  };
  const mergeNext = () => {
    if (wsel < 0 || wsel >= words.length - 1) return;
    const ws = words.slice();
    ws.splice(wsel, 2, { w: `${ws[wsel].w} ${ws[wsel + 1].w}`, a: ws[wsel].a, b: ws[wsel + 1].b, reviewed: true });
    setWords(ws); saveText(text, ws);
  };
  const dropWord = () => {
    if (wsel < 0) return;
    const ws = words.filter((_, i) => i !== wsel);
    setWords(ws); setWsel(-1); saveText(text, ws);
  };
  const find = () => {
    if (!buf) return;
    const x = mono(Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)));
    const gs = findGestures(rmsEnv(x, buf.sampleRate), 0.55, 40, 60).map((g) => ({ t0: g.t0, t1: g.t1 }));
    setGestures(gs);
    setGi(-1);
    setMsg(gs.length ? `${gs.length} separate sounds marked along the top; step through them with Next sound` : 'no separate sounds found');
  };
  const goto = (i: number) => {
    if (!gestures.length) return;
    const k = (i + gestures.length) % gestures.length;
    setGi(k);
    const g = gestures[k];
    setRange({ a: g.t0, b: g.t1 });
    const w = Math.max(g.t1 - g.t0, 0.3) * 6;
    const mid = (g.t0 + g.t1) / 2;
    setView({ a: Math.max(0, mid - w / 2), b: Math.min(dur, mid + w / 2) });
    void hear({ a: g.t0, b: g.t1 });
  };

  const harvest = async () => {
    if (!buf || !src || !range) return;
    if (range.b - range.a < 0.01) { setMsg('that range is too short to be a sound'); return; }
    const { a, b } = bounds(range);
    const sr = buf.sampleRate;
    const from = Math.floor(a * sr), to = Math.ceil(b * sr);
    const fi = Math.min(Math.round(0.005 * sr), (to - from) >> 2), fo = Math.min(Math.round(0.025 * sr), (to - from) >> 2);
    const ch = Array.from({ length: buf.numberOfChannels }, (_, c) => {
      const d = buf.getChannelData(c).slice(from, to);
      for (let k = 0; k < fi; k++) d[k] *= k / fi;
      for (let k = 0; k < fo; k++) d[d.length - 1 - k] *= k / fo;
      return d;
    });
    const name = label.trim() || (ipa ? `[${ipa}]` : `${src.name} ${a.toFixed(2)}s`);
    const extra = tags.split(',').map((t) => t.trim()).filter(Boolean);
    try {
      const s = await addRendered({ channels: ch, sampleRate: sr, name, parents: [src.id], tags: [...extra, 'harvest'], recipe: [{ module: 'Harvest', params: { from: +a.toFixed(4), to: +b.toFixed(4) } }] });
      setVocal(s.id, { displayName: name, ipaSymbol: ipa || undefined, category, voicing, delivery, language: language || undefined, speakerLabel: speaker || undefined, takeNumber: nextTake(ipa, name, delivery), sourceType: rights, licence: licence || undefined, sourceUrl: url || undefined });
      useApp.getState().updateSound(s.id, {
        harvest: { sourceId: src.id, start: range.a, end: range.b, padBefore: padB / 1000, padAfter: padA / 1000, orthography: orth || undefined, context: context || undefined },
        notes: [orth && `letters: ${orth}`, context && `in: ${context}`, `from ${src.name} at ${range.a.toFixed(2)}–${range.b.toFixed(2)} s`].filter(Boolean).join(' · '),
      });
      const made1 = useApp.getState().sounds.find((x) => x.id === s.id) ?? s;
      setMade((m) => [made1, ...m]);
      setMsg(`harvested “${made1.name}” from ${src.name}, ${(b - a).toFixed(2)} s with its context. It is in the library and ready for a bank.`);
    } catch (e) { setMsg(`could not harvest: ${(e as Error).message}`); }
  };

  return (
    <Panel title="Phonetic harvest: take articulations out of a recording" foldKey="clatter-harvest" fold defaultShut aside={<span className="label">{src ? src.name : 'select a recording in the library'}</span>}>
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
        The selected library sound is the source and is never changed. Drag across the waveform to mark a sound, drag the green edges to refine it, and keep a little context around it (orange): a consonant is rarely clean without its neighbours. Listen, label it, record where it came from, then harvest. Only use recordings you are allowed to use.
      </span>
      {!src && <div style={{ fontSize: 12, color: 'var(--fg-dim)' }}>Select a recording in the library on the left to begin.</div>}
      {src && (
        <>
          <canvas ref={canvas} width={W} height={H} onPointerDown={down} onPointerMove={move} onPointerUp={up} style={{ width: '100%', height: H, cursor: 'crosshair', border: '1px solid var(--line-strong)', touchAction: 'none' }} />
          <div style={row}>
            <span className="label">{view.a.toFixed(2)}–{view.b.toFixed(2)} s of {dur.toFixed(2)} s{range ? ` · marked ${range.a.toFixed(3)}–${range.b.toFixed(3)} s (${Math.round((range.b - range.a) * 1000)} ms)` : ''}</span>
            <Button small onClick={() => setView({ a: 0, b: dur })}>Show all</Button>
            <Button small disabled={!range} onClick={() => range && setView({ a: Math.max(0, range.a - (range.b - range.a)), b: Math.min(dur, range.b + (range.b - range.a)) })}>Zoom to the mark</Button>
            <Button small onClick={find}>Mark the separate sounds</Button>
            <Button small disabled={!gestures.length} onClick={() => goto(gi - 1)}>Previous sound</Button>
            <Button small disabled={!gestures.length} onClick={() => goto(gi + 1)}>Next sound</Button>
          </div>
          <div style={row}>
            <Button small disabled={!range} onClick={() => range && void hear(range)}>Listen with context</Button>
            <Button small disabled={!range} onClick={() => range && void hear(range, true)}>Listen to the bare mark</Button>
            <Button small onClick={stopHear}>Stop</Button>
          </div>
          <div style={{ borderTop: '1px solid var(--line-strong)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="label">Transcript (type or paste what is said; it is only text until you place it)</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} onBlur={() => saveText(text, words, src.transcript?.machine)} rows={2} spellCheck={false} aria-label="transcript" style={{ ...input, width: '100%', resize: 'vertical' }} />
            <div style={row}>
              <Button small disabled={!text.trim() || !buf} onClick={estimate}>Place the words (estimate)</Button>
              <Button small disabled={!text.trim() || !buf || aligning} onClick={() => void runAlign()} title="needs the local helper (tools/mfa-helper.py); without it, place the words by estimate">{aligning ? 'aligning…' : 'Align with the helper (words and phones)'}</Button>
              {words.length > 0 && <span className="label">{words.length} words · {words.filter((w) => w.reviewed).length} corrected by you</span>}
            </div>
            <details>
              <summary className="label" style={{ cursor: 'pointer' }}>Alignment helper (optional): Montreal Forced Aligner on this computer</summary>
              <div style={{ ...row, marginTop: 6 }}>
                <input style={{ ...input, width: 200 }} value={helperUrl} onChange={(e) => setHelperUrl(e.target.value)} aria-label="helper address" />
                <input style={{ ...input, width: 120 }} value={dict} onChange={(e) => setDict(e.target.value)} aria-label="dictionary" title="pronunciation dictionary name" />
                <input style={{ ...input, width: 120 }} value={acoustic} onChange={(e) => setAcoustic(e.target.value)} aria-label="acoustic model" title="acoustic model name" />
                <Button small onClick={() => void checkHelper()}>Check the helper</Button>
              </div>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5, display: 'block', marginTop: 4 }}>The aligner needs Python and its models, so it runs outside the browser: see the top of tools/mfa-helper.py to install it, then run <b>python3 tools/mfa-helper.py</b>. Dictionary and model must match the language of the recording. Without it, everything still works by hand.{helperNote ? ` — ${helperNote}` : ''}</span>
            </details>
            {words.length > 0 && (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {words.map((w, i) => (
                    <button key={`${w.w}-${i}`} onClick={() => pickWord(i)} title={`${w.a.toFixed(2)}–${w.b.toFixed(2)} s`} style={{ background: i === wsel ? 'rgba(0,255,156,0.2)' : 'none', color: w.reviewed ? '#7ab6ff' : 'var(--fg)', border: '1px solid var(--line-strong)', font: 'inherit', fontSize: 12, padding: '2px 6px', cursor: 'pointer' }}>{w.w}</button>
                  ))}
                </div>
                <div style={row}>
                  <Button small disabled={wsel < 0 || !range} onClick={setWordTime}>Save the mark as this word's timing</Button>
                  <Button small disabled={wsel < 0 || wsel >= words.length - 1} onClick={mergeNext}>Merge with the next word</Button>
                  <Button small disabled={wsel < 0} onClick={dropWord}>Remove this word</Button>
                  <Button small onClick={() => { setWords([]); setWsel(-1); setPhones([]); setPsel(-1); saveText(text, [], false, []); }}>Forget the timing</Button>
                </div>
                {phones.length > 0 && (
                  <>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                      {phones.filter((p) => wsel < 0 || (p.a + p.b) / 2 >= words[wsel].a - 0.01 && (p.a + p.b) / 2 <= words[wsel].b + 0.01).map((p) => {
                        const i = phones.indexOf(p);
                        return <button key={i} onClick={() => pickPhone(i)} title={`${p.a.toFixed(3)}–${p.b.toFixed(3)} s${doubtful(p) ? ' · unmatched or very short: check it' : ''}`} style={{ background: i === psel ? 'rgba(0,255,156,0.2)' : 'none', color: doubtful(p) ? 'var(--danger)' : p.reviewed ? '#7ab6ff' : 'var(--fg)', border: '1px solid var(--line-strong)', font: 'inherit', fontSize: 12, padding: '1px 5px', cursor: 'pointer' }}>{p.p}</button>;
                      })}
                    </div>
                    <div style={row}>
                      <Button small disabled={psel < 0 || !range} onClick={setPhoneTime}>Save the mark as this phone's timing</Button>
                      <span className="label">{src.transcript?.alignment ? `phones from ${src.transcript.alignment.provider}${src.transcript.alignment.model ? ` (${src.transcript.alignment.model})` : ''}; red = unmatched or under 25 ms; blue = corrected by you. Labels may be ARPAbet, not IPA, depending on the model.` : ''}</span>
                    </div>
                  </>
                )}
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Click a word to mark and hear it. Drag the green edges where the word really starts and ends, then save the mark. A corrected word turns blue. Then harvest it as it is, or mark a smaller part of it (a syllable, a consonant) and harvest that.</span>
              </>
            )}
          </div>
          <Slider label="Context before" value={padB} min={0} max={300} step={5} format={(v) => `${v} ms`} onChange={setPadB} />
          <Slider label="Context after" value={padA} min={0} max={500} step={5} format={(v) => `${v} ms`} onChange={setPadA} />
          <div style={row}>
            <input style={{ ...input, flex: 1, minWidth: 140 }} placeholder="name (a short label)" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="name" />
            <input style={{ ...input, width: 90 }} placeholder="IPA, e.g. tʰ" value={ipa} onChange={(e) => setIpa(e.target.value)} aria-label="IPA" />
            <input style={{ ...input, width: 90 }} placeholder="letters, e.g. t" value={orth} onChange={(e) => setOrth(e.target.value)} aria-label="letters it is written with" />
            <input style={{ ...input, flex: 1, minWidth: 140 }} placeholder="word or phrase it was in" value={context} onChange={(e) => setContext(e.target.value)} aria-label="the word it was in" />
          </div>
          <div style={row}>
            <Select value={category} options={opts(CATEGORIES)} onChange={setCategory} />
            <Select value={voicing} options={opts(VOICING)} onChange={(v) => setVoicing(v as typeof voicing)} />
            <Select value={delivery} options={opts(DELIVERY)} onChange={(v) => setDelivery(v as typeof delivery)} />
            <input style={{ ...input, width: 110 }} placeholder="language" value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="language" />
            <input style={{ ...input, width: 110 }} placeholder="speaker" value={speaker} onChange={(e) => setSpeaker(e.target.value)} aria-label="speaker" />
          </div>
          <input style={{ ...input, width: '100%' }} placeholder="tags, separated by commas (sharp, dry, close, clean…)" value={tags} onChange={(e) => setTags(e.target.value)} aria-label="tags" />
          <div style={row}>
            <span className="label">Where it comes from</span>
            <Select value={rights} options={opts(SOURCES)} onChange={(v) => setRights(v as typeof rights)} />
            <input style={{ ...input, width: 140 }} placeholder="licence" value={licence} onChange={(e) => setLicence(e.target.value)} aria-label="licence" />
            <input style={{ ...input, flex: 1, minWidth: 160 }} placeholder="source link or title" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="source" />
          </div>
          {rights === 'unknown' && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Rights unknown: the clip is kept, but it will not be exported in stems. A clip made from a recording keeps the licence of its source, and that depends on your jurisdiction.</span>}
          <div style={row}>
            <Button primary disabled={!range} onClick={() => void harvest()}>Harvest this sound into the library</Button>
          </div>
        </>
      )}
      {msg && <div style={{ color: 'var(--accent)', fontSize: 12 }}>{msg}</div>}
      {made.length > 0 && (
        <div style={{ borderTop: '1px solid var(--line-strong)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={row}>
            <span className="label">Harvested this session ({made.length})</span>
            <Button small onClick={() => addToBank('P', made)}>All to bank P</Button>
            <Button small onClick={() => addToBank('Q', made)}>All to bank Q</Button>
            <Button small onClick={() => setMade([])}>Clear the list</Button>
          </div>
          {made.map((m) => (
            <div key={m.id} style={{ ...row, fontSize: 12 }}>
              <span style={{ minWidth: 160 }}>{m.vocal?.ipaSymbol ? `[${m.vocal.ipaSymbol}] ` : ''}{m.name}</span>
              <span className="label">{m.duration.toFixed(2)} s</span>
              <Button small onClick={() => addToBank('P', [m])}>to P</Button>
              <Button small onClick={() => addToBank('Q', [m])}>to Q</Button>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
