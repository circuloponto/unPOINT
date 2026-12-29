/**
 * Clatter's paths graph: every captured sound, laid out as a tree by the processing it went through
 * (the sound, then its processors, effects and noise). Click a dot to hear it, like the ones worth keeping,
 * download only those, and save their chains so new sounds can lean towards them.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { engine } from '../../audio/engine';
import { fxIn } from '../../audio/fxChannel';
import { Button, Panel, Slider } from '../../components/ui';
import { save } from '../../lib/exportSounds';
import { encodeWav } from '../../lib/wav';
import { makeZip } from '../../lib/zip';
import { useCaptures } from '../../state/captures';
import type { Capture } from '../../state/captures';
import { chainOfPlan } from './Clatter';
import type { LikedChain } from './Clatter';

type Msg = (m: { text: string; error?: boolean }) => void;
interface Node { label: string; kids: Map<string, Node>; caps: Capture[]; total: number; liked: number; path: string }

const baseName = (c: Capture) => c.sourceName.replace(/ \[.*\]$/, '');
const clean = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 60);

/** the steps a sound went through, in order */
function stepsOf(c: Capture, bySound: boolean): string[] {
  const s = c.settings;
  const steps = [...s.processors, ...s.effects.map((e) => e.kind), ...(s.noise ? [`noise: ${s.noise.kind}`] : [])];
  if (!steps.length) steps.push('no processing');
  return bySound ? [`♪ ${baseName(c)}`, ...steps] : steps;
}
/** the same, in full, for reading */
function describe(c: Capture): string {
  const s = c.settings;
  const parts = [...s.processors, ...s.effects.map((e) => e.text), ...(s.noise ? [`noise: ${s.noise.kind}`] : [])];
  return parts.length ? parts.join(' → ') : 'no processing';
}

function build(caps: Capture[], bySound: boolean): Node {
  const root: Node = { label: '', kids: new Map(), caps: [], total: 0, liked: 0, path: '' };
  for (const c of caps) {
    let n = root;
    n.total++;
    if (c.kept) n.liked++;
    for (const st of stepsOf(c, bySound)) {
      let k = n.kids.get(st);
      if (!k) { k = { label: st, kids: new Map(), caps: [], total: 0, liked: 0, path: `${n.path}/${st}` }; n.kids.set(st, k); }
      k.total++;
      if (c.kept) k.liked++;
      n = k;
    }
    n.caps.push(c);
  }
  return root;
}

export function PathsPanel({ liked, setLiked, lean, setLean, msg }: { liked: LikedChain[]; setLiked: (next: LikedChain[]) => void; lean: number; setLean: (v: number) => void; msg: Msg }) {
  const captures = useCaptures((s) => s.captures);
  const toggleKeep = useCaptures((s) => s.toggleKeep);
  const clearUnkept = useCaptures((s) => s.clearUnkept);
  const [bySound, setBySound] = useState(false);
  const [onlyLiked, setOnlyLiked] = useState(false);
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const src = useRef<AudioBufferSourceNode | null>(null);

  const shown = useMemo(() => (onlyLiked ? captures.filter((c) => c.kept) : captures), [captures, onlyLiked]);
  const tree = useMemo(() => build(shown, bySound), [shown, bySound]);
  const selected = captures.find((c) => c.id === sel) ?? null;
  const keptN = captures.filter((c) => c.kept).length;

  const stop = () => { const s = src.current; src.current = null; try { s?.stop(); } catch { /* not started */ } };
  useEffect(() => stop, []);
  const play = async (c: Capture, moving = true) => {
    stop();
    const ctx = await engine.ensure();
    const s = ctx.createBufferSource();
    s.buffer = moving ? c.bufferMoving : c.buffer;
    s.connect(fxIn('soundmap', ctx));
    s.onended = () => { if (src.current === s) src.current = null; };
    s.start();
    src.current = s;
  };

  const wavOf = async (b: AudioBuffer, title: string) => encodeWav(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)), b.sampleRate, [], { bits: 24, info: { INAM: title, ISFT: 'unPOINT' } });
  const downloadOne = async (c: Capture) => save(await wavOf(c.bufferMoving, baseName(c)), `${clean(baseName(c))}.wav`);
  const downloadLiked = async () => {
    const kept = captures.filter((c) => c.kept);
    if (!kept.length) { msg({ text: 'nothing liked yet: double-click a dot, or press ♥ on the selected sound', error: true }); return; }
    setBusy(true);
    try {
      const files: { name: string; data: Uint8Array }[] = [];
      const rows: unknown[] = [];
      for (let i = 0; i < kept.length; i++) {
        const c = kept[i];
        const base = `${String(i + 1).padStart(3, '0')}_${clean(baseName(c))}`;
        files.push({ name: `${base}.wav`, data: new Uint8Array(await (await wavOf(c.bufferMoving, base)).arrayBuffer()) });
        files.push({ name: `dry/${base}.wav`, data: new Uint8Array(await (await wavOf(c.buffer, base)).arrayBuffer()) });
        rows.push({ file: base, path: describe(c), seed: c.seed, settings: c.settings, processors: c.plan.modSpecs ?? [] });
      }
      files.push({ name: 'paths.json', data: new TextEncoder().encode(JSON.stringify({ app: 'unPOINT Clatter paths', exported: new Date().toISOString(), sounds: rows }, null, 2)) });
      save(makeZip(files), 'clatter_liked.zip');
      msg({ text: `downloaded ${kept.length} liked sound${kept.length > 1 ? 's' : ''} (as played, and dry) with paths.json` });
    } catch (e) { msg({ text: e instanceof Error ? e.message : 'the download failed', error: true }); }
    setBusy(false);
  };

  /** adds the chains of these sounds to the liked chains; returns how many were new */
  const saveChains = (list: Capture[]) => {
    const next = [...liked];
    let added = 0, none = 0;
    for (const c of list) {
      const ch = chainOfPlan(c.plan);
      if (!ch) { none++; continue; }
      if (next.some((x) => x.key === ch.key)) continue;
      next.push(ch);
      added++;
    }
    if (added) setLiked(next);
    msg({ text: added ? `${added} chain${added > 1 ? 's' : ''} saved: raise "Lean towards liked chains" to hear more like ${added > 1 ? 'them' : 'it'}` : none === list.length ? 'no processing on that sound: there is no chain to save' : 'already among the liked chains', error: !added });
  };

  const rows: ReactElement[] = [];
  const walk = (n: Node, depth: number) => {
    const kids = [...n.kids.values()].sort((a, b) => b.total - a.total);
    for (const k of kids) {
      const closed = !!shut[k.path];
      rows.push(
        <div key={k.path} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '2px 0', marginLeft: depth * 16, borderLeft: depth ? '1px solid var(--line-strong)' : undefined, paddingLeft: depth ? 8 : 0 }}>
          <button onClick={() => setShut((x) => ({ ...x, [k.path]: !closed }))} title={k.kids.size ? (closed ? 'open' : 'close') : undefined} style={{ background: 'none', border: 'none', color: 'var(--fg)', font: 'inherit', fontSize: 12, cursor: k.kids.size ? 'pointer' : 'default', padding: 0, textAlign: 'left' }}>
            {k.kids.size ? (closed ? '▸ ' : '▾ ') : '· '}{k.label} <span style={{ color: 'var(--fg-dim)' }}>{k.total}{k.liked ? ` · ♥ ${k.liked}` : ''}</span>
          </button>
          {k.caps.map((c) => (
            <button
              key={c.id}
              onClick={() => { setSel(c.id); void play(c); }}
              onDoubleClick={() => toggleKeep(c.id)}
              title={`${baseName(c)} · ${describe(c)}\nclick: hear it · double-click: like`}
              aria-label={`${baseName(c)}${c.kept ? ', liked' : ''}`}
              style={{ width: 13, height: 13, borderRadius: 7, padding: 0, cursor: 'pointer', border: `1px solid ${c.kept ? 'var(--accent)' : 'var(--fg-dim)'}`, background: c.kept ? 'var(--accent)' : 'transparent', outline: c.id === sel ? '2px solid var(--fg)' : 'none', outlineOffset: 1 }}
            />
          ))}
        </div>,
      );
      if (!closed) walk(k, depth + 1);
    }
  };
  walk(tree, 0);

  return (
    <Panel title={`Paths · ${captures.length} sounds`} aside={<span className="label">{keptN} liked · {liked.length} chains saved</span>}>
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Every captured sound (Generate, or "capture what I play"), branched by the processing it went through. A dot is one sound: click to hear it, double-click to like it. Download only the liked ones, and save their chains so Clatter can lean towards them.</span>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button small active={!bySound} onClick={() => setBySound(false)}>by processing</Button>
        <Button small active={bySound} onClick={() => setBySound(true)}>by sound, then processing</Button>
        <Button small active={onlyLiked} onClick={() => setOnlyLiked(!onlyLiked)}>{onlyLiked ? 'showing liked only' : 'showing all'}</Button>
        <Button small disabled={captures.length === keptN} onClick={() => { if (window.confirm(`Forget the ${captures.length - keptN} sounds that are not liked? This also removes them from the sound map.`)) clearUnkept(); }}>forget the rest</Button>
      </div>
      {captures.length === 0 ? <div style={{ fontSize: 12 }}>nothing captured yet</div> : (
        <div style={{ maxHeight: 420, overflowY: 'auto', border: '1px solid var(--line-strong)', padding: 8 }}>{rows.length ? rows : <span style={{ fontSize: 12 }}>nothing liked yet</span>}</div>
      )}
      {selected && (
        <div style={{ border: '1px solid var(--line-strong)', padding: 8, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
          <div><b>{baseName(selected)}</b> · {selected.bufferMoving.duration.toFixed(2)} s · {selected.settings.semis >= 0 ? '+' : ''}{selected.settings.semis.toFixed(1)} st · {selected.settings.trajectory.kind} · reverb {Math.round(selected.settings.trajectory.wet * 100)}%</div>
          <div style={{ color: 'var(--fg-dim)', lineHeight: 1.5 }}>{describe(selected)}{selected.settings.processors.length > 0 && !selected.plan.modSpecs?.length ? ' (captured before processor settings were kept: its chain is saved without the processors)' : ''}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button small onClick={() => void play(selected)}>▶ as played</Button>
            <Button small onClick={() => void play(selected, false)}>▶ dry</Button>
            <Button small onClick={stop}>■</Button>
            <Button small active={selected.kept} onClick={() => toggleKeep(selected.id)}>{selected.kept ? '♥ liked' : '♡ like'}</Button>
            <Button small onClick={() => void downloadOne(selected)}>⤓ wav</Button>
            <Button small onClick={() => saveChains([selected])}>save this chain</Button>
          </div>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button primary disabled={busy || !keptN} onClick={() => void downloadLiked()}>{busy ? 'rendering…' : `⤓ Download the ${keptN} liked (zip)`}</Button>
        <Button disabled={!keptN} onClick={() => saveChains(captures.filter((c) => c.kept))}>save the chains of the liked</Button>
      </div>
      <Slider label="Lean towards liked chains" value={lean} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off' : `${v}% of new sounds`)} onChange={setLean} />
      {liked.length === 0 ? <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>no chains saved yet: the slider does nothing until there is one</span> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 180, overflowY: 'auto', fontSize: 12 }}>
          {liked.map((ch) => (
            <div key={ch.key} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Button small onClick={() => setLiked(liked.filter((x) => x.key !== ch.key))} title="remove this chain">×</Button>
              <span style={{ lineHeight: 1.4 }}>{ch.name}</span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
