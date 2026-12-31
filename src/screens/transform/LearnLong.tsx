/**
 * Learning, long form: a whole work is read from start to end. Its sections, and what happens across them, are listed
 * as findings that the composer checks by ear ("I hear it" / "I don't"). A stretch can be marked as an excerpt so it is
 * rated and compared like the short ones, and the work's shape can be handed to Clatter as a form.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Panel } from '../../components/ui';
import { KIND_NAMES, LONG_MAX, LONG_VERSION, clock, formFrom, longform, representWhole, type Finding, type FindingKind } from '../../lib/learn/longform';
import { useCorpus, type Work } from '../../state/corpus';
import { useLearn } from '../../state/learn';
import { useApp } from '../../state/store';

const note = { textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 } as const;
const row = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } as const;

export function LearnLong({ bufOf, playSpan, busy, setBusy, setMsg, markExcerpt }: {
  bufOf: (workId: string) => Promise<AudioBuffer>;
  playSpan: (workId: string, start: number, secs: number) => Promise<void>;
  busy: string;
  setBusy: (s: string) => void;
  setMsg: (s: string) => void;
  /** adds a stretch of the work to the excerpts and measures it */
  markExcerpt: (workId: string, start: number, end: number, label: string) => Promise<void>;
}) {
  const setView = useApp((s) => s.setView);
  const works = useCorpus((s) => s.works);
  const Lr = useLearn();
  const [open, setOpen] = useState<string | null>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const long = works.filter((w) => w.duration >= 45);
  const titleOf = (w: Work) => w.title || w.sourceFileName || 'untitled';
  const cur = open ? Lr.long[open] : undefined;
  const lf = cur?.lf;

  const read = async (w: Work) => {
    try {
      setBusy('opening the work');
      const b = await bufOf(w.id);
      const ch = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
      const rep = await representWhole(ch, b.sampleRate, setBusy);
      const out = longform(rep, b.duration);
      Lr.setLong(w.id, out);
      setOpen(w.id);
      setMsg(`"${titleOf(w)}" read: ${out.sections.length} section${out.sections.length === 1 ? '' : 's'}, ${out.findings.length} findings to check by ear`);
    } catch (e) { setMsg(`the work could not be read: ${e instanceof Error ? e.message : String(e)}`); }
    setBusy('');
  };

  useEffect(() => {
    const c = cv.current;
    if (!c || !lf) return;
    const g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, c.width, c.height);
    const line = (vals: number[], color: string) => {
      const max = Math.max(0.05, ...vals);
      g.strokeStyle = color;
      g.beginPath();
      vals.forEach((v, i) => { const x = (i / Math.max(1, vals.length - 1)) * c.width; const y = c.height - 4 - (v / max) * (c.height - 22); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke();
    };
    line(lf.curves.attacks, '#ff9a5a');
    line(lf.curves.bright, '#6fb7ff');
    line(lf.curves.level, '#e8e8e8');
    g.fillStyle = '#9a9a9a';
    g.font = '11px sans-serif';
    lf.sections.forEach((s, i) => {
      const x = (s.start / Math.max(1, lf.secs)) * c.width;
      g.fillRect(x, 0, 1, c.height);
      g.fillText(String(i + 1), x + 3, 11);
    });
  }, [lf]);

  const heard = cur?.heard ?? {};
  const checked = lf ? lf.findings.filter((f) => f.id in heard) : [];
  const yes = checked.filter((f) => heard[f.id]).length;
  const byKind = lf ? (Object.keys(KIND_NAMES) as FindingKind[]).map((k) => { const of = checked.filter((f) => f.kind === k); return of.length ? `${KIND_NAMES[k]} ${of.filter((f) => heard[f.id]).length} of ${of.length}` : ''; }).filter(Boolean).join(' · ') : '';

  const findingRow = (f: Finding) => (
    <div key={f.id} style={{ ...row, borderTop: '1px solid var(--line)', padding: '6px 0' }}>
      <Button small onClick={() => void playSpan(open!, f.kind === 'structure' ? 0 : f.at, f.kind === 'structure' ? 30 : Math.min(60, Math.max(12, f.to - f.at)))}>▶</Button>
      <span className="label" style={{ ...note, flex: 1, minWidth: 240, color: 'var(--fg)' }}><span style={{ opacity: 0.6 }}>{KIND_NAMES[f.kind]} · </span>{f.text}</span>
      <Button small active={heard[f.id] === true} onClick={() => Lr.hear(open!, f.id, heard[f.id] === true ? null : true)}>I hear it</Button>
      <Button small active={heard[f.id] === false} onClick={() => Lr.hear(open!, f.id, heard[f.id] === false ? null : false)}>I don't</Button>
      {f.kind !== 'structure' && f.to - f.at >= 8 && <Button small disabled={!!busy} onClick={() => void markExcerpt(open!, f.at, Math.min(f.to, f.at + 180), `${KIND_NAMES[f.kind]} at ${clock(f.at)}`)} title="adds this stretch (at most three minutes of it) to the excerpts, so it can be rated and compared">mark as an excerpt</Button>}
    </div>
  );

  return (
    <Panel title={`Whole works · long form (${long.length})`}>
      <span className="label" style={note}>A whole work is read from start to end (up to {LONG_MAX / 60} minutes): where its sound changes most becomes a section boundary, and what happens across the sections is listed. Each line is a measurement to check by ear, not a fact about how the work was composed. Your answers are the test of this reading.</span>
      {!long.length && <span className="label" style={note}>No work of 45 seconds or more in the Corpus yet.</span>}
      {long.map((w) => {
        const has = Lr.long[w.id]?.lf.version === LONG_VERSION;
        return (
          <div key={w.id} style={{ ...row, borderTop: '1px solid var(--line)', padding: '6px 0', background: open === w.id ? 'rgba(255,255,255,0.05)' : undefined }}>
            <span style={{ minWidth: 220, cursor: has ? 'pointer' : undefined }} onClick={() => has && setOpen(w.id)}>{titleOf(w)} <span className="label" style={note}>· {clock(w.duration)}{has ? ` · ${Lr.long[w.id].lf.sections.length} sections` : ''}</span></span>
            <Button small primary={!has} disabled={!!busy} onClick={() => void read(w)}>{has ? 'read again' : 'Read the whole work'}</Button>
            {has && <Button small active={open === w.id} onClick={() => setOpen(open === w.id ? null : w.id)}>{open === w.id ? 'close' : 'show'}</Button>}
          </div>
        );
      })}
      {open && lf && (
        <>
          <canvas ref={cv} width={1200} height={140} style={{ width: '100%', height: 140, background: '#000', border: '1px solid var(--line)', cursor: 'pointer' }} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); void playSpan(open, ((e.clientX - r.left) / Math.max(1, r.width)) * lf.secs, 20); }} />
          <span className="label" style={note}>white: level · blue: brightness · orange: attacks · the numbered lines are the section boundaries · click anywhere to hear 20 seconds from there{lf.cutShort ? ` · only the first ${LONG_MAX / 60} minutes were read` : ''}</span>
          <div style={row}>
            {lf.sections.map((s, i) => <Button key={i} small onClick={() => void playSpan(open, s.start, Math.min(30, s.end - s.start))} title={s.shows.map((t) => t.text).join(' · ') || 'no clear tendency inside it'}>▶ {i + 1} · {clock(s.start)}</Button>)}
          </div>
          {lf.findings.map(findingRow)}
          <span className="label" style={{ ...note, color: 'var(--fg)' }}>{checked.length ? `Checked by ear: ${checked.length} of ${lf.findings.length} findings · ${yes} heard, ${checked.length - yes} not heard${byKind ? ` · heard by kind: ${byKind}` : ''}` : `None of the ${lf.findings.length} findings has been checked by ear yet.`}</span>
          <div style={row}>
            <Button small primary onClick={() => { Lr.tryIt(`long:${open}`, `shape of ${titleOf(works.find((w) => w.id === open)!)}`, { form: formFrom(lf) }); setView('clatter'); }} title="Clatter's Form gets this work's sections and lengths, with curves that follow its measured density, level, noisiness, width and restlessness. In Clatter press 'Apply experiment', then start the Form in its panel.">Make a Clatter form with this shape →</Button>
            <span className="label" style={note}>It copies the shape over time, not the sound. In Clatter: "Apply experiment", then start the Form in its own panel.</span>
          </div>
        </>
      )}
    </Panel>
  );
}
