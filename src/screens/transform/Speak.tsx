/**
 * Speak: record the sound of each letter, write a text, and the letters are put one after another to say the words.
 * Nothing else is involved: no banks, no Clatter, no effects. The letter sounds are ordinary library sounds named after the
 * letter (a, b, c… or sh, th, é…), so letters you already cut or recorded elsewhere are found too.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Recorder } from '../../audio/recorder';
import { Button, Panel, Slider } from '../../components/ui';
import { confirmDeleteSound, addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';

const BASE = 'abcdefghijklmnopqrstuvwxyz'.split('');
const EXTRA_KEY = 'unpoint.speak.extra';
const MINE = 'speak-letter';
/** "a", "a_2", "A take 3" all stand for the letter a */
const keyOf = (name: string) => {
  const n = name.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').trim();
  const m = n.match(/^([\p{L}\p{M}]+?)(?:[\s_\-.(]*(?:take\s*)?\d+\)?)?$/u);
  return m ? m[1] : n;
};
const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new (Intl as unknown as { Segmenter: new (l?: string, o?: object) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemes = (s: string) => (segmenter ? [...segmenter.segment(s)].map((x) => x.segment) : Array.from(s));

/** cuts the silence off both ends of a take, so a letter is just the letter, and levels it */
function tighten(buf: AudioBuffer): Float32Array[] | null {
  const sr = buf.sampleRate, n = buf.length;
  let peak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(d[i])); }
  if (peak < 0.004) return null;
  const thr = peak * 0.06;
  let a = n, b = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) if (Math.abs(d[i]) > thr) { if (i < a) a = i; break; }
    for (let i = n - 1; i >= 0; i--) if (Math.abs(d[i]) > thr) { if (i > b) b = i; break; }
  }
  if (b <= a) return null;
  const from = Math.max(0, a - Math.round(0.008 * sr)), to = Math.min(n, b + Math.round(0.06 * sr));
  const gain = 0.85 / peak;
  const fi = Math.min(Math.round(0.003 * sr), (to - from) >> 2), fo = Math.min(Math.round(0.02 * sr), (to - from) >> 2);
  return Array.from({ length: buf.numberOfChannels }, (_, c) => {
    const d = buf.getChannelData(c).slice(from, to);
    for (let k = 0; k < d.length; k++) d[k] *= gain;
    for (let k = 0; k < fi; k++) d[k] *= k / fi;
    for (let k = 0; k < fo; k++) d[d.length - 1 - k] *= k / fo;
    return d;
  });
}

const input: React.CSSProperties = { background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px', font: 'inherit', fontSize: 12, minWidth: 0 };
const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' };

export function SpeakView() {
  const sounds = useApp((s) => s.sounds);
  const [extra, setExtra] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(EXTRA_KEY) ?? '[]') as string[]; } catch { return []; } });
  const [newKey, setNewKey] = useState('');
  const [text, setText] = useState('hello, who is there?');
  const [speed, setSpeed] = useState(100);
  const [blend, setBlend] = useState(35);
  const [cap, setCap] = useState(400);
  const [gap, setGap] = useState(220);
  const [loop, setLoop] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [recKey, setRecKey] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [seq, setSeq] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [perLetter, setPerLetter] = useState(3);
  const [shuffle, setShuffle] = useState(true);
  const [off, setOff] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('unpoint.speak.off') ?? '[]') as string[]; } catch { return []; } });
  const stopRec = useRef<((cancel?: boolean) => void) | null>(null);
  const cancelSeq = useRef(false);
  const nodes = useRef<AudioBufferSourceNode[]>([]);
  const timers = useRef<number[]>([]);
  const round = useRef(new Map<string, string[]>());
  const lastTake = useRef(new Map<string, string>());
  const bufs = useRef(new Map<string, AudioBuffer>());
  const loopRef = useRef(loop);
  loopRef.current = loop;

  const keys = useMemo(() => [...BASE, ...extra], [extra]);
  /** every take of every letter (the bank), and the ones switched on, which are the ones used when saying */
  const bank = useMemo(() => {
    const m = new Map<string, string[]>();
    // only letters recorded here count: old cut or imported sounds that happen to be named like a letter would mix in wrong takes
    for (const s of sounds) { if (!s.tags.includes(MINE)) continue; const k = keyOf(s.name); if (keys.includes(k)) m.set(k, [...(m.get(k) ?? []), s.id]); }
    return m;
  }, [sounds, keys]);
  const takes = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const [k, ids] of bank) { const on = ids.filter((id) => !off.includes(id)); if (on.length) m.set(k, on); }
    return m;
  }, [bank, off]);
  const toggleTake = (id: string) => setOff((o) => { const n = o.includes(id) ? o.filter((x) => x !== id) : [...o, id]; try { localStorage.setItem('unpoint.speak.off', JSON.stringify(n)); } catch { /* not stored */ } return n; });

  // ---- hearing and recording a letter
  const stopAll = () => {
    nodes.current.forEach((n) => { try { n.stop(); } catch { /* ended */ } });
    nodes.current = [];
    timers.current.forEach((x) => window.clearTimeout(x));
    timers.current = [];
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    setPlaying(false);
  };
  useEffect(() => {
    cancelSeq.current = false; // a remount must not leave a stale 'cancelled' behind
    return () => { stopAll(); cancelSeq.current = true; stopRec.current?.(true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const bufferOf = async (id: string) => {
    const hit = bufs.current.get(id);
    if (hit) return hit;
    const b = await getBuffer(id);
    if (b) bufs.current.set(id, b);
    return b;
  };
  const nextTake = (k: string): string | null => {
    const l = takes.get(k);
    if (!l?.length) return null;
    if (l.length === 1) return l[0];
    if (!shuffle) { // random, never the same twice in a row
      const last = lastTake.current.get(k);
      const c = l.filter((x) => x !== last);
      const pick = c[Math.floor(Math.random() * c.length)];
      lastTake.current.set(k, pick);
      return pick;
    }
    // a shuffled round: every take is used once before any comes back
    let b = round.current.get(k);
    if (!b || !b.length) { b = [...l].sort(() => Math.random() - 0.5); if (b[b.length - 1] === lastTake.current.get(k)) b.unshift(b.pop()!); }
    const id = b.pop()!;
    round.current.set(k, b);
    lastTake.current.set(k, id);
    return l.includes(id) ? id : l[0];
  };
  const hear = async (k: string) => {
    const id = nextTake(k);
    if (!id) return;
    const b = await bufferOf(id);
    if (!b) return;
    const ctx = await engine.ensure();
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.connect(fxIn('speak', ctx));
    s.start();
  };

  /** records one sound. In auto mode it starts at your voice and stops when you finish; otherwise it stops when asked. */
  const recordOne = async (k: string, auto: boolean): Promise<'saved' | 'nothing' | 'cancelled'> => {
    const r = new Recorder();
    try { await r.start(); } catch (e) { setMsg({ t: `the microphone could not be opened: ${(e as Error).message}`, err: true }); return 'cancelled'; }
    setRecKey(k);
    let cancelled = false;
    await new Promise<void>((done) => {
      let floor = 0, polls = 0, spoke = false, last = 0;
      const t0 = performance.now();
      const finish = () => { window.clearInterval(iv); stopRec.current = null; done(); };
      stopRec.current = (c) => { cancelled = !!c; finish(); };
      const iv = window.setInterval(() => {
        const l = r.level();
        setLevel(l);
        if (!auto) return;
        const now = performance.now();
        if (polls < 14) { floor = Math.max(floor, l); polls++; return; } // the room, before you speak
        const thr = Math.max(0.03, floor * 3);
        if (l > thr) { spoke = true; last = now; }
        if (spoke && now - last > 450) finish();
        else if (!spoke && now - t0 > 9000) finish();
      }, 30);
    });
    const take = await r.stop();
    setRecKey(null); setLevel(0);
    if (cancelled) return 'cancelled';
    if (!take) { setMsg({ t: `nothing came in from the microphone for “${k}”: check that the browser is allowed to use it and that the right input is chosen in your system sound settings`, err: true }); return 'nothing'; }
    const buf = await decodeBlob(take.blob);
    const ch = tighten(buf);
    if (!ch) { setMsg({ t: `nothing was heard for “${k}”: check the microphone level and try again`, err: true }); return 'nothing'; }
    await addRendered({ channels: ch, sampleRate: buf.sampleRate, name: k, parents: [], tags: ['letter', MINE], recipe: [{ module: 'Letter recording', params: { letter: k } }] });
    return 'saved';
  };
  const recordLetter = async (k: string) => {
    if (recKey) { stopRec.current?.(false); return; }
    setMsg({ t: `recording “${k}”: say it, then press ■ (or the letter again)` });
    const r = await recordOne(k, false);
    if (r === 'saved') setMsg({ t: `“${k}” saved. Press the letter to hear it; record again for another take.` });
  };
  const recordMissing = async () => {
    const todo = keys.flatMap((k) => Array.from({ length: Math.max(0, perLetter - (bank.get(k)?.length ?? 0)) }, () => k));
    if (!todo.length) { setMsg({ t: `every letter already has ${perLetter} takes` }); return; }
    setSeq(true); cancelSeq.current = false;
    let n = 0;
    for (const k of todo) {
      if (cancelSeq.current) break;
      setMsg({ t: `get ready to say “${k}” (${n + 1} of ${todo.length}): ${(bank.get(k)?.length ?? 0) + todo.slice(0, n).filter((x) => x === k).length + 1}${' '}of ${perLetter} takes …` });
      await new Promise((r) => setTimeout(r, 900)); // time to stop, so the end of one letter is never taken for the next
      if (cancelSeq.current) break;
      setMsg({ t: `say “${k}” now (${n + 1} of ${todo.length}), then stay quiet for a moment` });
      const r = await recordOne(k, true);
      if (r === 'cancelled') break;
      if (r === 'saved') n++;
    }
    setSeq(false);
    setMsg({ t: cancelSeq.current ? `stopped after ${n} letters` : `${n} letters recorded` });
  };
  const stopSeq = () => { cancelSeq.current = true; stopRec.current?.(true); };

  const addKey = () => {
    const k = [...newKey.trim().toLowerCase()].slice(0, 3).join('');
    if (!k || keys.includes(k)) return;
    const next = [...extra, k];
    setExtra(next);
    try { localStorage.setItem(EXTRA_KEY, JSON.stringify(next)); } catch { /* not stored */ }
    setNewKey('');
  };
  const dropLast = (k: string) => {
    const l = takes.get(k);
    if (l?.length) confirmDeleteSound(l[l.length - 1]);
  };

  // ---- saying the text
  const pieces = (word: string): string[] => {
    const gs = graphemes(word), out: string[] = [];
    for (let i = 0; i < gs.length;) {
      let n = Math.min(3, gs.length - i);
      while (n > 1 && !takes.has(gs.slice(i, i + n).join('').toLowerCase())) n--;
      out.push(gs.slice(i, i + n).join('').toLowerCase());
      i += n;
    }
    return out;
  };
  const missing = useMemo(() => {
    const m = new Set<string>();
    for (const w of text.match(/[\p{L}\p{M}]+/gu) ?? []) for (const p of pieces(w)) if (!takes.has(p)) m.add(p);
    return [...m];
  }, [text, takes]); // eslint-disable-line react-hooks/exhaustive-deps

  const say = async () => {
    stopAll();
    if (!text.trim()) return;
    const ctx = await engine.ensure();
    const out = fxIn('speak', ctx);
    const sp = Math.max(0.1, speed / 100);
    // load what is needed before starting, so nothing stutters
    const need = new Set<string>();
    for (const w of text.match(/[\p{L}\p{M}]+/gu) ?? []) for (const p of pieces(w)) for (const id of takes.get(p) ?? []) need.add(id);
    await Promise.all([...need].map(bufferOf));
    setPlaying(true);
    const t00 = ctx.currentTime + 0.1;
    let t = t00;
    for (const tok of text.match(/[\p{L}\p{M}]+|\s+|[^\p{L}\p{M}\s]+/gu) ?? []) {
      if (/^[\p{L}\p{M}]/u.test(tok)) {
        const ps = pieces(tok);
        if (voiceOn && ps.some((p) => !takes.has(p)) && typeof speechSynthesis !== 'undefined') {
          const w = tok, at = Math.max(0, (t - ctx.currentTime) * 1000);
          timers.current.push(window.setTimeout(() => { const u = new SpeechSynthesisUtterance(w); u.rate = Math.min(4, sp); speechSynthesis.speak(u); }, at));
          t += Math.max(0.3, tok.length * 0.08) / sp;
          continue;
        }
        for (const p of ps) {
          const id = nextTake(p);
          const b = id ? bufs.current.get(id) : null;
          if (!b) continue;
          const dur = Math.min(b.duration, cap / 1000);
          const s = ctx.createBufferSource();
          s.buffer = b;
          const g = ctx.createGain();
          g.gain.setValueAtTime(1, t);
          g.gain.setValueAtTime(1, t + Math.max(0, dur - 0.02));
          g.gain.linearRampToValueAtTime(0, t + dur);
          s.connect(g).connect(out);
          s.start(t, 0, dur);
          nodes.current.push(s);
          t += Math.max(0.03, (dur * (1 - blend / 100)) / sp);
        }
      } else if (/^\s/.test(tok)) {
        t += ((tok.includes('\n') ? gap * 2.5 : gap) / 1000) / sp;
      } else {
        for (const ch of tok) {
          if (ch === ',' || ch === ';') t += (gap * 0.8) / 1000 / sp;
          else if (ch === ':') t += (gap * 1.5) / 1000 / sp;
          else if (ch === '.' || ch === '?' || ch === '!' || ch === '…') t += (gap * 2) / 1000 / sp;
        }
      }
    }
    timers.current.push(window.setTimeout(() => { if (loopRef.current) void say(); else setPlaying(false); }, Math.max(100, (t - ctx.currentTime) * 1000 + 400)));
  };

  const have = keys.filter((k) => takes.has(k)).length;
  return (
    <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto', height: '100%' }}>
      <div><Button small onClick={() => useApp.getState().setView('chain')}>← back to Transform</Button></div>
      <Panel title="Speak: your letters become words" aside={<span className="label">{have} of {keys.length} sounds recorded</span>}>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
          1. Give each letter a sound: press ● under a letter and say it (press ■ to finish), or press “Record the missing ones, one after another” and just say each letter when asked.
          Say the sound of the letter (“t”, not “tee”) if you want words rather than spelling. 2. Write a text below. 3. Press Say it.
        </span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {keys.map((k) => {
            const n = bank.get(k)?.length ?? 0;
            const rec = recKey === k;
            return (
              <div key={k} style={{ width: 62, border: `1px solid ${rec ? 'var(--danger)' : sel === k ? 'var(--accent)' : n ? 'var(--line-strong)' : 'var(--fg-dim)'}`, display: 'flex', flexDirection: 'column', alignItems: 'center', padding: 4, gap: 2, opacity: n || rec ? 1 : 0.7 }}>
                <button onClick={() => { setSel(k); void hear(k); }} disabled={!n} title={n ? 'hear one of its takes, and open its bank below' : 'not recorded yet'} style={{ background: 'none', border: 0, color: n ? 'var(--accent)' : 'var(--fg-dim)', font: 'inherit', fontSize: 20, cursor: n ? 'pointer' : 'default' }}>{k}</button>
                <span className="label" style={{ fontSize: 10 }}>{n ? `${n} take${n > 1 ? 's' : ''}` : 'none'}</span>
                <div style={{ display: 'flex', gap: 2 }}>
                  <button onClick={() => void recordLetter(k)} disabled={seq || (!!recKey && !rec)} title={rec ? 'stop and keep' : 'record this letter'} style={{ background: rec ? 'var(--danger)' : 'none', color: rec ? '#000' : 'var(--danger)', border: '1px solid var(--line-strong)', font: 'inherit', fontSize: 11, padding: '0 6px', cursor: 'pointer' }}>{rec ? '■' : '●'}</button>
                  {n > 0 && <button onClick={() => dropLast(k)} title="delete the last take" style={{ background: 'none', color: 'var(--fg-dim)', border: '1px solid var(--line-strong)', font: 'inherit', fontSize: 11, padding: '0 5px', cursor: 'pointer' }}>x</button>}
                </div>
                {rec && <div style={{ height: 3, width: '100%', background: '#222' }}><div style={{ height: 3, width: `${Math.min(100, level * 160)}%`, background: 'var(--danger)' }} /></div>}
              </div>
            );
          })}
        </div>
        <div style={row}>
          {seq ? <Button onClick={stopSeq}>■ Stop recording</Button> : <Button onClick={() => void recordMissing()} disabled={!!recKey}>● Record every letter, {perLetter} takes each, one after another</Button>}
          <span className="label">takes each</span>
          <input type="number" min={1} max={8} value={perLetter} onChange={(e) => setPerLetter(Math.max(1, Math.min(8, parseInt(e.target.value, 10) || 1)))} style={{ ...input, width: 52 }} aria-label="takes of each letter" />
          <Button small active={shuffle} onClick={() => setShuffle(!shuffle)} title="shuffled: every take of a letter is used once before any comes back. Random: any take, never the same twice in a row">{shuffle ? 'takes: shuffled rounds' : 'takes: random'}</Button>
          <input style={{ ...input, width: 70 }} value={newKey} onChange={(e) => setNewKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addKey(); }} placeholder="sh, é…" aria-label="another sound" title="add a sound that is not a single letter (sh, th, ch, é, ñ…)" />
          <Button small onClick={addKey} disabled={!newKey.trim()}>+ add a sound</Button>
        </div>
        {sel && (
          <div style={{ border: '1px solid var(--accent)', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={row}>
              <b style={{ fontSize: 18, color: 'var(--accent)' }}>{sel}</b>
              <span className="label">{bank.get(sel)?.length ?? 0} takes in its bank · {takes.get(sel)?.length ?? 0} switched on</span>
              <Button small onClick={() => void recordLetter(sel)} disabled={seq || (!!recKey && recKey !== sel)}>{recKey === sel ? '■ keep this take' : '● add another take'}</Button>
              <Button small onClick={() => setSel(null)}>close</Button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {(bank.get(sel) ?? []).map((id, i) => {
                const snd = sounds.find((x) => x.id === id);
                const on = !off.includes(id);
                return (
                  <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid var(--line-strong)', padding: '2px 6px', fontSize: 12, opacity: on ? 1 : 0.45 }}>
                    <input type="checkbox" checked={on} onChange={() => toggleTake(id)} title="use this take when saying" aria-label={`use take ${i + 1}`} />
                    <button onClick={async () => { const b = await bufferOf(id); const ctx = await engine.ensure(); if (!b) return; const src = ctx.createBufferSource(); src.buffer = b; src.connect(fxIn('speak', ctx)); src.start(); }} style={{ background: 'none', color: 'var(--accent)', border: 0, font: 'inherit', cursor: 'pointer' }}>▶ {i + 1} · {snd ? `${Math.round(snd.duration * 1000)} ms` : ''}</button>
                    <button onClick={() => confirmDeleteSound(id)} title="delete this take" style={{ background: 'none', color: 'var(--fg-dim)', border: 0, font: 'inherit', cursor: 'pointer' }}>x</button>
                  </span>
                );
              })}
            </div>
          </div>
        )}
        {msg && <div style={{ color: msg.err ? 'var(--danger)' : 'var(--accent)', fontSize: 12 }}>{msg.t}</div>}
      </Panel>
      <Panel title="Write and say">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} spellCheck={false} aria-label="text" style={{ ...input, width: '100%', fontSize: 14, resize: 'vertical' }} />
        <div style={row}>
          <Button primary active={playing} onClick={() => (playing ? stopAll() : void say())}>{playing ? '■ Stop' : '▶ Say it'}</Button>
          <Button small active={loop} onClick={() => setLoop(!loop)}>{loop ? 'looping' : 'say once'}</Button>
          <Button small active={voiceOn} onClick={() => setVoiceOn(!voiceOn)} title="a word with a letter you have not recorded is said by the browser's voice">{voiceOn ? 'browser voice fills in missing letters' : 'silent for missing letters'}</Button>
        </div>
        {missing.length > 0 && <div style={{ fontSize: 12, color: 'var(--fg-dim)' }}>{voiceOn ? 'said by the browser voice, because not recorded' : 'not recorded, so left out'}: {missing.join(' ')}</div>}
        <Slider label="Speed" value={speed} min={30} max={300} step={1} format={(v) => `×${(v / 100).toFixed(2)}`} onChange={setSpeed} />
        <Slider label="Blend: letters overlap so a word runs together" value={blend} min={0} max={80} step={1} format={(v) => `${v}%`} onChange={setBlend} />
        <Slider label="Longest a letter may last" value={cap} min={60} max={1500} step={10} format={(v) => `${v} ms`} onChange={setCap} />
        <Slider label="Pause between words" value={gap} min={20} max={900} step={10} format={(v) => `${v} ms`} onChange={setGap} />
      </Panel>
    </div>
  );
}
