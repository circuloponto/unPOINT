/**
 * Text score: type some text and Clatter says it with your own recordings. Each letter plays a sound named after it (a, b, c,
 * or a_2, a_3 for several takes, or an IPA symbol set on a vocal gesture); a sound named like a whole word is played whole.
 * Punctuation shapes the delivery: a comma is a short soft gap, a full stop a longer firm one, a question rises in pitch, an
 * exclamation is louder, an ellipsis trails away. Capitals are stressed. Everything else about each sound stays Clatter's own.
 * The panel can also cut one recording of the alphabet (said slowly, with a pause between letters) into a sound per letter.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { findGestures, mono, rmsEnv } from '../../lib/voice';
import { useApp } from '../../state/store';
import { engine } from '../../audio/engine';

/** what the panel needs to know of a sound in a bank */
export interface TextItem { name: string; vocal?: { ipa: string }; buf: { duration: number } }
interface Ev<T> { t: number; item: T | null; y: number; semis: number; ch: string; say?: string }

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

/**
 * A grammar writes the text. One rule per line: NAME -> choice | choice | choice. A choice is a row of symbols; a symbol that
 * is a rule name is replaced by one of that rule's choices, anything else is written as it is. (3) at the end of a choice
 * is its weight, {1,3} after a symbol repeats it one to three times, _ is a space and _nl a new line. Lines starting with #
 * are notes. The rule START (or the first rule) is where writing begins.
 */
export const GRAMMAR_EXAMPLE = `# a made-up language: syllables, words, phrases
START -> PHRASE{2,4}
PHRASE -> WORD{1,3} PUNCT _
WORD -> SYL{1,3} _
SYL -> CONS VOW (3) | CONS VOW CONS | VOW
CONS -> k | t | p | m | n | r | s (2)
VOW -> a | e | i | o | u
PUNCT -> . (3) | , (2) | ? | !`;
interface GAlt { w: number; syms: { s: string; min: number; max: number }[] }
export function parseGrammar(src: string): { rules: Map<string, GAlt[]>; first: string; error: string | null } {
  const rules = new Map<string, GAlt[]>();
  let first = '';
  let error: string | null = null;
  src.split('\n').forEach((raw, ln) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || error) return;
    const m = line.match(/^([A-Za-z]\w*)\s*->\s*(.+)$/);
    if (!m) { error = `line ${ln + 1}: write it as NAME -> choice | choice`; return; }
    const alts: GAlt[] = [];
    for (const part of m[2].split('|')) {
      const toks = part.trim().split(/\s+/).filter(Boolean);
      let w = 1;
      const wm = toks.length ? toks[toks.length - 1].match(/^\((\d+(?:\.\d+)?)\)$/) : null;
      if (wm) { w = Math.max(0, parseFloat(wm[1])); toks.pop(); }
      if (!toks.length) { error = `line ${ln + 1}: a choice is empty`; return; }
      alts.push({ w, syms: toks.map((t) => { const q = t.match(/^(.*?)(?:\{(\d+)(?:,(\d+))?\})?$/); const s2 = q?.[1] || t; const a = q?.[2] ? parseInt(q[2], 10) : 1; const b = q?.[3] ? parseInt(q[3], 10) : a; return { s: s2, min: Math.min(a, b), max: Math.max(a, b) }; }) });
    }
    rules.set(m[1], [...(rules.get(m[1]) ?? []), ...alts]);
    if (!first) first = m[1];
  });
  if (!error && !rules.size) error = 'write at least one rule';
  return { rules, first: rules.has('START') ? 'START' : first, error };
}
export function expandGrammar(src: string): { text: string; error: string | null } {
  const g = parseGrammar(src);
  if (g.error) return { text: '', error: g.error };
  const out: string[] = [];
  let len = 0;
  const go = (sym: string, depth: number) => {
    if (len > 800 || depth > 14) return;
    const alts = g.rules.get(sym);
    if (!alts) { const t = sym === '_' ? ' ' : sym === '_nl' ? '\n' : sym; out.push(t); len += t.length; return; }
    const tot = alts.reduce((a, b) => a + b.w, 0);
    let r = Math.random() * (tot || 1);
    let alt = alts[alts.length - 1];
    for (const a of alts) { r -= a.w; if (r <= 0) { alt = a; break; } }
    for (const q of alt.syms) { const n = q.min + Math.floor(Math.random() * (q.max - q.min + 1)); for (let i = 0; i < n; i++) go(q.s, depth + 1); }
  };
  go(g.first, 0);
  return { text: out.join('').replace(/[ \t]+([.,!?…;:])/g, '$1').trim(), error: null };
}

export function TextScore<T extends TextItem>({ items, fire, stopRef, addLetters, feed }: {
  items: T[];
  fire: (item: T, o: { y: number; semis: number; maxDur: number }) => void;
  stopRef: React.MutableRefObject<(() => void) | null>;
  addLetters: () => void;
  /** cuts the words (and phones) of every transcribed recording into library sounds and puts them in a bank */
  feed: () => void;
}) {
  const sounds = useApp((s) => s.sounds);
  const selectedId = useApp((s) => s.selectedId);
  const [text, setText] = useState('Hello, who is there? Nobody… and then a sudden knock!');
  const [mode, setMode] = useState<'text' | 'grammar'>('text');
  const [grammar, setGrammar] = useState(GRAMMAR_EXAMPLE);
  const [preview, setPreview] = useState('');
  const [lexOn, setLexOn] = useState(true);
  const [drift, setDrift] = useState(15);
  const [loop, setLoop] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [step, setStep] = useState(150);
  const [own, setOwn] = useState(false);
  const [wordGap, setWordGap] = useState(220);
  const [longest, setLongest] = useState(500);
  const [loose, setLoose] = useState(8);
  const [rise, setRise] = useState(4);
  const [blend, setBlend] = useState(0);
  // a voice to say the words the recordings cannot (it can be heard but not captured: the browser does not hand that audio over)
  const [fill, setFill] = useState(true);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceName, setVoiceName] = useState('');
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const f = () => setVoices(speechSynthesis.getVoices());
    f();
    speechSynthesis.addEventListener('voiceschanged', f); // voices arrive late in most browsers
    return () => speechSynthesis.removeEventListener('voiceschanged', f);
  }, []);
  const voiceSay = (w: string) => {
    if (typeof speechSynthesis === 'undefined') return;
    const u = new SpeechSynthesisUtterance(w);
    const v = voices.find((x) => x.name === voiceName);
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = Math.max(0.1, Math.min(4, speed));
    speechSynthesis.speak(u);
  };
  const [msg, setMsg] = useState<string | null>(null);
  // cutting an alphabet recording into letters
  const [sens, setSens] = useState(0.55);
  const [minMs, setMinMs] = useState(70);
  const [letters, setLetters] = useState(ALPHABET);
  const [found, setFound] = useState<{ t0: number; t1: number }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [cutMsg, setCutMsg] = useState<string | null>(null);
  const timers = useRef<number[]>([]);
  const words = useRef(new Map<string, (T | null)[]>());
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
  const score = (src: string): { ev: Ev<T>[]; end: number; missing: string[] } => {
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
    for (const m of src.match(/[\p{L}\p{M}]+|\s+|[^\p{L}\p{M}\s]+/gu) ?? []) {
      if (/^[\p{L}\p{M}]/u.test(m)) {
        const whole = m.length > 1 ? pick(m.toLowerCase()) : null;
        // spelled in the longest pieces recorded: a recorded "sh" or "th" is used before "s" + "h"
        const parts = whole ? [m] : (() => {
          const gs = graphemes(m), out: string[] = [];
          for (let i = 0; i < gs.length;) {
            let n = Math.min(3, gs.length - i);
            while (n > 1 && !lex.has(gs.slice(i, i + n).join('').toLowerCase())) n--;
            out.push(gs.slice(i, i + n).join(''));
            i += n;
          }
          return out;
        })();
        // a word with a letter nobody recorded is said by the voice, whole, so it is still heard
        if (fill && !whole && parts.some((g) => !lex.has(g.toLowerCase()) && !lex.has(g))) {
          ev.push({ t, item: null, y: 0.3, semis: 0, ch: m, say: m });
          t += Math.max(0.3, m.length * 0.08) / sp;
          continue;
        }
        // the same word comes back as the same takes (a few drift to another take each time, so words slowly change)
        const wk = m.toLowerCase();
        const known = !whole && lexOn ? words.current.get(wk) : undefined;
        const used: (T | null)[] = [];
        parts.forEach((g, gi) => {
          let it: T | null = whole;
          if (!it) {
            const old = known?.[gi];
            it = old && itemsRef.current.includes(old) && Math.random() * 100 >= drift ? old : pick(g.toLowerCase()) ?? pick(g);
          }
          used.push(it);
          const cap = g !== g.toLowerCase() && g === g.toUpperCase();
          if (!it) missing.add(g.toLowerCase());
          const dur = it ? it.buf.duration : 0.12;
          ev.push({ t, item: it, y: cap ? 0.05 : 0.3, semis: 0, ch: g });
          const base = (own ? Math.min(dur, longest / 1000) * 0.85 : step / 1000) * (1 - blend / 100);
          t += Math.max(0.03, (base * (1 + ((Math.random() * 2 - 1) * loose) / 100)) / sp);
        });
        if (!whole && lexOn) words.current.set(wk, used);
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
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    setPlaying(false);
  };
  stopRef.current = stop;
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = () => {
    if (!items.length && !fill) { setMsg('put the recorded letters in a bank first ("+ letters from the library" below), or let the voice fill in'); return; }
    stop();
    setMsg(null);
    setPlaying(true);
    const round = () => {
      let src = text;
      if (mode === 'grammar') {
        const g = expandGrammar(grammar);
        if (g.error) { setMsg(`grammar: ${g.error}`); setPlaying(false); return; }
        src = g.text;
        setPreview(src);
      }
      const { ev, end, missing } = score(src);
      const said = ev.filter((e) => e.say).map((e) => e.say);
      if (missing.length) setMsg(fill ? `said by the voice, because no recording has: ${missing.join(' ')}` : `no sound for: ${missing.join(' ')}`);
      ev.forEach((e) => {
        if (e.say) { const w = e.say; timers.current.push(window.setTimeout(() => voiceSay(w), Math.max(0, e.t * 1000))); return; }
        if (!e.item) return;
        const it = e.item;
        timers.current.push(window.setTimeout(() => fire(it, { y: e.y, semis: e.semis, maxDur: longest / 1000 }), Math.max(0, e.t * 1000)));
      });
      void said;
      timers.current.push(window.setTimeout(() => { if (loopRef.current) round(); else setPlaying(false); }, Math.max(100, end * 1000 + 500)));
    };
    round();
  };

  /** ready-made ways of writing the text; they set the text or grammar and the pacing, then you press Say it */
  const study = (k: 'machine' | 'choir' | 'erode' | 'dislocate') => {
    const pick1 = <X,>(a: X[]) => a[Math.floor(Math.random() * a.length)];
    if (k === 'machine') {
      setGrammar('# a machine of mouth sounds\nSTART -> BAR{4,8}\nBAR -> C C C _ | C C _ | C C C C _ (2)\nC -> p | t (2) | k | b | d | g | s | f');
      setMode('grammar'); setOwn(false); setStep(70); setWordGap(90); setLoose(25); setLoop(true);
      setMsg('consonant machinery: press Say it; it loops, writing a new bar each time');
    } else if (k === 'choir') {
      setGrammar('# a choir without words\nSTART -> V{4,7} .\nV -> a ~ | e ~ | i ~ | o ~ | u ~ | m ~ | n ~');
      setMode('grammar'); setOwn(true); setLongest(1600); setStep(260); setWordGap(300); setLoose(15); setLoop(true);
      setMsg('choir without words: press Say it');
    } else if (k === 'erode') {
      const ws = (mode === 'grammar' ? preview || expandGrammar(grammar).text : text).split(/\s+/).filter(Boolean);
      if (!ws.length) { setMsg('write a text first, then erode it'); return; }
      const pieces = ws.map((w) => (w.match(/[\p{L}\p{M}]{1,2}/gu) ?? [w]).join(' ')).join('  ');
      const letters = ws.join('').replace(/[^\p{L}\p{M}]/gu, '').split('').join('~');
      setText(`${ws.join(' ')} … ${pieces} … ${letters}`);
      setMode('text'); setOwn(false); setStep(130); setWordGap(220);
      setMsg('erosion: the text became words, then pieces, then letters. Press Say it');
    } else {
      const keys = [...lex.keys()];
      const long = keys.filter((x) => [...x].length > 1), short = keys.filter((x) => [...x].length === 1);
      if (!keys.length) { setMsg('nothing is recorded yet to draw from: harvest or cut some sounds and put them in a bank'); return; }
      const n = 5 + Math.floor(Math.random() * 4);
      const out: string[] = [];
      for (let i = 0; i < n; i++) out.push(long.length && Math.random() < 0.6 ? pick1(long) : Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => pick1(short.length ? short : long)).join(''));
      setText(out.join(' ') + pick1(['.', '?', '!', '…']));
      setMode('text'); setMsg('dislocated sentence written from your own sounds: press Say it');
    }
  };

  const letterCount = useMemo(() => [...lex.keys()].filter((k) => [...k].length === 1).length, [lex]);
  const wordCount = lex.size - [...lex.keys()].filter((k) => [...k].length === 1).length;

  // ---- one recording of the alphabet becomes a sound per letter
  const sel = sounds.find((x) => x.id === selectedId);
  const analyse = async () => {
    if (!sel) { setCutMsg('select the recording of the alphabet in the library first'); return; }
    setCutMsg('looking…');
    let b: AudioBuffer | null = null;
    try { b = await getBuffer(sel.id); } catch (e) { setCutMsg(`could not load that sound: ${(e as Error).message}`); return; }
    if (!b) { setCutMsg('could not load that sound'); return; }
    const x = mono(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)));
    const gs = findGestures(rmsEnv(x, b.sampleRate), sens, minMs, 60);
    setFound(gs.map((g) => ({ t0: g.t0, t1: g.t1 })));
    setCutMsg(`found ${gs.length} sounds in ${sel.name}${gs.length === [...letters].length ? ': that is exactly one for each letter' : `, but the list below has ${[...letters].length} letters`}`);
  };
  const audition = async (g: { t0: number; t1: number }) => {
    if (!sel) return;
    try {
      const b = await getBuffer(sel.id);
      const ctx = await engine.ensure();
      if (!b) return;
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.connect(engine.input ?? ctx.destination);
      const a = Math.max(0, g.t0 - 0.015);
      src.start(0, a, Math.min(b.duration - a, g.t1 + 0.04 - a));
    } catch (e) { setCutMsg(`could not play: ${(e as Error).message}`); }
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
    setCutMsg(`cut ${n} letters into the library${found.length !== names.length ? ` (${found.length} sounds found, ${names.length} letters listed: only the first ${n} were used)` : ''}. Now add them to a bank.`);
  };

  return (
    <Panel title="Text score: speak with your recordings" foldKey="clatter-text" fold aside={<span className="label">{letterCount} letters · {wordCount} words in the banks</span>}>
      <div style={{ display: 'flex', gap: 6 }}>
        <Button small active={mode === 'text'} onClick={() => setMode('text')}>write the text</Button>
        <Button small active={mode === 'grammar'} onClick={() => setMode('grammar')}>a grammar writes it</Button>
      </div>
      {mode === 'text' ? (
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} spellCheck={false} aria-label="text to say"
          style={{ width: '100%', background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: 8, font: 'inherit', fontSize: 13, resize: 'vertical' }} />
      ) : (
        <>
          <textarea value={grammar} onChange={(e) => setGrammar(e.target.value)} rows={9} spellCheck={false} aria-label="grammar"
            style={{ width: '100%', background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: 8, font: 'ui-monospace, Menlo, monospace', fontSize: 12, resize: 'vertical' }} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button small onClick={() => { const g = expandGrammar(grammar); setPreview(g.error ? `grammar: ${g.error}` : g.text); }} title="write one text from the grammar, without saying it">Write one now</Button>
            <Button small onClick={() => setGrammar(GRAMMAR_EXAMPLE)}>Reset the example</Button>
          </div>
          <div style={{ fontSize: 12, minHeight: 18, color: 'var(--fg-dim)', whiteSpace: 'pre-wrap' }}>{preview ? `last text: ${preview}` : 'each pass writes a new text from the rules'}</div>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>One rule per line: NAME -&gt; choice | choice. A symbol that is a rule name is replaced by one of its choices; anything else is written as it is, and then said letter by letter (so k, t, m make syllables, and ka, ta are spelled). (3) at the end of a choice is its weight, {'{1,3}'} after a symbol repeats it one to three times, _ is a space, _nl a new line, # starts a note. START is where writing begins. A rule can use words you recorded as whole sounds, and punctuation shapes the delivery as it does in typed text.</span>
        </>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button active={playing} onClick={() => (playing ? stop() : start())}>{playing ? '■ Stop' : '▶ Say it'}</Button>
        <Button small active={loop} onClick={() => setLoop(!loop)} title="say the text again and again (each pass picks other takes)">{loop ? 'looping' : 'say once'}</Button>
        <Button small onClick={addLetters} title="adds every library sound named as a letter or a symbol (a, b_2, k…) to bank P">+ letters from the library</Button>
        <Button small onClick={feed} title="every recording with a transcript and word timing (Phonetic harvest) is cut into its words and phones, named after what is said, and put in bank P">+ words from my recordings</Button>
      </div>
      {msg && <div style={{ color: 'var(--accent)', fontSize: 12 }}>{msg}</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button small active={fill} onClick={() => setFill(!fill)} title="a word with a letter that was never recorded is said by the browser's voice, so you hear it right away">{fill ? 'a voice says what is not recorded' : 'silent where not recorded'}</Button>
        {fill && (
          <Select value={voiceName} options={[{ value: '', label: voices.length ? 'default voice' : 'default voice (none listed yet)' }, ...voices.map((v) => ({ value: v.name, label: `${v.name} (${v.lang})` }))]} onChange={setVoiceName} />
        )}
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="label">Studies</span>
        <Button small onClick={() => study('machine')} title="plosives and fricatives, short and hard">Consonant machinery</Button>
        <Button small onClick={() => study('choir')} title="vowels and nasals, long and overlapping">Choir without words</Button>
        <Button small onClick={() => study('erode')} title="rewrites the text above in stages: words, then pieces, then letters">Alphabetic erosion</Button>
        <Button small onClick={() => study('dislocate')} title="a phrase of words and pieces drawn at random from what you recorded">Dislocated sentence</Button>
      </div>
      <Slider label="Speed" value={Math.round(speed * 100)} min={25} max={300} step={1} format={(v) => `×${(v / 100).toFixed(2)}`} onChange={(v) => setSpeed(v / 100)} />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button small active={own} onClick={() => setOwn(!own)} title="each letter lasts as long as its own sound, instead of a fixed step">{own ? 'step follows each sound' : 'fixed step between letters'}</Button>
      </div>
      {!own && <Slider label="Step between letters" value={step} min={40} max={800} step={5} format={(v) => `${v} ms`} onChange={setStep} />}
      <Slider label="Gap between words (punctuation scales from this)" value={wordGap} min={40} max={1200} step={10} format={(v) => `${v} ms`} onChange={setWordGap} />
      <Slider label="Longest a letter may sound (0 = whole)" value={longest} min={0} max={3000} step={10} format={(v) => (v === 0 ? 'whole' : `${v} ms`)} onChange={setLongest} />
      <Slider label="Looseness of the timing" value={loose} min={0} max={50} step={1} format={(v) => `${v}%`} onChange={setLoose} />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button small active={lexOn} onClick={() => setLexOn(!lexOn)} title="a word that comes back is said with the same takes, so words become recognisable">{lexOn ? 'words keep their takes' : 'every word freshly drawn'}</Button>
        <Button small onClick={() => { words.current.clear(); setMsg('the words are forgotten'); }}>Forget the words</Button>
      </div>
      {lexOn && <Slider label="Drift: chance a letter of a known word takes another take" value={drift} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setDrift} />}
      <Slider label="Blend: letters overlap, so a word runs together" value={blend} min={0} max={80} step={1} format={(v) => `${v}%`} onChange={setBlend} />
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
        {found && found.length > 0 && (
          <>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Each found sound, with the letter it will become. Click one to hear it; press x to throw out a breath, click or cough, and the letters after it move up.</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {found.map((g, i) => {
                const name = graphemes(letters)[i];
                return (
                  <span key={`${g.t0}-${i}`} style={{ display: 'inline-flex', border: `1px solid ${name ? 'var(--line-strong)' : 'var(--danger)'}`, fontSize: 11 }}>
                    <button onClick={() => void audition(g)} title={`${g.t0.toFixed(2)} s, ${Math.round((g.t1 - g.t0) * 1000)} ms`} style={{ background: 'none', color: name ? 'var(--accent)' : 'var(--danger)', border: 0, font: 'inherit', padding: '2px 6px', cursor: 'pointer' }}>
                      {name ?? '–'} {Math.round((g.t1 - g.t0) * 1000)}ms
                    </button>
                    <button onClick={() => { setFound(found.filter((_, k) => k !== i)); setCutMsg(null); }} title="throw this sound out" style={{ background: 'none', color: 'var(--fg-dim)', border: 0, borderLeft: '1px solid var(--line-strong)', font: 'inherit', padding: '2px 6px', cursor: 'pointer' }}>x</button>
                  </span>
                );
              })}
            </div>
          </>
        )}
        {cutMsg && <div style={{ color: 'var(--accent)', fontSize: 12 }}>{cutMsg}</div>}
      </div>
    </Panel>
  );
}
