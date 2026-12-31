/**
 * Corpus Observatory, phase 1: reference works and manual segments. A work is a recording kept for study; it is
 * stored apart from the playable library and is never exported or offered to Clatter as sound. On the timeline the
 * composer marks time ranges (segments), moves their edges, and writes down what they hear.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useRef, useState } from 'react';
import { decodeBlob } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Button, Panel, Select } from '../../components/ui';
import { store as db } from '../../lib/db';
import { ANNOTATION_FIELDS, useCorpus, type AnalysisStatus, type LicenceStatus, type Work } from '../../state/corpus';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const W = 1000;
const H = 220;
const RULER = 18;
const AUDIO = /\.(wav|aif|aiff|aifc|mp3|flac|ogg|m4a|aac|opus)$/i;
const LICENCES: LicenceStatus[] = ['unknown', 'owned', 'licensed', 'permission', 'reference-only'];
const STATUSES: AnalysisStatus[] = ['awaiting', 'partial', 'full'];

const clock = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};

export function CorpusView() {
  const setView = useApp((s) => s.setView);
  const C = useCorpus();
  const work = C.works.find((w) => w.id === C.selectedWork) ?? null;
  const segs = C.segments.filter((s) => s.workId === work?.id).sort((a, b) => a.startTime - b.startTime);
  const seg = segs.find((s) => s.id === C.selectedSegment) ?? null;

  const [buf, setBuf] = useState<AudioBuffer | null>(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [view, setViewWin] = useState({ start: 0, dur: 10 });
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [, setRedraw] = useState(0);
  const cv = useRef<HTMLCanvasElement>(null);
  const R = useRef({ view, segs, selected: C.selectedSegment, pos, buf, drag: null as null | { mode: 'new' | 'L' | 'R'; id?: string; anchor: number; cur: number; moved: boolean; x0: number } });
  R.current.view = view; R.current.segs = segs; R.current.selected = C.selectedSegment; R.current.pos = pos; R.current.buf = buf;
  const play = useRef<{ src: AudioBufferSourceNode; t0: number; from: number; to: number; loop: boolean } | null>(null);
  const raf = useRef<number | null>(null);

  useEffect(() => { void C.load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the selected work's audio is decoded when it is opened, and dropped when another is
  useEffect(() => {
    stop();
    setBuf(null);
    if (!work) return;
    let live = true;
    setLoading(true);
    void db.loadRef(work.id).then(async (b) => {
      if (!b) { if (live) { setLoading(false); setMsg({ text: 'the audio of this work is missing from the app', error: true }); } return; }
      const d = await decodeBlob(b);
      if (!live) return;
      setBuf(d);
      setViewWin({ start: 0, dur: Math.min(d.duration, 30) });
      setPos(0);
      setLoading(false);
    });
    return () => { live = false; };
  }, [work?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- playback
  function stop() {
    const p = play.current;
    play.current = null;
    if (p) { try { p.src.stop(); } catch { /* already stopped */ } p.src.disconnect(); }
    if (raf.current != null) { cancelAnimationFrame(raf.current); raf.current = null; }
    setPlaying(false);
  }
  const start = async (from: number, to: number, lp: boolean) => {
    const b = R.current.buf;
    if (!b) return;
    stop();
    const ctx = await engine.ensure();
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createBufferSource();
    src.buffer = b;
    const f = Math.max(0, Math.min(from, b.duration - 0.01));
    const t = Math.max(f + 0.01, Math.min(to, b.duration));
    if (lp) { src.loop = true; src.loopStart = f; src.loopEnd = t; src.start(0, f); }
    else src.start(0, f, t - f);
    src.connect(fxIn('corpus', ctx));
    play.current = { src, t0: ctx.currentTime, from: f, to: t, loop: lp };
    setPlaying(true);
    const tick = () => {
      const p = play.current;
      if (!p) return;
      let x = p.from + (ctx.currentTime - p.t0);
      if (p.loop) x = p.from + (((ctx.currentTime - p.t0) % (p.to - p.from)) + (p.to - p.from)) % (p.to - p.from);
      else if (x >= p.to) { stop(); setPos(p.to); return; }
      setPos(x);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  const toggle = () => {
    if (playing) { stop(); return; }
    if (seg) void start(seg.startTime, seg.endTime, loop);
    else void start(pos, buf?.duration ?? 0, false);
  };

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key === ' ') { e.preventDefault(); toggle(); }
      else if (e.key === 'Escape') stop();
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  });

  // ---- timeline
  const xOf = (t: number) => ((t - R.current.view.start) / R.current.view.dur) * W;
  const tOf = (x: number) => R.current.view.start + (x / W) * R.current.view.dur;

  useEffect(() => {
    const c = cv.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const { view: v, segs: ss, selected, buf: b, drag } = R.current;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    // ruler
    g.font = '10px "IBM Plex Mono", monospace';
    const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600];
    const step = steps.find((s) => (s / v.dur) * W >= 70) ?? 600;
    g.fillStyle = '#666';
    g.strokeStyle = '#222';
    for (let t = Math.ceil(v.start / step) * step; t < v.start + v.dur; t += step) {
      const x = xOf(t);
      g.beginPath(); g.moveTo(x + 0.5, RULER - 4); g.lineTo(x + 0.5, H); g.stroke();
      g.fillText(clock(t), x + 3, 11);
    }
    if (b) {
      const mid = RULER + (H - RULER) / 2;
      const amp = (H - RULER) / 2 - 4;
      const sr = b.sampleRate;
      const chans = [b.getChannelData(0), b.getChannelData(b.numberOfChannels > 1 ? 1 : 0)];
      g.fillStyle = '#00ff9c';
      const spp = (v.dur * sr) / W;
      const stride = Math.max(1, Math.floor(spp / 40));
      for (let x = 0; x < W; x++) {
        const a = Math.floor((v.start * sr) + x * spp);
        const e = Math.min(b.length, Math.floor(a + spp));
        if (a >= b.length) break;
        let lo = 0, hi = 0;
        for (const ch of chans) for (let i = a; i < e; i += stride) { const s = ch[i]; if (s < lo) lo = s; else if (s > hi) hi = s; }
        g.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
      }
    }
    // segments
    for (const s of ss) {
      const x1 = xOf(s.startTime), x2 = xOf(s.endTime);
      if (x2 < 0 || x1 > W) continue;
      const on = s.id === selected;
      g.fillStyle = on ? 'rgba(255,255,255,0.16)' : 'rgba(255,176,46,0.12)';
      g.fillRect(x1, RULER, x2 - x1, H - RULER);
      g.fillStyle = on ? '#fff' : '#ffb02e';
      g.fillRect(x1, RULER, 2, H - RULER);
      g.fillRect(x2 - 2, RULER, 2, H - RULER);
      g.fillText(s.label.slice(0, Math.max(3, Math.floor((x2 - x1) / 7))), x1 + 5, H - 6);
    }
    if (drag && drag.mode === 'new' && drag.moved) {
      const x1 = xOf(Math.min(drag.anchor, drag.cur)), x2 = xOf(Math.max(drag.anchor, drag.cur));
      g.strokeStyle = '#fff';
      g.strokeRect(x1 + 0.5, RULER + 0.5, x2 - x1, H - RULER - 1);
    }
    const px = xOf(R.current.pos);
    if (px >= 0 && px <= W) { g.fillStyle = '#fff'; g.fillRect(px, RULER, 1, H - RULER); }
  });

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!buf) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    const t = tOf(x);
    e.currentTarget.setPointerCapture(e.pointerId);
    for (const s of segs) {
      if (Math.abs(xOf(s.startTime) - x) < 7) { R.current.drag = { mode: 'L', id: s.id, anchor: t, cur: t, moved: false, x0: x }; C.selectSegment(s.id); return; }
      if (Math.abs(xOf(s.endTime) - x) < 7) { R.current.drag = { mode: 'R', id: s.id, anchor: t, cur: t, moved: false, x0: x }; C.selectSegment(s.id); return; }
    }
    const inside = segs.find((s) => t >= s.startTime && t <= s.endTime);
    if (inside) C.selectSegment(inside.id); else C.selectSegment(null);
    R.current.drag = { mode: 'new', anchor: t, cur: t, moved: false, x0: x };
    if (!playing) setPos(Math.max(0, Math.min(buf.duration, t)));
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = R.current.drag;
    if (!d || !buf) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    const t = Math.max(0, Math.min(buf.duration, tOf(x)));
    d.cur = t;
    if (Math.abs(x - d.x0) > 3) d.moved = true;
    if (d.mode === 'L' && d.id) { const s = segs.find((q) => q.id === d.id); if (s) C.updateSegment(s.id, { startTime: Math.min(t, s.endTime - 0.01) }); }
    else if (d.mode === 'R' && d.id) { const s = segs.find((q) => q.id === d.id); if (s) C.updateSegment(s.id, { endTime: Math.max(t, s.startTime + 0.01) }); }
    else setRedraw((n) => n + 1); // redraw the rubber band
  };
  const onUp = () => {
    const d = R.current.drag;
    R.current.drag = null;
    if (d && d.mode === 'new' && d.moved && work && Math.abs(d.cur - d.anchor) > 0.02) C.addSegment(work.id, d.anchor, d.cur);
    else setRedraw((n) => n + 1);
  };

  // wheel: zoom around the pointer; sideways scroll pans
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const on = (e: WheelEvent) => {
      const b = R.current.buf;
      if (!b) return;
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width;
      setViewWin((v) => {
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
          const d = (e.deltaX || e.deltaY) / r.width * v.dur;
          return { ...v, start: Math.max(0, Math.min(b.duration - v.dur, v.start + d)) };
        }
        const dur = Math.max(0.02, Math.min(b.duration, v.dur * Math.exp(e.deltaY * 0.0015)));
        const at = v.start + fx * v.dur;
        return { dur, start: Math.max(0, Math.min(b.duration - dur, at - fx * dur)) };
      });
    };
    c.addEventListener('wheel', on, { passive: false });
    return () => c.removeEventListener('wheel', on);
  }, [work?.id]);

  // ---- adding works
  const addFiles = async (files: File[]) => {
    const list = files.filter((f) => AUDIO.test(f.name));
    if (!list.length) { setMsg({ text: 'no audio files found', error: true }); return; }
    for (const f of list) {
      try {
        const d = await decodeBlob(f);
        await C.addWork(f, {
          title: f.name.replace(/\.[^.]+$/, ''), composer: '', duration: d.duration, channelCount: d.numberOfChannels, sampleRate: d.sampleRate,
          licenceStatus: 'unknown', sourceNotes: '', sourceFileName: f.name, sourceFormat: f.type || f.name.split('.').pop() || 'audio',
        });
      } catch { setMsg({ text: `${f.name} could not be read`, error: true }); }
    }
    setMsg({ text: `${list.length} work${list.length > 1 ? 's' : ''} added for study (kept apart from the sound library)` });
  };

  const upW = (p: Partial<Work>) => work && C.updateWork(work.id, p);
  const row: React.CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' };
  const lab: React.CSSProperties = { width: 88, flexShrink: 0 };
  const area: React.CSSProperties = { background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', font: 'inherit', fontSize: 12, padding: 4, width: '100%', minHeight: 40, resize: 'vertical' };

  return (
    <ScreenFrame
      title="Corpus Observatory"
      subtitle="study · reference works, segments, notes"
      noLibrary
      main={
        <>
          <div style={row}>
            <Button onClick={() => { stop(); setView('chain'); }}>← Chain</Button>
            <Button onClick={() => { stop(); setView('study'); }}>Object Study →</Button>
            <Button primary onClick={() => { stop(); setView('learn'); }}>Learning →</Button>
            <label className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer' }}>
              + add reference works
              <input type="file" multiple accept="audio/*,.aif,.aiff,.aifc" style={{ display: 'none' }} onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
            </label>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>or drop files on the list below</span>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}

          <Panel title="Works" aside={<span className="label">{C.works.length}</span>}>
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); void addFiles(Array.from(e.dataTransfer.files)); }}
              style={{ border: '1px dashed var(--line-strong)', padding: 8, display: 'flex', flexDirection: 'column', gap: 4, minHeight: 40 }}
            >
              {C.works.length === 0 && <span className="label">drop a recording here to study it</span>}
              {C.works.map((w) => (
                <div
                  key={w.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => C.selectWork(w.id)}
                  style={{ cursor: 'pointer', padding: '4px 6px', border: `1px solid ${w.id === work?.id ? 'var(--accent)' : 'var(--line-strong)'}`, display: 'flex', gap: 10, justifyContent: 'space-between', fontSize: 13 }}
                >
                  <span>{w.title}{w.composer ? ` · ${w.composer}` : ''}</span>
                  <span className="label">{clock(w.duration)} · {w.channelCount} ch · {w.analysisStatus} · rights: {w.licenceStatus}</span>
                </div>
              ))}
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              The app keeps its own copy of each work for study. It is not added to the sound library, not offered to Clatter as sound and not exported. Removing a work deletes only that copy, never the file you loaded.
            </span>
          </Panel>

          {work && (
            <Panel title={`Timeline · ${work.title}`} accent aside={<span className="label">{loading ? 'decoding…' : `${clock(view.start)} – ${clock(view.start + view.dur)}`}</span>}>
              <canvas
                ref={cv}
                width={W}
                height={H}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                style={{ width: '100%', border: '1px solid var(--line-strong)', background: '#000', cursor: 'crosshair', touchAction: 'none' }}
              />
              <div style={row}>
                <Button primary onClick={toggle} disabled={!buf}>{playing ? '■ stop' : seg ? '▶ play the segment' : '▶ play from the cursor'}</Button>
                <label style={{ fontSize: 13, display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />loop the segment</label>
                <span className="time">{clock(pos)}</span>
                <Button small disabled={!buf} onClick={() => buf && setViewWin({ start: 0, dur: buf.duration })}>show all</Button>
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>drag to mark a segment · drag its edges to resize · wheel to zoom, shift+wheel to scroll · Space plays</span>
              </div>
              {buf && (
                <input type="range" min={0} max={Math.max(0.001, buf.duration - view.dur)} step={0.01} value={view.start} onChange={(e) => setViewWin((v) => ({ ...v, start: Number(e.target.value) }))} style={{ width: '100%' }} />
              )}
            </Panel>
          )}

          {work && (
            <Panel title="Segments" aside={<span className="label">{segs.length}</span>}>
              {segs.length === 0 && <span className="label">none yet: drag across the timeline to mark one</span>}
              {segs.map((s) => (
                <div
                  key={s.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => { C.selectSegment(s.id); setViewWin((v) => ({ ...v, start: Math.max(0, Math.min((buf?.duration ?? 0) - v.dur, s.startTime - v.dur * 0.1)) })); }}
                  style={{ cursor: 'pointer', padding: '3px 6px', border: `1px solid ${s.id === seg?.id ? 'var(--accent)' : 'var(--line-strong)'}`, display: 'flex', gap: 10, justifyContent: 'space-between', fontSize: 13 }}
                >
                  <span>{s.label}</span>
                  <span className="label">{clock(s.startTime)} – {clock(s.endTime)} ({(s.endTime - s.startTime).toFixed(2)} s)</span>
                </div>
              ))}
            </Panel>
          )}
        </>
      }
      right={
        <>
          {work && (
            <Panel title="Work">
              <label style={row}><span className="label" style={lab}>title</span><input className="field" style={{ flex: 1, minWidth: 0 }} value={work.title} onChange={(e) => upW({ title: e.target.value })} /></label>
              <label style={row}><span className="label" style={lab}>composer</span><input className="field" style={{ flex: 1, minWidth: 0 }} value={work.composer} onChange={(e) => upW({ composer: e.target.value })} /></label>
              <label style={row}><span className="label" style={lab}>year</span><input className="field" style={{ flex: 1, minWidth: 0 }} value={work.year ?? ''} onChange={(e) => upW({ year: e.target.value || undefined })} /></label>
              <div style={row}><span className="label" style={lab}>rights</span><Select value={work.licenceStatus} options={LICENCES.map((x) => ({ value: x, label: x }))} onChange={(v) => upW({ licenceStatus: v as LicenceStatus })} /></div>
              <div style={row}><span className="label" style={lab}>analysis</span><Select value={work.analysisStatus} options={STATUSES.map((x) => ({ value: x, label: x }))} onChange={(v) => upW({ analysisStatus: v as AnalysisStatus })} /></div>
              <span className="label">source notes</span>
              <textarea style={area} value={work.sourceNotes} onChange={(e) => upW({ sourceNotes: e.target.value })} />
              <span className="label">{work.sourceFileName} · {work.sampleRate / 1000} kHz · {work.channelCount} ch</span>
              <Button small onClick={() => { if (confirm(`Remove "${work.title}" from the corpus? Its segments and notes go too. The file you loaded is not touched.`)) { stop(); C.removeWork(work.id); } }}>remove from the corpus</Button>
            </Panel>
          )}
          {seg && (
            <Panel title="Segment" accent>
              <label style={row}><span className="label" style={lab}>label</span><input className="field" style={{ flex: 1, minWidth: 0 }} value={seg.label} onChange={(e) => C.updateSegment(seg.id, { label: e.target.value })} /></label>
              <div style={row}>
                <span className="label" style={lab}>start (s)</span>
                <input className="field" type="number" step={0.01} style={{ width: 90 }} value={Number(seg.startTime.toFixed(3))} onChange={(e) => C.updateSegment(seg.id, { startTime: Math.max(0, Math.min(Number(e.target.value), seg.endTime - 0.01)) })} />
                <Button small onClick={() => C.updateSegment(seg.id, { startTime: Math.min(pos, seg.endTime - 0.01) })} title="takes the playhead position">= playhead</Button>
              </div>
              <div style={row}>
                <span className="label" style={lab}>end (s)</span>
                <input className="field" type="number" step={0.01} style={{ width: 90 }} value={Number(seg.endTime.toFixed(3))} onChange={(e) => C.updateSegment(seg.id, { endTime: Math.min(buf?.duration ?? 1e9, Math.max(Number(e.target.value), seg.startTime + 0.01)) })} />
                <Button small onClick={() => C.updateSegment(seg.id, { endTime: Math.max(pos, seg.startTime + 0.01) })} title="takes the playhead position">= playhead</Button>
              </div>
              <span className="label">what you hear (your own words; never filled in by the machine)</span>
              {ANNOTATION_FIELDS.map(([k, l]) => (
                <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{l}</span>
                  <textarea style={{ ...area, minHeight: 28 }} value={seg.humanAnnotations[k] ?? ''} onChange={(e) => C.updateSegment(seg.id, { humanAnnotations: { ...seg.humanAnnotations, [k]: e.target.value } })} />
                </label>
              ))}
              <span className="label">notes</span>
              <textarea style={area} value={seg.notes} onChange={(e) => C.updateSegment(seg.id, { notes: e.target.value })} />
              <Button small onClick={() => { if (confirm(`Delete ${seg.label}?`)) C.removeSegment(seg.id); }}>delete segment</Button>
            </Panel>
          )}
        </>
      }
    />
  );
}
