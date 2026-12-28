/**
 * Wander: keeps firing phrases of three sounds from the map, attack → continuation → ending, a different choice each
 * time. Each sound gets its role from its own envelope (the same rule as Compose · Phrases). "Stay near" makes the
 * phrases walk across the map: each sound is drawn from those close to the one before.
 */
import { useEffect, useRef, useState } from 'react';
import { fxIn } from '../../audio/fxChannel';
import { engine } from '../../audio/engine';
import { Button, Panel, Slider } from '../../components/ui';
import type { Capture } from '../../state/captures';
import { analyse, roleFrom } from '../../lib/roles';
import type { PhaseRole } from '../../lib/types';

const ROLES: PhaseRole[] = ['attack', 'continuation', 'ending'];
const COLOR: Record<PhaseRole, string> = { attack: '#ff8a5c', continuation: '#7fc8ff', ending: '#b59cff' };
const FADE = 0.15;
const LOOKAHEAD = 0.4;

const roleCache = new Map<string, PhaseRole>();
function roleOf(c: Capture): PhaseRole {
  let r = roleCache.get(c.id);
  if (!r) {
    const b = c.buffer;
    const f = analyse(Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i)), b.sampleRate);
    r = f ? roleFrom(f) : 'continuation';
    roleCache.set(c.id, r);
  }
  return r;
}

export function WanderPanel({ captures, moving, onPlay, onLit }: {
  captures: Capture[]; moving: boolean;
  /** each sound as it is scheduled (start on the audio clock, length in seconds), so the recorder hears it */
  onPlay?: (c: Capture, moving: boolean, t: number, len?: number) => void;
  onLit?: (ids: string[]) => void;
}) {
  const [on, setOn] = useState(false);
  const [aLen, setALen] = useState(800);
  const [cLen, setCLen] = useState(1500);
  const [ac, setAc] = useState(120);
  const [ce, setCe] = useState(500);
  const [gap, setGap] = useState(400);
  const [near, setNear] = useState(60);
  const [now, setNow] = useState<Capture[]>([]);
  const p = useRef({ captures, moving, aLen, cLen, ac, ce, gap, near, onPlay, onLit });
  p.current = { captures, moving, aLen, cLen, ac, ce, gap, near, onPlay, onLit };
  const run = useRef<{ timer: number; next: number; at: { x: number; y: number } | null; recent: string[]; srcs: AudioBufferSourceNode[] } | null>(null);

  const pool = captures.filter((c) => c.position && c.features);
  const counts = { attack: 0, continuation: 0, ending: 0 } as Record<PhaseRole, number>;
  for (const c of pool) counts[roleOf(c)]++;

  /** one of the role, not heard lately, near `at` when "stay near" is up */
  const pick = (role: PhaseRole, at: { x: number; y: number } | null, recent: string[]): Capture | null => {
    const all = p.current.captures.filter((c) => c.position && c.features && roleOf(c) === role);
    if (!all.length) return null;
    const fresh = all.filter((c) => !recent.includes(c.id));
    let cand = fresh.length ? fresh : all;
    if (at && p.current.near > 0) {
      const d = (c: Capture) => Math.hypot(c.position!.x - at.x, c.position!.y - at.y);
      cand = [...cand].sort((a, b) => d(a) - d(b));
      cand = cand.slice(0, Math.max(1, Math.round(cand.length * (1 - p.current.near / 100))));
    }
    return cand[Math.floor(Math.random() * cand.length)];
  };

  const fire = (ctx: AudioContext, c: Capture, t: number, len: number) => {
    const buf = p.current.moving ? c.bufferMoving : c.buffer;
    const s = ctx.createBufferSource();
    s.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(1, t + 0.015);
    s.connect(g).connect(fxIn('soundmap', ctx));
    s.start(t);
    const cut = len > 0 && len < buf.duration;
    if (cut) { g.gain.setValueAtTime(1, Math.max(t + 0.02, t + len - FADE)); g.gain.linearRampToValueAtTime(0, t + len); s.stop(t + len + 0.01); }
    run.current?.srcs.push(s);
    s.onended = () => { if (run.current) run.current.srcs = run.current.srcs.filter((x) => x !== s); };
    p.current.onPlay?.(c, p.current.moving, t, cut ? len : undefined);
    return cut ? len : buf.duration;
  };

  const tick = async () => {
    const r = run.current;
    if (!r) return;
    const ctx = await engine.ensure();
    if (run.current !== r) return;
    if (r.next < ctx.currentTime) r.next = ctx.currentTime + 0.05;
    while (r.next < ctx.currentTime + LOOKAHEAD) {
      const q = p.current;
      const keep = Math.min(12, Math.floor(q.captures.length / 3));
      const a = pick('attack', r.at, r.recent);
      const c = pick('continuation', a?.position ?? r.at, r.recent);
      const e = pick('ending', c?.position ?? a?.position ?? r.at, r.recent);
      const parts = [a, c, e];
      if (!parts.some(Boolean)) { stop(); return; }
      // each phase starts the set time after the one before, even if that one is still sounding
      let t = r.next;
      let end = t;
      const lens = [q.aLen / 1000, q.cLen / 1000, 0];
      const enter = [q.ac / 1000, q.ce / 1000, 0];
      parts.forEach((x, i) => {
        if (!x) return;
        end = Math.max(end, t + fire(ctx, x, t, lens[i]));
        t += enter[i];
      });
      r.recent = [...parts.filter((x): x is Capture => !!x).map((x) => x.id), ...r.recent].slice(0, keep);
      const last = e ?? c ?? a;
      if (last?.position) r.at = last.position;
      const lit = parts.filter((x): x is Capture => !!x);
      const delay = Math.max(0, (r.next - ctx.currentTime) * 1000);
      window.setTimeout(() => { if (run.current === r) { setNow(lit); p.current.onLit?.(lit.map((x) => x.id)); } }, delay);
      r.next = end + q.gap / 1000;
    }
    r.timer = window.setTimeout(() => void tick(), 100);
  };

  const start = () => {
    stop();
    run.current = { timer: 0, next: 0, at: null, recent: [], srcs: [] };
    setOn(true);
    void tick();
  };
  function stop() {
    const r = run.current;
    run.current = null;
    if (r) { window.clearTimeout(r.timer); for (const s of r.srcs) { try { s.stop(); } catch { /* not started */ } } }
    setOn(false);
    setNow([]);
    p.current.onLit?.([]);
  }
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const missing = ROLES.filter((r) => !counts[r]);
  return (
    <Panel
      title="Wander · attack → continuation → ending"
      aside={<span className="label">{ROLES.map((r) => `${counts[r]} ${r}`).join(' · ')}</span>}
    >
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button primary active={on} disabled={!pool.length} onClick={() => (on ? stop() : start())}>{on ? '■ stop wandering' : '▶ Wander'}</Button>
        {missing.length > 0 && pool.length > 0 && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>no {missing.join(' or ')} on the map: those phases are skipped</span>}
        {now.map((c) => (
          <span key={c.id} style={{ fontSize: 12, padding: '2px 6px', borderRadius: 3, border: `1px solid ${COLOR[roleOf(c)]}`, color: COLOR[roleOf(c)] }}>
            {roleOf(c)[0].toUpperCase()} · {c.sourceName}
          </span>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '4px 16px', marginTop: 8 }}>
        <Slider label="Attack length (ms)" value={aLen} min={50} max={3000} step={10} onChange={setALen} />
        <Slider label="Continuation length (ms)" value={cLen} min={100} max={6000} step={10} onChange={setCLen} />
        <Slider label="Stay near on the map (%)" value={near} min={0} max={95} step={1} onChange={setNear} />
        <Slider label="Continuation enters after (ms)" value={ac} min={0} max={3000} step={10} onChange={setAc} />
        <Slider label="Ending enters after (ms)" value={ce} min={0} max={6000} step={10} onChange={setCe} />
        <Slider label="Gap between phrases (ms)" value={gap} min={0} max={4000} step={10} onChange={setGap} />
      </div>
    </Panel>
  );
}
