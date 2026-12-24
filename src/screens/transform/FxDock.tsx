/**
 * The FX channel of the instrument on screen: a dock in the bottom-right corner. It holds a chain of the app's effects (the
 * Transform modules), heard live in blocks a few seconds late, and applied exactly to a recorded take. See src/audio/fxChannel.ts.
 */
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { chainPresets, copyChain, fxChannel, newInstance, saveChainPresets } from '../../audio/fxChannel';
import { Button, Slider } from '../../components/ui';
import { MODULES, moduleById } from '../../dsp/modules';
import type { ModuleInstance, ParamDef } from '../../dsp/types';
import { useApp } from '../../state/store';

const TABS: Record<string, string> = { tradition: 'Tradition', time: 'Time', pitch: 'Pitch', spectral: 'Spectral', filter: 'Filter', space: 'Space', distort: 'Distort', granular: 'Granular', dynamics: 'Dynamics', mod: 'Modulation', beast: 'BEAST', grm: 'GRM', modules: 'Modules' };

export function FxDock({ id, label }: { id: string; label: string }) {
  const ch = fxChannel(id);
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => ch.subscribe(force), [ch]);
  const [open, setOpen] = useState(() => localStorage.getItem('unpoint.fx.dock') === 'open');
  const [pick, setPick] = useState('');
  const [exp, setExp] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [pname, setPname] = useState('');
  const [presets, setPresets] = useState(chainPresets);
  const sounds = useApp((s) => s.sounds);
  const tick = useRef<number | null>(null);
  const [, setT] = useState(0);

  // the take counter moves while recording
  useEffect(() => {
    if (ch.recording) tick.current = window.setInterval(() => setT((x) => x + 1), 250);
    return () => { if (tick.current !== null) window.clearInterval(tick.current); tick.current = null; };
  }, [ch.recording]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const seen = new Set<string>(), g = new Map<string, { id: string; name: string }[]>();
    for (const m of MODULES) {
      if (seen.has(m.id) || m.tab === 'generate') continue;
      seen.add(m.id);
      const t = TABS[m.tab] ?? m.tab;
      if (!g.has(t)) g.set(t, []);
      g.get(t)!.push({ id: m.id, name: m.name });
    }
    return [...g.entries()];
  }, []);

  const st = ch.st;
  const setChain = (c: ModuleInstance[]) => ch.set({ chain: c });
  const upd = (u: string, f: (m: ModuleInstance) => ModuleInstance) => setChain(st.chain.map((m) => (m.uid === u ? f(m) : m)));
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= st.chain.length) return; const c = [...st.chain]; [c[i], c[j]] = [c[j], c[i]]; setChain(c); };
  const n = st.chain.filter((m) => m.enabled).length;

  const toggleOpen = () => { const o = !open; setOpen(o); localStorage.setItem('unpoint.fx.dock', o ? 'open' : 'shut'); };

  const rec = async () => {
    if (!ch.recording) {
      if (!ch.startTake()) setMsg('Play the instrument once first, so its channel exists.');
      else setMsg('');
      return;
    }
    setBusy('processing the take…');
    try { setMsg(await ch.stopTake((t) => setBusy(`processing the take: ${t}`))); }
    catch (e) { setMsg(`Processing failed: ${e instanceof Error ? e.message : String(e)}`); }
    setBusy('');
  };

  const param = (m: ModuleInstance, p: ParamDef) => {
    const v = m.params[p.id];
    const put = (x: number | string) => upd(m.uid, (q) => ({ ...q, params: { ...q.params, [p.id]: x } }));
    if (p.kind === 'num') return <Slider key={p.id} label={p.label} value={typeof v === 'number' ? v : p.def} min={p.min} max={p.max} step={p.step} format={p.fmt} onChange={put} />;
    if (p.kind === 'sel') return (
      <label key={p.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11 }}>{p.label}
        <select className="select" value={String(v ?? p.def)} onChange={(e) => put(e.target.value)}>{p.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
      </label>
    );
    if (p.kind === 'sound') return (
      <label key={p.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11 }}>{p.label}
        <select className="select" value={String(v ?? '')} onChange={(e) => put(e.target.value)}>
          <option value="">none</option>
          {sounds.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
    );
    return <div key={p.id} style={{ fontSize: 11, color: 'var(--fg-dim)' }}>{p.label}: a drawn curve, edit it in the Transform chain and copy the chain here</div>;
  };

  return (
    <div style={{ position: 'fixed', right: 12, bottom: 12, zIndex: 50, width: open ? 440 : 'auto', maxHeight: open ? '78vh' : undefined, overflow: open ? 'auto' : 'visible', background: '#050505', border: `1px solid ${st.on && n ? 'var(--accent)' : 'var(--line-strong)'}`, padding: 8, display: 'flex', flexDirection: 'column', gap: 8, boxShadow: '0 4px 24px #000' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <button className="btn small" onClick={toggleOpen} style={{ flex: open ? 1 : undefined, textAlign: 'left' }} title="this instrument's effect channel">
          {open ? '▾' : '▸'} FX · {label} · {n ? `${n} effect${n === 1 ? '' : 's'}` : 'empty'}{st.on ? (st.live && n ? ` · live, ${ch.latency.toFixed(1)} s late` : '') : ' · off'}{ch.recording ? ` · ● ${ch.takeSeconds.toFixed(1)} s` : ''}
        </button>
        {open && <Button small active={st.on} onClick={() => ch.set({ on: !st.on })} title="off: the instrument is heard and recorded dry">{st.on ? 'on' : 'off'}</Button>}
      </div>
      {open && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button small active={st.live} onClick={() => ch.set({ live: !st.live })} title="hear the chain while you play: the sound is cut into blocks, each rendered and played back a few seconds late">{st.live ? 'live: on' : 'live: off (dry while playing)'}</Button>
            <Button small primary={!ch.recording} active={ch.recording} disabled={!!busy} onClick={() => void rec()} title="records what the instrument plays, then renders the whole take through the chain (exactly, not in blocks) and saves it to the library">
              {ch.recording ? `■ Stop · process · save (${ch.takeSeconds.toFixed(1)} s)` : '● Record → chain → library'}
            </Button>
          </div>
          {st.live && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Slider label="Block length" value={st.block} min={0.5} max={8} step={0.25} format={(v) => `${v.toFixed(2)} s`} onChange={(v) => ch.set({ block: v })} />
              <Slider label="Processed / dry" value={Math.round(st.mix * 100)} min={0} max={100} step={1} format={(v) => (v === 100 ? 'all processed' : `${v} % processed`)} onChange={(v) => ch.set({ mix: v / 100 })} />
            </div>
          )}
          <div style={{ fontSize: 11, color: 'var(--fg-dim)', lineHeight: 1.4 }}>
            {st.live ? `Live: you hear the chain about ${ch.latency.toFixed(1)} s after you play. Effects that work over a whole sound (reverse, stretch, grains) act on each ${st.block.toFixed(2)} s block. The recording is processed as one whole sound.` : 'Live is off: you play dry; the recording is processed by the chain when you stop it.'}
            {ch.rendering > 0 && ` · rendering ${ch.rendering}`}
            {ch.status && <div>{ch.status}</div>}
          </div>
          {busy && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{busy}</div>}
          {msg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{msg}</div>}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {st.chain.length === 0 && <div style={{ fontSize: 12, color: 'var(--fg-dim)' }}>No effects yet: add one below, or copy the Transform chain.</div>}
            {st.chain.map((m, i) => {
              const def = moduleById(m.moduleId);
              return (
                <div key={m.uid} style={{ border: '1px solid var(--line-strong)', padding: 4, opacity: m.enabled ? 1 : 0.5 }}>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <span style={{ fontSize: 11, width: 16 }}>{i + 1}</span>
                    <input type="checkbox" checked={m.enabled} onChange={() => upd(m.uid, (q) => ({ ...q, enabled: !q.enabled }))} title="bypass this effect" />
                    <button className="btn small" style={{ flex: 1, textAlign: 'left', textTransform: 'none', letterSpacing: 0 }} onClick={() => setExp(exp === m.uid ? null : m.uid)}>{exp === m.uid ? '▾' : '▸'} {def?.name ?? m.moduleId}</button>
                    <button className="btn small" onClick={() => move(i, -1)} disabled={i === 0} title="earlier in the chain">↑</button>
                    <button className="btn small" onClick={() => move(i, 1)} disabled={i === st.chain.length - 1} title="later in the chain">↓</button>
                    <button className="btn small" onClick={() => setChain(st.chain.filter((q) => q.uid !== m.uid))} title="remove">×</button>
                  </div>
                  {exp === m.uid && def && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 4px 2px 20px' }}>
                      <div style={{ fontSize: 11, color: 'var(--fg-dim)', lineHeight: 1.4 }}>{def.about}</div>
                      {def.params.map((p) => param(m, p))}
                      <Slider label="Output gain" value={m.gain ?? 0} min={-24} max={24} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={(v) => upd(m.uid, (q) => ({ ...q, gain: v }))} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <select className="select" value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
              <option value="">add an effect…</option>
              {groups.map(([g, ms]) => <optgroup key={g} label={g}>{ms.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>)}
            </select>
            <Button small disabled={!pick} onClick={() => { const m = newInstance(pick); if (m) { setChain([...st.chain, m]); setExp(m.uid); } }}>Add</Button>
          </div>

          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            <Button small onClick={() => { const c = useApp.getState().chain; if (!c.length) { setMsg('The Transform chain is empty.'); return; } setChain(copyChain(c)); setMsg(`Copied the Transform chain (${c.length} effects).`); }} title="the chain you built in Transform (the Chain view) replaces this one">copy the Transform chain</Button>
            <Button small disabled={!st.chain.length} onClick={() => { useApp.getState().setChain(copyChain(st.chain)); setMsg('This chain is now the Transform chain too.'); }} title="use this chain in Transform, on library sounds">send to Transform</Button>
            <Button small disabled={!st.chain.length} onClick={() => setChain([])}>clear</Button>
          </div>

          <div style={{ borderTop: '1px solid var(--line-strong)', paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="label">Chain presets (shared by every instrument)</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <input className="select" value={pname} placeholder="name this chain" onChange={(e) => setPname(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
              <Button small disabled={!st.chain.length || !pname.trim()} onClick={() => { const p = [...presets.filter((x) => x.name !== pname.trim()), { name: pname.trim(), chain: copyChain(st.chain) }]; saveChainPresets(p); setPresets(p); setPname(''); }}>save</Button>
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {presets.map((p) => (
                <span key={p.name} style={{ display: 'inline-flex' }}>
                  <Button small onClick={() => { setChain(copyChain(p.chain)); setMsg(`Loaded "${p.name}".`); }} title={p.chain.map((m) => moduleById(m.moduleId)?.name ?? m.moduleId).join(' → ')}>{p.name}</Button>
                  <button className="btn small" onClick={() => { const q = presets.filter((x) => x.name !== p.name); saveChainPresets(q); setPresets(q); }} title="delete this preset">×</button>
                </span>
              ))}
              {!presets.length && <span style={{ fontSize: 11, color: 'var(--fg-dim)' }}>none yet</span>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
