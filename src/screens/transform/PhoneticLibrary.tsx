/**
 * The phonetic library: every vocal gesture in the library, searchable by symbol, word, language, speaker, category and tag.
 * Compare several realisations of one sound, play them in turn, pick some, keep the pick as a named group, and send them to a bank.
 * Each row keeps its link to the recording it was taken from, and the rights recorded for it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Button, Panel, Select } from '../../components/ui';
import type { Sound } from '../../lib/types';
import { CATEGORIES, matchesVocal } from '../../lib/vocal';
import { useApp } from '../../state/store';

interface Group { name: string; ids: string[] }
const KEY = 'unpoint.phgroups.v1';
const loadGroups = (): Group[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Group[]; } catch { return []; } };
const input: React.CSSProperties = { background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px', font: 'inherit', fontSize: 12, minWidth: 0 };
const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' };
const ALL = '(all)';

export function PhoneticLibrary({ addToBank }: { addToBank: (bank: 'P' | 'Q', sounds: Sound[]) => void }) {
  const sounds = useApp((s) => s.sounds);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState(ALL);
  const [lang, setLang] = useState(ALL);
  const [spk, setSpk] = useState(ALL);
  const [tag, setTag] = useState(ALL);
  const [byIpa, setByIpa] = useState(true);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [groups, setGroups] = useState<Group[]>(loadGroups);
  const [gname, setGname] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [now, setNow] = useState<string | null>(null);
  const node = useRef<AudioBufferSourceNode | null>(null);
  const token = useRef(0);

  const vocal = useMemo(() => sounds.filter((s) => s.vocal), [sounds]);
  const uniq = (f: (s: Sound) => string | undefined) => [ALL, ...[...new Set(vocal.map(f).filter((x): x is string => !!x))].sort()];
  const langs = useMemo(() => uniq((s) => s.vocal?.language), [vocal]); // eslint-disable-line react-hooks/exhaustive-deps
  const spks = useMemo(() => uniq((s) => s.vocal?.speakerLabel), [vocal]); // eslint-disable-line react-hooks/exhaustive-deps
  const tags = useMemo(() => [ALL, ...[...new Set(vocal.flatMap((s) => s.tags))].filter((t) => t !== 'vocal').sort()], [vocal]);

  const shown = useMemo(() => vocal.filter((s) => {
    const v = s.vocal!;
    if (cat !== ALL && v.category !== cat) return false;
    if (lang !== ALL && v.language !== lang) return false;
    if (spk !== ALL && v.speakerLabel !== spk) return false;
    if (tag !== ALL && !s.tags.includes(tag)) return false;
    if (q.trim() && !(matchesVocal(s, q) || `${s.harvest?.context ?? ''} ${s.harvest?.orthography ?? ''} ${s.notes}`.toLowerCase().includes(q.toLowerCase()))) return false;
    return true;
  }), [vocal, q, cat, lang, spk, tag]);

  const groupsOfIpa = useMemo(() => {
    const m = new Map<string, Sound[]>();
    for (const s of shown) {
      const k = byIpa ? (s.vocal?.ipaSymbol ? `[${s.vocal.ipaSymbol}]` : s.vocal?.displayName ?? s.name) : '';
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [shown, byIpa]);

  const stop = () => { token.current++; try { node.current?.stop(); } catch { /* ended */ } node.current = null; setNow(null); };
  useEffect(() => stop, []);
  const hear = async (s: Sound): Promise<void> => {
    const mine = ++token.current;
    try { node.current?.stop(); } catch { /* ended */ }
    const b = await getBuffer(s.id);
    if (!b || mine !== token.current) return;
    const ctx = await engine.ensure();
    if (mine !== token.current) return;
    const src = ctx.createBufferSource();
    src.buffer = b;
    src.connect(engine.input ?? ctx.destination);
    node.current = src;
    setNow(s.id);
    await new Promise<void>((done) => { src.onended = () => done(); src.start(); });
    if (mine === token.current) { node.current = null; setNow(null); }
  };
  /** plays several in turn with a short gap, so realisations of one sound can be compared by ear */
  const inTurn = async (ss: Sound[]) => {
    const mine = token.current + 1;
    for (const s of ss) {
      if (token.current + 1 !== mine && token.current !== mine) return;
      await hear(s);
      if (token.current !== mine) return;
      await new Promise((r) => setTimeout(r, 250));
      if (token.current !== mine) return;
    }
  };

  const toggle = (id: string) => setPick((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const chosen = sounds.filter((s) => pick.has(s.id));
  const saveGroups = (g: Group[]) => { setGroups(g); try { localStorage.setItem(KEY, JSON.stringify(g)); } catch { /* not stored */ } };
  const srcOf = (s: Sound) => sounds.find((x) => x.id === (s.harvest?.sourceId ?? s.parents[0]));

  return (
    <Panel title="Phonetic library: find, compare and gather articulations" foldKey="clatter-phlib" fold defaultShut aside={<span className="label">{shown.length} of {vocal.length} vocal sounds</span>}>
      <div style={row}>
        <input style={{ ...input, flex: 1, minWidth: 200 }} placeholder="search: a symbol (ʃ), a word, a language, a speaker, a tag…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="search" />
        <Button small active={byIpa} onClick={() => setByIpa(!byIpa)} title="put the realisations of one sound together">{byIpa ? 'grouped by sound' : 'one list'}</Button>
      </div>
      <div style={row}>
        <Select value={cat} options={[ALL, ...CATEGORIES].map((x) => ({ value: x, label: x === ALL ? 'any category' : x }))} onChange={setCat} />
        <Select value={lang} options={langs.map((x) => ({ value: x, label: x === ALL ? 'any language' : x }))} onChange={setLang} />
        <Select value={spk} options={spks.map((x) => ({ value: x, label: x === ALL ? 'any speaker' : x }))} onChange={setSpk} />
        <Select value={tag} options={tags.map((x) => ({ value: x, label: x === ALL ? 'any tag' : x }))} onChange={setTag} />
      </div>
      <div style={row}>
        <Button small onClick={() => setPick(new Set([...pick, ...shown.map((s) => s.id)]))}>Pick all shown</Button>
        <Button small disabled={!pick.size} onClick={() => setPick(new Set())}>Clear the pick</Button>
        <span className="label">{pick.size} picked</span>
        <Button small disabled={!chosen.length} onClick={() => { addToBank('P', chosen); setMsg(`${chosen.length} sent to bank P`); }}>Pick to bank P</Button>
        <Button small disabled={!chosen.length} onClick={() => { addToBank('Q', chosen); setMsg(`${chosen.length} sent to bank Q`); }}>Pick to bank Q</Button>
        <Button small onClick={stop}>Stop</Button>
      </div>
      <div style={row}>
        <input style={{ ...input, width: 180 }} placeholder="name this pick as a group" value={gname} onChange={(e) => setGname(e.target.value)} aria-label="group name" />
        <Button small disabled={!chosen.length || !gname.trim()} onClick={() => { saveGroups([...groups.filter((g) => g.name !== gname.trim()), { name: gname.trim(), ids: chosen.map((s) => s.id) }]); setGname(''); }}>Keep as a group</Button>
        {groups.map((g) => {
          const live = g.ids.filter((id) => sounds.some((s) => s.id === id));
          return (
            <span key={g.name} style={{ display: 'inline-flex', border: '1px solid var(--line-strong)', fontSize: 11 }}>
              <button onClick={() => setPick(new Set(live))} title="pick these again" style={{ background: 'none', color: 'var(--accent)', border: 0, font: 'inherit', padding: '2px 6px', cursor: 'pointer' }}>{g.name} ({live.length})</button>
              <button onClick={() => saveGroups(groups.filter((x) => x.name !== g.name))} title="forget this group (the sounds stay)" style={{ background: 'none', color: 'var(--fg-dim)', border: 0, borderLeft: '1px solid var(--line-strong)', font: 'inherit', padding: '2px 6px', cursor: 'pointer' }}>x</button>
            </span>
          );
        })}
      </div>
      {msg && <div style={{ color: 'var(--accent)', fontSize: 12 }}>{msg}</div>}
      {vocal.length === 0 && <div style={{ fontSize: 12, color: 'var(--fg-dim)' }}>No vocal sounds yet. Harvest some above, or give a library sound vocal details in Classify.</div>}
      <div style={{ maxHeight: 360, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {groupsOfIpa.map(([k, ss]) => (
          <div key={k || 'all'} style={{ display: 'flex', flexDirection: 'column', gap: 2, borderBottom: '1px solid var(--line-strong)', paddingBottom: 4 }}>
            {byIpa && (
              <div style={row}>
                <b style={{ fontSize: 13 }}>{k}</b>
                <span className="label">{ss.length} realisation{ss.length === 1 ? '' : 's'}</span>
                {ss.length > 1 && <Button small onClick={() => void inTurn(ss)}>Compare in turn</Button>}
                <Button small onClick={() => setPick(new Set([...pick, ...ss.map((s) => s.id)]))}>Pick these</Button>
              </div>
            )}
            {ss.map((s) => {
              const o = srcOf(s);
              const rights = s.vocal?.sourceType ?? 'unknown';
              return (
                <div key={s.id} style={{ ...row, fontSize: 12, background: now === s.id ? 'rgba(0,255,156,0.1)' : undefined }}>
                  <input type="checkbox" checked={pick.has(s.id)} onChange={() => toggle(s.id)} aria-label={`pick ${s.name}`} />
                  <Button small onClick={() => void hear(s)}>play</Button>
                  <span style={{ minWidth: 150 }}>{s.vocal?.ipaSymbol ? `[${s.vocal.ipaSymbol}] ` : ''}{s.name}</span>
                  <span className="label">{s.duration.toFixed(2)} s · {s.vocal?.category}{s.vocal?.language ? ` · ${s.vocal.language}` : ''}{s.vocal?.speakerLabel ? ` · ${s.vocal.speakerLabel}` : ''}{s.harvest?.context ? ` · in “${s.harvest.context}”` : ''}</span>
                  <span className="label" style={{ color: rights === 'unknown' ? 'var(--danger)' : 'var(--fg-dim)' }}>{rights}{s.vocal?.licence ? ` · ${s.vocal.licence}` : ''}</span>
                  {o && <button onClick={() => useApp.getState().select(o.id)} title="select the recording this came from" style={{ background: 'none', color: 'var(--fg-dim)', border: 0, font: 'inherit', fontSize: 11, cursor: 'pointer', textDecoration: 'underline' }}>from {o.name}{s.harvest ? ` @ ${s.harvest.start.toFixed(2)} s` : ''}</button>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </Panel>
  );
}
