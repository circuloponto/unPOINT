import { useEffect, useMemo, useState } from 'react';
import { Button, Chip, Panel, Select, Slider } from '../components/ui';
import { resample } from '../dsp/path';
import { getAudio } from '../dsp/render';
import type { Audio } from '../dsp/types';
import { secs } from '../lib/format';
import { encodeWav } from '../lib/wav';
import { makeZip } from '../lib/zip';
import type { LibraryKind, Sound } from '../lib/types';
import { useApp } from '../state/store';
import { ScreenFrame } from './ScreenFrame';

type Bits = '16' | '24' | '32';
type Chans = 'asis' | 'stereo' | 'mono';

const clean = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').replace(/^\.+/, '') || 'sound';

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 8000);
}

const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;

export function Export() {
  const sounds = useApp((s) => s.sounds);
  const diary = useApp((s) => s.diary);
  const pieceTitle = useApp((s) => s.pieceTitle);
  const selectedId = useApp((s) => s.selectedId);

  const [kinds, setKinds] = useState<LibraryKind[]>(['OBJ']);
  const [picked, setPicked] = useState<Set<string>>(new Set(selectedId ? [selectedId] : []));
  const [bits, setBits] = useState<Bits>('24');
  const [rate, setRate] = useState('asis');
  const [chans, setChans] = useState<Chans>('asis');
  const [normDb, setNormDb] = useState(-1);
  const [normOn, setNormOn] = useState(true);
  const [fadeMs, setFadeMs] = useState(5);
  const [template, setTemplate] = useState('{piece}_{name}');
  const [sidecars, setSidecars] = useState(true);
  const [withDiary, setWithDiary] = useState(true);
  const [asZip, setAsZip] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  // an object sent over from Compose is ticked for you
  useEffect(() => {
    if (selectedId) setPicked((p) => (p.has(selectedId) ? p : new Set(p).add(selectedId)));
  }, [selectedId]);

  const byId = useMemo(() => new Map(sounds.map((s) => [s.id, s])), [sounds]);
  const shown = sounds.filter((s) => kinds.includes(s.kind));
  const chosen = sounds.filter((s) => picked.has(s.id));

  const nameFor = (s: Sound, n: number) =>
    clean(
      template
        .replace(/\{piece\}/g, pieceTitle.replace(/[\[\]]/g, ''))
        .replace(/\{name\}/g, s.name)
        .replace(/\{n\}/g, String(n).padStart(2, '0'))
        .replace(/\{kind\}/g, s.kind)
        .replace(/\{tags\}/g, s.tags.join('-'))
        .replace(/\{date\}/g, new Date().toISOString().slice(0, 10)),
    );

  const names = (() => {
    const used = new Map<string, number>();
    return chosen.map((s, i) => {
      let base = nameFor(s, i + 1);
      const k = used.get(base) ?? 0;
      used.set(base, k + 1);
      if (k) base = `${base}_${k + 1}`;
      return base;
    });
  })();

  const estimate = chosen.reduce((sum, s) => sum + s.duration * (rate === 'asis' ? s.sampleRate : Number(rate)) * (chans === 'mono' ? 1 : 2) * (Number(bits) / 8), 0);

  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const prepare = (a: Audio): Audio => {
    let sr = a.sr;
    let ch = a.ch;
    if (rate !== 'asis' && Number(rate) !== a.sr) {
      sr = Number(rate);
      ch = ch.map((d) => resample(d, a.sr, sr));
    }
    if (chans === 'mono' && ch.length > 1) {
      const m = new Float32Array(ch[0].length);
      for (const c of ch) for (let i = 0; i < m.length; i++) m[i] += c[i] / ch.length;
      ch = [m];
    } else if (chans === 'stereo') {
      ch = ch.length === 1 ? [ch[0], ch[0]] : ch.slice(0, 2);
    } else if (chans === 'asis' && ch.length > 2) {
      ch = ch.slice(0, 2);
    }
    ch = ch.map((d) => d.slice());
    const n = ch[0].length;
    if (normOn) {
      let pk = 0;
      for (const c of ch) for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(c[i]));
      if (pk > 1e-9) {
        const g = Math.pow(10, normDb / 20) / pk;
        for (const c of ch) for (let i = 0; i < n; i++) c[i] *= g;
      }
    }
    const f = Math.min(Math.round((fadeMs / 1000) * sr), n >> 1);
    if (f > 1) {
      for (const c of ch) {
        for (let i = 0; i < f; i++) {
          const g = i / f;
          c[i] *= g;
          c[n - 1 - i] *= g;
        }
      }
    }
    return { ch, sr };
  };

  const treeText = () => {
    const kids = new Map<string, Sound[]>();
    const roots: Sound[] = [];
    for (const s of sounds) {
      const ps = s.parents.filter((p) => byId.has(p));
      if (!ps.length) roots.push(s);
      for (const p of ps) kids.set(p, [...(kids.get(p) ?? []), s]);
    }
    const out: string[] = ['FAMILY TREE  (* = exported in this package)', ''];
    const walk = (s: Sound, depth: number, seen: Set<string>) => {
      out.push(`${'  '.repeat(depth)}${depth ? '└ ' : ''}${picked.has(s.id) ? '* ' : ''}${s.name} [${s.kind}]${s.recipe?.length ? ' ← ' + s.recipe.map((r) => r.module).join(' → ') : ''}`);
      if (seen.has(s.id)) return;
      seen.add(s.id);
      for (const k of kids.get(s.id) ?? []) walk(k, depth + 1, seen);
    };
    for (const r of roots) walk(r, 0, new Set());
    return out.join('\n');
  };

  const run = async () => {
    if (!chosen.length) {
      setMessage({ text: 'tick at least one sound', error: true });
      return;
    }
    setMessage(null);
    const enc = new TextEncoder();
    const files: { name: string; data: Uint8Array }[] = [];
    const rows: string[] = [['file', 'source', 'kind', 'origin', 'seconds', 'sample_rate', 'channels', 'tags', 'phase_role', 'parents', 'recipe', 'notes'].map(csvCell).join(',')];
    try {
      for (let i = 0; i < chosen.length; i++) {
        const s = chosen[i];
        setBusy(`rendering ${i + 1} of ${chosen.length}: ${s.name}`);
        await new Promise((r) => setTimeout(r, 10));
        const src = await getAudio(s.id);
        if (!src) throw new Error(`could not read the audio of ${s.name}`);
        const a = prepare(src);
        const cues: { frame: number }[] = [];
        const labels: string[] = [];
        if (s.loop) {
          cues.push({ frame: Math.round(s.loop.start * a.sr) }, { frame: Math.round(s.loop.end * a.sr) });
          labels.push('loop start', 'loop end');
        }
        const parentNames = s.parents.map((p) => byId.get(p)?.name).filter(Boolean) as string[];
        const blob = encodeWav(a.ch, a.sr, cues, {
          bits: Number(bits) as 16 | 24 | 32,
          cueLabels: labels,
          info: {
            INAM: s.name,
            ICMT: [s.tags.length ? `tags: ${s.tags.join(', ')}` : '', s.notes, parentNames.length ? `from: ${parentNames.join(', ')}` : ''].filter(Boolean).join(' | '),
            ISFT: 'unPOINT',
            IPRD: pieceTitle.replace(/[\[\]]/g, ''),
          },
        });
        const file = `${names[i]}.wav`;
        files.push({ name: file, data: new Uint8Array(await blob.arrayBuffer()) });
        const recipe = (s.recipe ?? []).map((r) => r.module).join(' → ');
        rows.push([file, s.name, s.kind, s.origin, (a.ch[0].length / a.sr).toFixed(3), a.sr, a.ch.length, s.tags.join(' '), s.phaseRole ?? '', parentNames.join(' + '), recipe, s.notes].map(csvCell).join(','));
        if (sidecars) {
          files.push({
            name: `${names[i]}.json`,
            data: enc.encode(JSON.stringify({ file, name: s.name, kind: s.kind, origin: s.origin, seconds: a.ch[0].length / a.sr, sampleRate: a.sr, channels: a.ch.length, bits: Number(bits), tags: s.tags, phaseRole: s.phaseRole ?? null, notes: s.notes, parents: parentNames, recipe: s.recipe ?? [], loop: s.loop ?? null, createdAt: new Date(s.createdAt).toISOString() }, null, 2)),
          });
        }
      }
      if (sidecars) {
        files.push({ name: 'manifest.csv', data: enc.encode(rows.join('\n')) });
        files.push({ name: 'family_tree.txt', data: enc.encode(treeText()) });
        if (withDiary && diary.length) {
          files.push({ name: 'diary.md', data: enc.encode(`# ${pieceTitle} · composition diary\n\n` + diary.map((d) => `- **${new Date(d.at).toLocaleString()}** ${d.text}`).join('\n')) });
        }
      }
      setBusy('packing…');
      await new Promise((r) => setTimeout(r, 10));
      const stamp = clean(pieceTitle.replace(/[\[\]]/g, '')) || 'unpoint';
      if (asZip) {
        const blob = makeZip(files.map((f) => ({ ...f, name: `${stamp}/${f.name}` })));
        download(blob, `${stamp}_export.zip`);
        setMessage({ text: `${files.length} files packed into ${stamp}_export.zip (${(blob.size / 1e6).toFixed(1)} MB)` });
      } else {
        files.forEach((f, i) => setTimeout(() => download(new Blob([f.data as BlobPart]), f.name), i * 250));
        setMessage({ text: `${files.length} files downloading; your browser may ask to allow multiple downloads` });
      }
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'export failed', error: true });
    }
    setBusy(null);
  };

  const right = (
    <>
      <Panel title="Audio" accent>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className="label" style={{ minWidth: 80 }}>Bit depth</span>
          <Select value={bits} options={[{ value: '16', label: '16 bit (dithered)' }, { value: '24', label: '24 bit' }, { value: '32', label: '32 bit float' }]} onChange={(v) => setBits(v as Bits)} />
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className="label" style={{ minWidth: 80 }}>Rate</span>
          <Select value={rate} options={[{ value: 'asis', label: 'as it is' }, { value: '44100', label: '44.1 kHz' }, { value: '48000', label: '48 kHz' }, { value: '96000', label: '96 kHz' }]} onChange={setRate} />
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className="label" style={{ minWidth: 80 }}>Channels</span>
          <Select value={chans} options={[{ value: 'asis', label: 'as it is (up to 2)' }, { value: 'stereo', label: 'stereo' }, { value: 'mono', label: 'mono' }]} onChange={(v) => setChans(v as Chans)} />
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={normOn} onChange={(e) => setNormOn(e.target.checked)} />
          <span className="label">normalise the peak</span>
        </label>
        {normOn && <Slider min={-12} max={0} step={0.5} value={normDb} format={(v) => `${v} dBFS`} onChange={setNormDb} />}
        <Slider label="Fade in and out (no clicks)" min={0} max={100} step={1} value={fadeMs} format={(v) => `${v} ms`} onChange={setFadeMs} />
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Stereo is the output for now. Multichannel comes with Phase 10.</span>
      </Panel>
      <Panel title="Names and notes">
        <span className="label">File name</span>
        <input className="input" value={template} onChange={(e) => setTemplate(e.target.value)} />
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>tokens: {'{piece} {name} {n} {kind} {tags} {date}'}</span>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={sidecars} onChange={(e) => setSidecars(e.target.checked)} />
          <span className="label">metadata: a .json per file, manifest.csv, family tree</span>
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={withDiary} disabled={!sidecars} onChange={(e) => setWithDiary(e.target.checked)} />
          <span className="label">include the composition diary</span>
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={asZip} onChange={(e) => setAsZip(e.target.checked)} />
          <span className="label">pack into one .zip</span>
        </label>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Name, tags, notes and parents are also written inside each WAV, and loop points become cue markers.</span>
      </Panel>
      <Panel title="Export">
        <span>{chosen.length} sound{chosen.length === 1 ? '' : 's'} · about {(estimate / 1e6).toFixed(1)} MB</span>
        <Button primary disabled={!!busy || !chosen.length} onClick={run}>Export</Button>
        {busy && <span className="label">{busy}</span>}
        {message && <span className="label" style={{ textTransform: 'none', letterSpacing: 0, color: message.error ? '#ff5c5c' : 'var(--accent)' }}>{message.text}</span>}
      </Panel>
    </>
  );

  return (
    <ScreenFrame
      title="Export"
      subtitle="finished objects to the DAW"
      noLibrary
      right={right}
      main={
        <Panel
          title="Sounds to export"
          aside={
            <span style={{ display: 'flex', gap: 6 }}>
              <Button small onClick={() => setPicked(new Set([...picked, ...shown.map((s) => s.id)]))}>Tick shown</Button>
              <Button small onClick={() => setPicked(new Set())}>Clear</Button>
            </span>
          }
        >
          <div style={{ display: 'flex', gap: 6 }}>
            {(['OBJ', 'TRANSF', 'RAW'] as LibraryKind[]).map((k) => (
              <Chip key={k} on={kinds.includes(k)} onClick={() => setKinds(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k])}>
                {k} {sounds.filter((s) => s.kind === k).length}
              </Chip>
            ))}
          </div>
          {!shown.length && <div className="placeholder">nothing here yet · build an object in Compose, or include other kinds above</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {shown.map((s) => {
              const on = picked.has(s.id);
              const idx = chosen.findIndex((c) => c.id === s.id);
              return (
                <label key={s.id} style={{ display: 'grid', gridTemplateColumns: '24px 1fr auto', gap: 10, alignItems: 'center', border: `1px solid ${on ? 'var(--accent)' : 'var(--line-strong)'}`, padding: '8px 10px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={on} onChange={() => toggle(s.id)} />
                  <span style={{ minWidth: 0 }}>
                    <span style={{ color: on ? 'var(--accent)' : 'var(--fg)' }}>{s.name}</span>
                    <span className="label" style={{ display: 'block', textTransform: 'none', letterSpacing: 0 }}>
                      {s.kind} · {secs(s.duration)} · {s.tags.length ? s.tags.join(', ') : 'no tags'}
                      {s.loop ? ' · loop cues' : ''}
                      {on && idx >= 0 ? ` → ${names[idx]}.wav` : ''}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </Panel>
      }
    />
  );
}
