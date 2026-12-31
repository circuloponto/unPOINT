/**
 * Learning: excerpts of reference works and of Clatter's own performances are rated and compared; each is measured over
 * time; a small model learns what the composer prefers; developments are kept as knowledge and translated into what
 * Clatter can do, with what it cannot do written down as a gap. Nothing here leaves the computer.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeBlob } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { fxIn } from '../../audio/fxChannel';
import { Button, Panel } from '../../components/ui';
import { store as db } from '../../lib/db';
import { BUILT_FROM_GAPS, REGISTRY, VARIANT_TEXT, capName, rankGaps, translateAll, unverified, variant, type VariantKind } from '../../lib/learn/capability';
import { ENC_VERSION, alike, embDev, embed, meanRow, project } from '../../lib/learn/encoder';
import { scoreOf, trainPref } from '../../lib/learn/prefer';
import { DEV_VERSION, develop, distance, groups, scaleOf, scaled, timeline, type Tendency } from '../../lib/learn/relate';
import { column, represent } from '../../lib/learn/represent';
import { useCorpus } from '../../state/corpus';
import { RATINGS, useLearn, type Kept } from '../../state/learn';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';
import { LearnLong } from './LearnLong';

const note = { textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 } as const;
const row = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } as const;
const STATUS = { direct: 'Clatter can do this', approximate: 'Clatter can come near this', gap: 'Clatter cannot do this yet' } as const;

/** tendencies shared by several excerpts: those at least half of them show, with their average confidence */
function shared(list: Tendency[][]): Tendency[] {
  const by = new Map<string, Tendency[]>();
  for (const l of list) for (const t of l) by.set(t.key, [...(by.get(t.key) ?? []), t]);
  return [...by.values()].filter((v) => v.length * 2 >= list.length).map((v) => ({ key: v[0].key, text: v[0].text, conf: v.reduce((s, t) => s + t.conf, 0) / list.length })).sort((a, b) => b.conf - a.conf);
}
const meanDev = (rows: number[][]) => rows[0].map((_, c) => rows.reduce((s, r) => s + r[c], 0) / rows.length);

export function LearnView() {
  const setView = useApp((s) => s.setView);
  const C = useCorpus();
  const Lr = useLearn();
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [pair, setPair] = useState<[string, string] | null>(null);
  const [found, setFound] = useState<string[][] | null>(null);
  const bufs = useRef(new Map<string, AudioBuffer>());
  const playing = useRef<AudioBufferSourceNode | null>(null);
  const cv = useRef<HTMLCanvasElement>(null);

  useEffect(() => { void C.load(); void Lr.load(); return () => stop(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const segs = C.segments;
  const workOf = (segId: string) => C.works.find((w) => w.id === segs.find((s) => s.id === segId)?.workId);
  const nameOf = (segId: string) => { const s = segs.find((x) => x.id === segId); const w = workOf(segId); return s ? `${s.label}${w ? ` · ${w.title || w.sourceFileName}` : ''}` : '(removed excerpt)'; };
  const item = (id: string) => Lr.items[id];
  const analysed = segs.filter((s) => item(s.id)?.dev && item(s.id)?.devVersion === DEV_VERSION);
  const hasEmb = (id: string) => item(id)?.emb?.version === ENC_VERSION;
  /** the encoder joins the numbers everything is compared on only once every measured excerpt has been encoded */
  const allEnc = analysed.length > 0 && analysed.every((s) => hasEmb(s.id));
  /** what an excerpt is compared on: its development, and with the encoder also how it moves in the encoder's space and what it is like as a whole */
  const featOf = (id: string): number[] => { const it = item(id)!; return allEnc && it.emb ? [...it.dev!, ...embDev(it.emb), ...project(meanRow(it.emb))] : it.dev!; };
  const scale = useMemo(() => (analysed.length ? scaleOf(analysed.map((s) => featOf(s.id))) : null), [Lr.items, segs]); // eslint-disable-line react-hooks/exhaustive-deps
  const sc = (id: string) => { const it = item(id); return Lr.model && it?.dev && it.devVersion === DEV_VERSION ? scoreOf(Lr.model, featOf(id)) : null; };

  const bufOf = async (workId: string) => {
    const hit = bufs.current.get(workId);
    if (hit) return hit;
    const blob = await db.loadRef(workId);
    if (!blob) throw new Error('the audio of this work is missing from the app');
    const b = await decodeBlob(blob);
    bufs.current.set(workId, b);
    return b;
  };
  const stop = () => { try { playing.current?.stop(); } catch { /* already stopped */ } playing.current = null; };
  const playSpan = async (workId: string, start: number, secs: number) => {
    stop();
    try {
      const b = await bufOf(workId);
      const ctx = await engine.ensure();
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.connect(fxIn('learn', ctx));
      src.start(0, Math.max(0, start), Math.max(0.05, secs));
      playing.current = src;
    } catch (e) { setMsg(e instanceof Error ? e.message : 'could not play it'); }
  };
  const play = async (segId: string) => {
    const s = segs.find((x) => x.id === segId);
    if (s) await playSpan(s.workId, s.startTime, s.endTime - s.startTime);
  };
  const analyse = async (segId: string, seg?: { workId: string; startTime: number; endTime: number }) => {
    const s = seg ?? segs.find((x) => x.id === segId);
    if (!s) return;
    const b = await bufOf(s.workId);
    const ch = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
    const rep = represent(ch, b.sampleRate, s.startTime, s.endTime);
    const d = develop(rep);
    Lr.setItem(segId, { rep, dev: d.dev, tendencies: d.tendencies, devVersion: DEV_VERSION });
  };
  const analyseAll = async () => {
    const todo = segs.filter((s) => !(item(s.id)?.dev && item(s.id)?.devVersion === DEV_VERSION));
    let bad = 0;
    for (let i = 0; i < todo.length; i++) {
      setBusy(`measuring ${i + 1} of ${todo.length}`);
      await new Promise((r) => setTimeout(r, 10));
      try { await analyse(todo[i].id); } catch { bad++; }
    }
    setBusy('');
    setMsg(`${todo.length - bad} excerpt${todo.length - bad === 1 ? '' : 's'} measured${bad ? `, ${bad} could not be read` : ''}`);
  };

  /** removes excerpts from Learning and the Corpus. A work made by Clatter goes with its last excerpt; a reference work always stays. */
  const removeExcerpts = (ids: string[]) => {
    if (!ids.length) return;
    stop();
    const gone = new Set(ids);
    if (sel && gone.has(sel)) setSel(null);
    if (pair && (gone.has(pair[0]) || gone.has(pair[1]))) setPair(null);
    const worksHit = new Set(segs.filter((s) => gone.has(s.id)).map((s) => s.workId));
    for (const id of ids) C.removeSegment(id);
    Lr.forget(ids);
    for (const wid of worksHit) {
      const w = C.works.find((x) => x.id === wid);
      if (w?.composer === 'Clatter (generated)' && !segs.some((s) => s.workId === wid && !gone.has(s.id))) { C.removeWork(wid); bufs.current.delete(wid); }
    }
    setMsg(`${ids.length} excerpt${ids.length === 1 ? '' : 's'} removed`);
  };
  const clearExcerpts = (which: 'generated' | 'all') => {
    const ids = segs.filter((s) => which === 'all' || item(s.id)?.origin === 'generated').map((s) => s.id);
    if (!ids.length) { setMsg('nothing to clear'); return; }
    if (window.confirm(which === 'all' ? `Remove all ${ids.length} excerpts, with their ratings and comparisons? Your reference works stay in the Corpus.` : `Remove the ${ids.length} excerpts made by Clatter, with their ratings and comparisons?`)) removeExcerpts(ids);
  };

  /** a stretch found in a whole work joins the excerpts, measured, so it can be rated and compared */
  const markExcerpt = async (workId: string, start: number, end: number, label: string) => {
    const seg = C.addSegment(workId, start, end);
    C.updateSegment(seg.id, { label });
    try { await analyse(seg.id, seg); setMsg(`"${label}" is in the excerpts, measured: rate it and compare it above`); } catch { setMsg(`"${label}" is in the excerpts, but could not be measured`); }
  };

  const encodeAll = async () => {
    const todo = segs.filter((s) => !hasEmb(s.id));
    if (!todo.length) { setMsg('every excerpt is encoded'); return; }
    let bad = 0;
    try {
      for (let i = 0; i < todo.length; i++) {
        try {
          const b = await bufOf(todo[i].workId);
          Lr.setItem(todo[i].id, { emb: await embed(b, todo[i].startTime, todo[i].endTime, setBusy, `excerpt ${i + 1} of ${todo.length}`) });
        } catch (e) { if (i === 0) throw e; bad++; }
      }
      setMsg(`${todo.length - bad} excerpt${todo.length - bad === 1 ? '' : 's'} encoded${bad ? `, ${bad} failed` : ''} · train the model again so it uses them`);
    } catch (e) { setMsg(`the encoder could not run: ${e instanceof Error ? e.message : String(e)} (the first time it needs a connection to download the model)`); }
    setBusy('');
  };

  /** the next two to compare: not compared before, and the pair the model is least able to tell apart */
  const nextPair = () => {
    const ids = analysed.map((s) => s.id);
    const done = new Set(Lr.pairs.map((p) => [p.a, p.b].sort().join('|')));
    let best: [string, string] | null = null, bestV = Infinity;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      if (done.has([ids[i], ids[j]].sort().join('|'))) continue;
      const a = sc(ids[i]), b = sc(ids[j]);
      const v = (a && b ? Math.abs(a.score - b.score) - a.unsure - b.unsure : 0) + Math.random() * 0.3;
      if (v < bestV) { bestV = v; best = Math.random() < 0.5 ? [ids[i], ids[j]] : [ids[j], ids[i]]; }
    }
    setPair(best);
    if (!best) setMsg(ids.length < 2 ? 'measure at least two excerpts first' : 'every pair has been compared');
  };
  const choose = (choice: 'a' | 'b' | 'both' | 'neither' | 'unsure') => {
    if (!pair) return;
    stop();
    Lr.addPair({ a: pair[0], b: pair[1], choice, at: Date.now() });
    nextPair();
  };
  const train = () => {
    const devs: Record<string, number[]> = {};
    for (const s of analysed) devs[s.id] = featOf(s.id);
    const m = trainPref(devs, Lr.pairs, Object.fromEntries(Object.entries(Lr.items).map(([k, v]) => [k, v.rating])), Lr.model?.version ?? 0);
    if (!m) { setMsg('nothing to learn from yet: compare some pairs, or mark some excerpts liked and some disliked'); return; }
    Lr.setModel(m);
    setMsg(`model ${m.version} trained on ${m.pairs} comparison${m.pairs === 1 ? '' : 's'}${m.held !== null ? ` · it guessed ${Math.round(m.held * 100)}% of comparisons it had not seen` : ' · too few comparisons to check it yet (6 are needed)'}`);
  };
  const discover = () => {
    if (!scale || analysed.length < 4) { setMsg('at least four measured excerpts are needed'); return; }
    const lab = groups(analysed.map((s) => scaled(featOf(s.id), scale)), Math.max(2, Math.min(6, Math.round(analysed.length / 3))));
    const out: string[][] = [];
    lab.forEach((g, i) => { (out[g] ??= []).push(analysed[i].id); });
    setFound(out.filter((g) => g && g.length > 1));
  };
  const keepFrom = (ids: string[], name: string) => {
    const its = ids.map(item).filter((x) => x?.dev);
    if (!its.length) return;
    Lr.keep({ name, examples: ids, dev: meanDev(its.map((x) => x!.dev!)), tendencies: shared(its.map((x) => x!.tendencies ?? [])), notes: '', analysisVersion: DEV_VERSION });
    setMsg(`kept as "${name}"`);
  };

  // the selected excerpt's curves: level, brightness, and where it changes
  const selItem = sel ? item(sel) : undefined;
  const selSeg = sel ? segs.find((x) => x.id === sel) : undefined;
  const moments = useMemo(() => (selItem?.rep ? timeline(selItem.rep) : []), [selItem?.rep]);
  /** between two Clatter performances, one from an experiment and one without: how often the one from an experiment was chosen */
  const guided = (() => {
    let won = 0, all = 0;
    for (const p of Lr.pairs) {
      const a = item(p.a), b = item(p.b);
      if (a?.origin !== 'generated' || b?.origin !== 'generated' || !!a.experimentOf === !!b.experimentOf || (p.choice !== 'a' && p.choice !== 'b')) continue;
      all++;
      if ((p.choice === 'a') === !!a.experimentOf) won++;
    }
    return { won, all };
  })();
  useEffect(() => {
    const c = cv.current;
    const rep = selItem?.rep;
    if (!c || !rep) return;
    const g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, c.width, c.height);
    const line = (vals: number[], color: string, max = 1) => {
      g.strokeStyle = color;
      g.beginPath();
      vals.forEach((v, i) => { const x = (i / Math.max(1, vals.length - 1)) * c.width; const y = c.height - 4 - (Math.min(max, v) / max) * (c.height - 8); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke();
    };
    line(column(rep, 0), '#e8e8e8');
    line(column(rep, 1), '#6fb7ff');
    const nov = develop(rep).novelty;
    line(nov, '#ff9a5a', Math.max(0.2, ...nov));
  }, [selItem?.rep]);
  const near = sel && scale && selItem?.dev ? analysed.filter((s) => s.id !== sel).map((s) => ({ id: s.id, d: distance(scaled(featOf(sel), scale), scaled(featOf(s.id), scale)) })).sort((a, b) => a.d - b.d).slice(0, 3) : [];

  const soundsLike = sel && selItem?.emb && hasEmb(sel) ? segs.filter((s) => s.id !== sel && hasEmb(s.id)).map((s) => ({ id: s.id, a: alike(selItem.emb!, item(s.id)!.emb!) })).sort((x, y) => y.a - x.a).slice(0, 3) : [];
  const tendLine = (t: Tendency[]) => (t.length ? t.slice(0, 3).map((x) => `${x.text} (${Math.round(x.conf * 100)}%)`).join(' · ') : 'no clear tendency measured');
  // what to listen to next among Clatter's own performances
  const gen = analysed.filter((s) => item(s.id)?.origin === 'generated');
  const scored = gen.map((s) => ({ id: s.id, ...(sc(s.id) ?? { score: 0, unsure: 0 }), far: scale ? Math.min(...gen.filter((o) => o.id !== s.id).map((o) => distance(scaled(featOf(s.id), scale), scaled(featOf(o.id), scale))), 9) : 0 }));
  const lists: [string, typeof scored][] = [
    ['the model expects you to like', [...scored].sort((a, b) => b.score - a.score).slice(0, 3)],
    ['the model cannot tell', [...scored].sort((a, b) => b.unsure - a.unsure).slice(0, 3)],
    ['unlike the other performances', [...scored].sort((a, b) => b.far - a.far).slice(0, 3)],
  ];

  const gaps = rankGaps(Lr.kept.map((k) => ({ name: k.name, keys: k.tendencies.map((t) => t.key), liked: k.examples.filter((id) => item(id)?.rating === 'liked' || item(id)?.rating === 'interesting').length })));

  const keptCard = (k: Kept) => {
    const tr = translateAll(k.tendencies.map((t) => t.key));
    const un = unverified(tr.uses);
    const tries = Object.entries(Lr.items).filter(([, v]) => v.experimentOf && Lr.experiments.find((e) => e.id === v.experimentOf)?.relId === k.id);
    const go = (kind: VariantKind) => {
      const v = variant(tr, kind, Lr.experiments.filter((e) => e.relId === k.id).map((e) => e.patch));
      if (!v) return;
      Lr.tryIt(k.id, kind === 'proposed' ? k.name : `${k.name} (${kind})`, v.patch, kind);
      setView('clatter');
    };
    const ref = k.examples.find((id) => analysed.some((s) => s.id === id));
    const rankOf = (id: string) => {
      if (!ref || !scale || !analysed.some((s) => s.id === id)) return null;
      const r0 = scaled(featOf(ref), scale);
      const order = analysed.filter((s) => s.id !== ref).map((s) => ({ id: s.id, d: distance(r0, scaled(featOf(s.id), scale)) })).sort((a, b) => a.d - b.d);
      return { place: order.findIndex((x) => x.id === id) + 1, of: order.length };
    };
    const report = [`Relationship: ${k.name}`, `Observed (measured, not how it was made): ${k.tendencies.map((t) => t.text).join('; ') || 'nothing clear'}`, `Status: ${STATUS[tr.status]}`, `Exists in Clatter: ${tr.uses.map(capName).join(', ') || 'nothing'}`, `Missing: ${tr.missing.join('; ') || 'nothing'}`, `By hand: ${tr.byHand.join('; ') || 'nothing'}`, `Experiment: ${tr.experiment}`, `Examples: ${k.examples.map(nameOf).join(' | ')}`].join('\n');
    return (
      <div key={k.id} style={{ border: '1px solid var(--line-strong)', padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={row}>
          <input value={k.name} onChange={(e) => Lr.updateKept(k.id, { name: e.target.value })} style={{ flex: 1, minWidth: 160, background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '6px 10px' }} />
          <span className="label" style={{ color: tr.status === 'gap' ? '#ff9a5a' : 'var(--fg)' }}>{STATUS[tr.status]}</span>
        </div>
        <span className="label" style={note}>Measured in its examples: {tendLine(k.tendencies)}</span>
        <span className="label" style={note}>Examples: {k.examples.map((id) => <Button key={id} small onClick={() => void play(id)}>▶ {nameOf(id)}</Button>)}{sel && !k.examples.includes(sel) && item(sel)?.dev && <Button small onClick={() => { const ids = [...k.examples, sel]; const its = ids.map(item).filter((x) => x?.dev); Lr.updateKept(k.id, { examples: ids, dev: meanDev(its.map((x) => x!.dev!)), tendencies: shared(its.map((x) => x!.tendencies ?? [])) }); }}>+ add the selected excerpt</Button>}</span>
        {tr.uses.length > 0 && <span className="label" style={note}>Would use: {tr.uses.map(capName).join(', ')}{un.length ? ` · not yet verified by listening: ${un.map(capName).join(', ')}` : ''}</span>}
        {tr.missing.length > 0 && <span className="label" style={{ ...note, color: '#ff9a5a' }}>Missing in Clatter: {tr.missing.join(' · ')}</span>}
        {tr.byHand.length > 0 && <span className="label" style={note}>By hand: {tr.byHand.join(' · ')}</span>}
        <span className="label" style={note}>Experiment: {tr.experiment}</span>
        {tries.length > 0 && <span className="label" style={note}>Performances kept from its experiments{ref ? ' (how near each came to the first example in how it develops, among all measured excerpts)' : ''}:</span>}
        {tries.map(([id, v]) => {
          const r = rankOf(id);
          const kind = Lr.experiments.find((e) => e.id === v.experimentOf)?.kind;
          return (
            <div key={id} style={row}>
              <Button small onClick={() => { setSel(id); void play(id); }}>▶ {nameOf(id)}{kind ? ` · ${kind}` : ''}{v.rating ? ` · ${v.rating}` : ''}</Button>
              {r && <span className="label" style={note}>{r.place} of {r.of} nearest</span>}
              {ref && <Button small onClick={() => { setPair([ref, id]); setMsg('the reference and this performance are in "Compare two"'); }}>compare with the reference</Button>}
            </div>
          );
        })}
        <textarea value={k.notes} onChange={(e) => Lr.updateKept(k.id, { notes: e.target.value })} placeholder="your notes on this relationship" rows={2} style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '6px 10px', fontFamily: 'inherit' }} />
        <div style={row}>
          {tr.patch && (['proposed', 'varied', 'unfamiliar'] as VariantKind[]).map((kind) => <Button key={kind} small primary={kind === 'proposed'} title={VARIANT_TEXT[kind]} onClick={() => go(kind)}>{kind === 'proposed' ? 'Try it in Clatter →' : kind === 'varied' ? 'a varied version →' : 'an unfamiliar version →'}</Button>)}
          <Button small onClick={() => { void navigator.clipboard?.writeText(report); setMsg('the report is on the clipboard'); }}>copy the report</Button>
          <Button small onClick={() => Lr.removeKept(k.id)}>remove</Button>
        </div>
      </div>
    );
  };

  return (
    <ScreenFrame
      title="Learning"
      subtitle="study · what you prefer, how passages develop, what Clatter can and cannot do"
      noLibrary
      main={
        <>
          <div style={row}>
            <Button small onClick={() => { stop(); setView('chain'); }}>← Chain</Button>
            <Button small onClick={() => setView('corpus')}>← Corpus: add reference works and mark excerpts</Button>
            <Button small onClick={() => setView('clatter')}>Clatter →</Button>
            <Button small primary disabled={!!busy} onClick={() => void analyseAll()}>Measure the excerpts</Button>
            <Button small primary disabled={!!busy} onClick={() => void encodeAll()} title="a pretrained audio encoder (CLAP) listens to each excerpt, five seconds at a time. The first time, the model (about 35 MB) is downloaded from huggingface.co and kept by the browser. The audio stays on this computer.">Encode with CLAP · {segs.filter((s) => hasEmb(s.id)).length} of {segs.length}</Button>
            <Button small onClick={stop}>■ stop</Button>
            <span className="label" style={note}>{busy || msg}</span>
          </div>
          <span className="label" style={note}>Everything here is computed and kept on this computer. The measurements describe what can be heard in an excerpt, never how it was made. The preference model learns your taste, not quality. Reference audio is never sent anywhere and never offered to Clatter as sound.</span>

          <Panel title={`Excerpts · ${segs.length} (${analysed.length} measured)`} aside={<span style={{ display: 'flex', gap: 6 }}><Button small disabled={!segs.some((s) => item(s.id)?.origin === 'generated')} onClick={() => clearExcerpts('generated')} title="removes every excerpt made by Clatter, with its audio; reference excerpts stay">clear Clatter's</Button><Button small disabled={!segs.length} onClick={() => clearExcerpts('all')} title="removes every excerpt; the reference works themselves stay in the Corpus">clear all</Button></span>}>
            {!segs.length && <span className="label" style={note}>No excerpts yet. In the Corpus, load a reference work and drag on its timeline to mark excerpts. In Clatter, "✚ to Learning" keeps the last 30 seconds of what it played.</span>}
            {segs.map((s) => {
              const it = item(s.id);
              const p = sc(s.id);
              return (
                <div key={s.id} style={{ ...row, borderTop: '1px solid var(--line)', padding: '6px 0', background: sel === s.id ? 'rgba(255,255,255,0.05)' : undefined }}>
                  <Button small onClick={() => { setSel(s.id); void play(s.id); }}>▶</Button>
                  <Button small onClick={() => removeExcerpts([s.id])} title="remove this excerpt (its rating and comparisons go with it)" aria-label="remove this excerpt">×</Button>
                  <span style={{ minWidth: 200, cursor: 'pointer' }} onClick={() => setSel(s.id)}>{nameOf(s.id)} <span className="label" style={note}>· {(s.endTime - s.startTime).toFixed(1)} s · {it?.origin === 'generated' ? 'Clatter' : 'reference'}</span></span>
                  {RATINGS.map(([r, text]) => <Button key={r} small active={it?.rating === r} onClick={() => Lr.setItem(s.id, { rating: it?.rating === r ? undefined : r })}>{text}</Button>)}
                  <span className="label" style={{ ...note, flex: 1, minWidth: 200 }}>{it?.tendencies ? tendLine(it.tendencies) : 'not measured'}{hasEmb(s.id) ? ' · encoded' : ''}{p ? ` · predicted ${p.score >= 0 ? '+' : ''}${p.score.toFixed(2)} ± ${p.unsure.toFixed(2)}` : ''}</span>
                </div>
              );
            })}
          </Panel>

          <Panel title={`Compare two · ${Lr.pairs.length} done`}>
            <span className="label" style={note}>Listen to both, then say which works better for you. This is what the model learns most from.</span>
            {pair ? (
              <>
                <div style={row}><Button onClick={() => void play(pair[0])}>▶ A</Button><span className="label" style={note}>{nameOf(pair[0])}</span></div>
                <div style={row}><Button onClick={() => void play(pair[1])}>▶ B</Button><span className="label" style={note}>{nameOf(pair[1])}</span></div>
                <div style={row}>
                  <Button small primary onClick={() => choose('a')}>A works better</Button>
                  <Button small primary onClick={() => choose('b')}>B works better</Button>
                  <Button small onClick={() => choose('both')}>both work</Button>
                  <Button small onClick={() => choose('neither')}>neither works</Button>
                  <Button small onClick={() => choose('unsure')}>not sure</Button>
                  <Button small onClick={nextPair}>another pair</Button>
                </div>
              </>
            ) : <Button small onClick={nextPair}>Give me a pair</Button>}
          </Panel>

          <Panel title="Preference model">
            <div style={row}>
              <Button small primary onClick={train}>Train on my comparisons and ratings</Button>
              {Lr.model && <Button small onClick={() => Lr.setModel(null)}>forget the model</Button>}
            </div>
            <span className="label" style={note}>{Lr.model ? `Model ${Lr.model.version}, trained ${new Date(Lr.model.trainedAt).toLocaleString()} on ${Lr.model.pairs} comparison${Lr.model.pairs === 1 ? '' : 's'}. ${Lr.model.held !== null ? `It guessed ${Math.round(Lr.model.held * 100)}% of the comparisons it was not shown (50% is chance).` : 'Too few decided comparisons to check it (6 are needed).'}` : 'No model yet.'} A small ranking model: it weighs the measured development of an excerpt to predict which of two you would prefer. "±" is how much it disagrees with itself. It is optional and changes nothing in Clatter. {allEnc ? 'It uses the measurements and the encoder.' : 'It uses the measurements only: once every measured excerpt is encoded with CLAP, the encoder joins in (train again then).'}</span>
            <span className="label" style={note}>{guided.all ? `Experiments against plain playing: in ${guided.all} comparison${guided.all === 1 ? '' : 's'} between a performance from an experiment and one without, you chose the one from an experiment ${guided.won} time${guided.won === 1 ? '' : 's'}.` : 'To test whether the experiments help: keep some performances from experiments and some from plain playing ("✚ to Learning"), and compare them here. The count will show.'}</span>
            {gen.length > 1 && lists.map(([title, l]) => <div key={title} style={row}><span className="label" style={note}>Clatter performances {title}:</span>{l.map((x) => <Button key={x.id} small onClick={() => { setSel(x.id); void play(x.id); }}>▶ {nameOf(x.id)}</Button>)}</div>)}
          </Panel>

          <Panel title="The selected excerpt">
            {!sel || !selItem?.rep ? <span className="label" style={note}>Select a measured excerpt above.</span> : (
              <>
                <canvas ref={cv} width={900} height={120} style={{ width: '100%', height: 120, background: '#000', border: '1px solid var(--line)' }} />
                <span className="label" style={note}>white: level · blue: brightness · orange: how much it changes from moment to moment</span>
                {(selItem.tendencies ?? []).map((t) => <span key={t.key} className="label" style={note}>{Math.round(t.conf * 100)}% · {t.text}{t.at !== undefined ? ` (at ${t.at.toFixed(1)} s)` : ''}</span>)}
                {!(selItem.tendencies ?? []).length && <span className="label" style={note}>No clear tendency was measured. That does not mean nothing happens in it: the measurements are coarse.</span>}
                {moments.length > 0 && <span className="label" style={note}>What happens when (read from the mixed sound: it says that something enters, leaves or changes, not which layer did):</span>}
                {moments.map((m) => <div key={m.at} style={row}><Button small onClick={() => selSeg && void playSpan(selSeg.workId, selSeg.startTime + Math.max(0, m.at - 1.5), 8)}>▶ {m.at.toFixed(1)} s</Button><span className="label" style={note}>{m.text} ({Math.round(m.conf * 100)}%)</span></div>)}
                {selItem.made && <div style={row}><span className="label" style={note}>Made by Clatter ({selItem.made.generator}) · {selItem.made.events.length} sound{selItem.made.events.length === 1 ? '' : 's'} in it · preference model at the time: {selItem.made.model ?? 'none'} · {selItem.made.seed}</span><Button small onClick={() => { void navigator.clipboard?.writeText(JSON.stringify({ made: selItem.made, settings: selItem.settings }, null, 1)); setMsg('how it was made is on the clipboard (the sounds played, with times, paths and chains, and every setting)'); }}>copy how it was made</Button></div>}
                {soundsLike.length > 0 && <div style={row}><span className="label" style={note}>Sounds most like (to the encoder):</span>{soundsLike.map((x) => <Button key={x.id} small onClick={() => void play(x.id)}>▶ {nameOf(x.id)} · {Math.round(x.a * 100)}%</Button>)}</div>}
                {near.length > 0 && <div style={row}><span className="label" style={note}>Develops most like:</span>{near.map((x) => <Button key={x.id} small onClick={() => void play(x.id)}>▶ {nameOf(x.id)}</Button>)}</div>}
                <div style={row}>
                  <Button small primary onClick={() => keepFrom([sel], `relationship from ${nameOf(sel)}`)}>Keep its development as a relationship</Button>
                  <span className="label" style={note}>{STATUS[translateAll((selItem.tendencies ?? []).map((t) => t.key)).status]}</span>
                </div>
              </>
            )}
          </Panel>

          <Panel title={`Relationships kept · ${Lr.kept.length}`}>
            <span className="label" style={note}>A kept relationship stays here whether or not Clatter can produce it. For each one the translator says what Clatter has for it, what is missing, and proposes an experiment. "Try it in Clatter" changes only the settings the experiment names; undo is in Clatter.</span>
            {Lr.kept.map(keptCard)}
          </Panel>

          <Panel title="Gaps · what to build next">
            <span className="label" style={note}>What your kept relationships still need that Clatter does not have, the most worth building first: needed by more relationships, by ones whose examples you like or find interesting, and smaller to build. Each has a proposal and a listening test. Nothing here is built automatically.</span>
            {!gaps.length && <span className="label" style={note}>{Lr.kept.length ? 'None of your kept relationships needs something Clatter lacks.' : 'Keep some relationships first.'}</span>}
            {gaps.map((g, i) => (
              <div key={g.missing} style={{ borderTop: '1px solid var(--line)', padding: '6px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="label" style={{ ...note, color: '#ff9a5a' }}>{i + 1}. {g.missing}</span>
                <span className="label" style={note}>Needed by {g.needs.length} relationship{g.needs.length === 1 ? '' : 's'}: {g.needs.join(' · ')}{g.liked ? ` · ${g.liked} of their examples liked or interesting` : ''} · size of the work: {g.proposal.effort}</span>
                <span className="label" style={note}>Proposal: {g.proposal.idea}</span>
                <span className="label" style={note}>Listening test: {g.proposal.test}</span>
              </div>
            ))}
            {gaps.length > 0 && <div style={row}><Button small onClick={() => { void navigator.clipboard?.writeText(gaps.map((g, i) => `${i + 1}. ${g.missing}\nNeeded by: ${g.needs.join(' | ')}\nSize: ${g.proposal.effort}\nProposal: ${g.proposal.idea}\nTest: ${g.proposal.test}`).join('\n\n')); setMsg('the gap report is on the clipboard'); }}>copy the gap report</Button></div>}
            {BUILT_FROM_GAPS.map((b) => {
              const serves = Lr.kept.filter((k) => k.tendencies.some((t) => b.serves.includes(t.key)));
              return <span key={b.cap} className="label" style={note}>Built from these gaps: {capName(b.cap)} (in Clatter: {b.where}){serves.length ? ` · it now serves: ${serves.map((k) => k.name).join(' · ')}` : ''}. To judge it, play the same experiment with it on and off.</span>;
            })}
          </Panel>

          <Panel title="Find excerpts that develop alike">
            <div style={row}><Button small onClick={discover}>Group the measured excerpts</Button><span className="label" style={note}>Groups are found from the measurements alone; check them by ear before keeping one.</span></div>
            {found?.map((g, i) => (
              <div key={i} style={{ ...row, borderTop: '1px solid var(--line)', padding: '6px 0' }}>
                <span className="label" style={note}>group {i + 1}: {tendLine(shared(g.map((id) => item(id)?.tendencies ?? [])))}</span>
                {g.map((id) => <Button key={id} small onClick={() => void play(id)}>▶ {nameOf(id)}</Button>)}
                <Button small primary onClick={() => keepFrom(g, `group ${i + 1}`)}>keep as a relationship</Button>
              </div>
            ))}
          </Panel>

          <LearnLong bufOf={bufOf} playSpan={playSpan} busy={busy} setBusy={setBusy} setMsg={setMsg} markExcerpt={markExcerpt} />

          <Panel title="What Clatter can do (the registry the translator reads)">
            {REGISTRY.map((c) => <span key={c.id} className="label" style={note}>{c.name}: {c.does} · <span style={{ color: c.state === 'in use' ? 'var(--fg)' : '#ff9a5a' }}>{c.state}</span></span>)}
          </Panel>
        </>
      }
    />
  );
}
