/**
 * Text score: type some text and Clatter says it with your own recordings. Each letter plays a sound named after it (a, b, c,
 * or a_2, a_3 for several takes, or an IPA symbol set on a vocal gesture); a sound named like a whole word is played whole.
 * Punctuation shapes the delivery: a comma is a short soft gap, a full stop a longer firm one, a question rises in pitch, an
 * exclamation is louder, an ellipsis trails away. Capitals are stressed. Everything else about each sound stays Clatter's own.
 * The panel can also cut one recording of the alphabet (said slowly, with a pause between letters) into a sound per letter.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { Button, Panel, Slider } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { findGestures, mono, rmsEnv } from '../../lib/voice';
import { useApp } from '../../state/store';

/** what the panel needs to know of a sound in a bank */
export interface TextItem { name: string; vocal?: { ipa: string }; buf: { duration: number } }
interface Ev<T> { t: number; item: T | null; y: number; semis: number; ch: string }

/** the letter or word a sound's name stands for: "a", "a_2" and "A take 3" are all "a"; "hello_2" is "hello" */
export const nameKey = (name: string): string => {
  const n = name.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').trim();
  const m = n.match(/^([\p{L}\p{M}]+?)(?:[\s_\-.(]*(?:take\s*)?\d+\)?)?$/u);
  return m ? m[1] : n;
};
/** whether a name is a single letter (so the sound can be added to a bank as a letter) */
export const isLetterName = (name: string) => [...nameKey(name)].length === 1;

const SEG = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new (Intl as unknown as { Segmenter: new (l?: string, o?: object) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemes = (s: string): string[] => (SEG ? [...SEG.segment(s)].map((x) => x.segment) : Array.from(s));
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

export function TextScore<T extends TextItem>({ items, fire, stopRef, addLetters }: {
  items: T[];
  fire: (item: T, o: { y: number; semis: number; maxDur: number }) => void;
  stopRef: React.MutableRefObject<(() => void) | null>;
  addLetters: () => void;
}) {
  const sounds = useApp((s) => s.sounds);
  const selectedId = useApp((s) => s.selectedId);
  const [text, setText] = useState('Hello, who is there? Nobody… and then a sudden knock!');
  const [loop, setLoop] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [step, setStep] = useState(150);
  const [own, setOwn] = useState(false);
  const [wordGap, setWordGap] = useState(220);
  const [longest, setLongest] = useState(500);
  const [loose, setLoose] = useState(8);
  const [rise, setRise] = useState(4);
  const [msg, setMsg] = useState<string | null>(null);
  // cutting an alphabet recording into letters
  const [sens, setSens] = useState(0.55);
  const [minMs, setMinMs] = useState(70);
  const [letters, setLetters] = useState(ALPHABET);
  const [found, setFound] = useState<{ t0: number; t1: number }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const timers = useRef<number[]>([]);
  const bag = useRef(new Map<string, { order: number[]; at: number }>());
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const loopRef = useRef(loop);
  loopRef.current = loop;

  /** every letter, symbol and word the banks can say, with the sounds that say it */
  const lex = useMemo(() => {
    const m = new Map<string, T[]>();
    const add = (k: string, it: T) => { if (!k) return; const a = m.get(k) ?? []; a.push(it); m.set(k, a); };
    for (const it of items) { add(nameKey(it.name), it); if (it.vocal?.ipa) add(it.vocal.ipa, it); }
    return m;
  }, [items]);

  /** the next sound for a key, going through the takes in a shuffled order so no one repeats before the others have been heard */
  const pick = (k: string): T | null => {
    const l = lex.get(k);
    if (!l?.length) return null;
    let b = bag.current.get(k);
    if (!b || b.order.length !== l.length || b.at >= l.length) {
      const order = l.map((_, i) => i).sort(() => Math.random() - 0.5);
      if (b && order.length > 1 && l[order[0]] === l[b.order[b.order.length - 1]]) order.push(order.shift()!);
      b = { order, at: 0 };
      bag.current.set(k, b);
    }
    return l[b.order[b.at++]];
  };

  /** the text as a list of sounds with times */
  const score = (): { ev: Ev<T>[]; end: number; missing: string[] } => {
    const ev: Ev<T>[] = [];
    const missing = new Set<string>();
    const sp = Math.max(0.1, speed);
    const gap = (ms: number) => ms / 1000 / sp;
    let t = 0;
    let from0 = 0; // first event of the phrase being read
    const stress = (from: number, n: number, dy: number, ds = 0) => { for (let i = Math.max(from, ev.length - n); i < ev.length; i++) { ev[i].y = Math.max(0, Math.min(0.95, ev[i].y + dy)); ev[i].semis += ds; } };
    const endPhrase = (mark: string) => {
      if (mark === '?') { const n = Math.min(8, ev.length - from0); for (let i = 0; i < n; i++) ev[ev.length - n + i].semis += (rise * (i + 1)) / n; }
      else if (mark === '!') stress(from0, 3, -0.22, 1);
      else if (mark === '…') stress(from0, 3, 0.25, -2);
      else if (mark === '.') stress(from0, 1, -0.1);
      else if (mark === ',') stress(from0, 1, 0.1);
      from0 = ev.length;
    };
    for (const m of text.match(/[\p{L}\p{M}]+|\s+|[^\p{L}\p{M}\s]+/gu) ?? []) {
      if (/^[\p{L}\p{M}]/u.test(m)) {
        const whole = m.length > 1 ? pick(m.toLowerCase()) : null;
        const parts = whole ? [m] : graphemes(m);
        for (const g of parts) {
          const it = whole ?? pick(g.toLowerCase()) ?? pick(g);
          const cap = g !== g.toLowerCase() && g === g.toUpperCase();
          if (!it) missing.add(g.toLowerCase());
          const dur = it ? it.buf.duration : 0.12;
          ev.push({ t, item: it, y: cap ? 0.05 : 0.3, semis: 0, ch: g });
          const base = own ? Math.min(dur, longest / 1000) * 0.85 : step / 1000;
          t += Math.max(0.03, (base * (1 + ((Math.random() * 2 - 1) * loose) / 100)) / sp);
        }
      } else if (/^\s/.test(m)) {
        const nl = (m.match(/\n/g) ?? []).length;
        t += gap(nl ? wordGap * (2 + nl) : wordGap);
      } else {
        for (const ch of graphemes(m)) {
          if (ch === ',' || ch === ';') { t += gap(wordGap * 0.8); endPhrase(','); }
          else if (ch === ':') t += gap(wordGap * 1.5);
          else if (ch === '.' || ch === '…') { t += gap(wordGap * (ch === '…' ? 3.5 : 2)); endPhrase(ch === '…' ? '…' : '.'); }
          else if (ch === '?') { t += gap(wordGap * 2); endPhrase('?'); }
          else if (ch === '!') { t += gap(wordGap * 1.8); endPhrase('!'); }
          else if (ch === '—' || ch === '-' || ch === '/') t += gap(wordGap * 0.15);
          else if (ch === '~') t -= gap(wordGap * 0.2);
        }
      }
    }
    return { ev, end: t, missing: [...missing].sort() };
  };

  const stop = () => {
    timers.current.forEach((x) => window.clearTimeout(x));
    timers.current = [];
    setPlaying(false);
  };
  stopRef.current = stop;
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = () => {
    if (!items.length) { setMsg('put the recorded letters in a bank first ("+ letters from the library" below)'); return; }
    stop();
    setMsg(null);
    setPlaying(true);
    const round = () => {
      const { ev, end, missing } = score();
      if (missing.length) setMsg(`no sound for: ${missing.join(' ')}`);
      ev.forEach((e) => {
        if (!e.item) return;
        const it = e.item;
        timers.current.push(window.setTimeout(() => fire(it, { y: e.y, semis: e.semis, maxDur: longest / 1000 }), Math.max(0, e.t * 1000)));
      });
      timers.current.push(window.setTimeout(() => { if (loopRef.current) round(); else setPlaying(false); }, Math.max(100, end * 1000 + 500)));
    };
    round();
  };

  const letterCount = useMemo(() => [...lex.keys()].filter((k) => [...k].length === 1).length, [lex]);
  const wordCount = lex.size - [...lex.keys()].filter((k) => [...k].length === 1).length;

  // ---- one recording of the alphabet becomes a sound per letter
  const sel = sounds.find((x) => x.id === selectedId);
  const analyse = async () => {
    if (!sel) { setMsg('select the recording of the alphabet in the library first'); return; }
    const b = await getBuffer(sel.id);
    if (!b) { setMsg('could not load that sound'); return; }
    const x = mono(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)));
    const gs = findGestures(rmsEnv(x, b.sampleRate), sens, minMs, 60);
    setFound(gs.map((g) => ({ t0: g.t0, t1: g.t1 })));
    setMsg(`found ${gs.length} sounds in ${sel.name}${gs.length === [...letters].length ? ': that is exactly one for each letter' : `, but the list below has ${[...letters].length} letters`}`);
  };
  const cut = async () => {
    if (!sel || !found) return;
    const b = await getBuffer(sel.id);
    if (!b) return;
    setBusy(true);
    const names = graphemes(letters);
    const n = Math.min(names.length, found.length);
    const sr = b.sampleRate;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, Math.floor((found[i].t0 - 0.015) * sr)), z = Math.min(b.length, Math.ceil((found[i].t1 + 0.04) * sr));
      const ch = Array.from({ length: b.numberOfChannels }, (_, c) => {
        const d = b.getChannelData(c).slice(a, z);
        const fi = Math.min(d.length, Math.round(0.005 * sr)), fo = Math.min(d.length, Math.round(0.025 * sr));
        for (let k = 0; k < fi; k++) d[k] *= k / fi;
        for (let k = 0; k < fo; k++) d[d.length - 1 - k] *= k / fo;
        return d;
      });
      await addRendered({ channels: ch, sampleRate: sr, name: names[i], parents: [sel.id], tags: [...sel.tags, 'letter'], recipe: [{ module: 'Cut into letters', params: { letter: names[i] } }] });
    }
    setBusy(false);
    useApp.getState().setLibraryTab('TRANSF');
    setMsg(`cut ${n} letters into the library${found.length !== names.length ? ` (${found.length} sounds found, ${names.length} letters listed: only the first ${n} were used)` : ''}. Now add them to a bank.`);
  };

  return (
    <Panel title="Text score: speak with your recordings" foldKey="clatter-text" fold aside={<span className="label">{letterCount} letters · {wordCount} words in the banks</span>}>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} spellCheck={false} aria-label="text to say"
        style={{ width: '100%', background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: 8, font: 'inherit', fontSize: 13, resize: 'vertical' }} />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button active={playing} onClick={() => (playing ? stop() : start())}>{playing ? '■ Stop' : '▶ Say it'}</Button>
        <Button small active={loop} onClick={() => setLoop(!loop)} title="say the text again and again (each pass picks other takes)">{loop ? 'looping' : 'say once'}</Button>
        <Button small onClick={addLetters} title="adds every library sound named as a letter or a symbol (a, b_2, k…) to bank P">+ letters from the library</Button>
      </div>
      {msg && <div style={{ color: 'var(--accent)', fontSize: 12 }}>{msg}</div>}
      <Slider label="Speed" value={Math.round(speed * 100)} min={25} max={300} step={1} format={(v) => `×${(v / 100).toFixed(2)}`} onChange={(v) => setSpeed(v / 100)} />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button small active={own} onClick={() => setOwn(!own)} title="each letter lasts as long as its own sound, instead of a fixed step">{own ? 'step follows each sound' : 'fixed step between letters'}</Button>
      </div>
      {!own && <Slider label="Step between letters" value={step} min={40} max={800} step={5} format={(v) => `${v} ms`} onChange={setStep} />}
      <Slider label="Gap between words (punctuation scales from this)" value={wordGap} min={40} max={1200} step={10} format={(v) => `${v} ms`} onChange={setWordGap} />
      <Slider label="Longest a letter may sound (0 = whole)" value={longest} min={0} max={3000} step={10} format={(v) => (v === 0 ? 'whole' : `${v} ms`)} onChange={setLongest} />
      <Slider label="Looseness of the timing" value={loose} min={0} max={50} step={1} format={(v) => `${v}%`} onChange={setLoose} />
      <Slider label="How far a question rises" value={rise} min={0} max={12} step={0.5} format={(v) => `+${v} st`} onChange={setRise} />
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
        Name each recording after its letter: a, b, c… Several takes can be a_2, a_3, or sounds that share a letter are used in turn. A vocal gesture with an IPA symbol is found by that symbol. A sound named like a whole word (hello) is played whole when the word appears. Letters with no sound are rests. A comma is a short soft gap, a full stop a firm one, a question rises, an exclamation is louder, an ellipsis trails away and a capital is stressed. Each sound goes through Clatter's own settings (space, effects, noise), so the voice can be bent as much as you like.
      </span>
      <div style={{ borderTop: '1px solid var(--line-strong)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span className="label">Cut a recording of the alphabet into letters</span>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Record yourself saying the letters one at a time with a short pause between each, select that recording in the library, and press Find. When the count matches, press Cut: each sound becomes a library sound named after its letter.</span>
        <Slider label="Sensitivity" value={Math.round(sens * 100)} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => { setSens(v / 100); setFound(null); }} />
        <Slider label="Shortest sound" value={minMs} min={20} max={400} step={5} format={(v) => `${v} ms`} onChange={(v) => { setMinMs(v); setFound(null); }} />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="label">Letters, in the order said</span>
          <input value={letters} onChange={(e) => setLetters(e.target.value)} spellCheck={false} style={{ flex: 1, minWidth: 200, background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px', font: 'inherit', fontSize: 12 }} />
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button small disabled={!sel} onClick={() => void analyse()}>Find the letters in {sel ? sel.name : 'the selected recording'}</Button>
          <Button small disabled={!found || busy} onClick={() => void cut()}>{busy ? 'cutting…' : `Cut ${found ? found.length : ''} into letters`}</Button>
        </div>
      </div>
    </Panel>
  );
}
