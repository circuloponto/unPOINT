/**
 * Keeps the sound-map captures across reloads and code edits. Only the settings, measurements and positions are
 * stored, plus each source sound once; on load every capture is rendered again from its settings (a render from the
 * same plan and seed is identical), so the storage stays small.
 */
import { store } from '../db';
import { useCaptures } from '../../state/captures';
import type { Capture, Family } from '../../state/captures';
import { renderPlan, seededIr, revSig } from '../../screens/transform/Clatter';
import type { Item, Plan, RevP } from '../../screens/transform/Clatter';

type ItemRec = Omit<Item, 'buf'>;
interface CapRec {
  id: string; sourceName: string; createdAt: number; seed: number;
  settings: Capture['settings']; features: Capture['features']; position: Capture['position'];
  kept: boolean; tags: string[]; parentId: string | null; origin: Capture['origin'];
  plan: Omit<Plan, 'item'> & { item: ItemRec }; srcKey: string; rev: RevP | null; irSeed: number;
}

/** a key for a source sound made from its audio, so the same sound is stored once */
const srcKeys = new WeakMap<AudioBuffer, string>();
async function srcKeyOf(b: AudioBuffer, sourceId: string): Promise<string> {
  let k = srcKeys.get(b);
  if (!k) {
    const d = b.getChannelData(0);
    let h = 0;
    const step = Math.max(1, Math.floor(d.length / 512));
    for (let i = 0; i < d.length; i += step) h = (Math.imul(h, 31) + Math.round(d[i] * 1e6)) | 0;
    k = `${sourceId}|${b.length}|${b.sampleRate}|${h}`;
    srcKeys.set(b, k);
  }
  // checked every time: the stored sources can be cleared (clear map)
  if (!(await store.hasCapSrc(k))) await store.putCapSrc(k, { sr: b.sampleRate, ch: Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c).slice()) });
  return k;
}

async function recOf(c: Capture): Promise<CapRec> {
  const { buf, ...item } = c.plan.item;
  return {
    id: c.id, sourceName: c.sourceName, createdAt: c.createdAt, seed: c.seed, settings: c.settings, features: c.features, position: c.position,
    kept: c.kept, tags: c.tags, parentId: c.parentId, origin: c.origin,
    plan: { ...c.plan, item }, srcKey: await srcKeyOf(buf, item.sourceId), rev: c.rev ? c.rev.p : null, irSeed: c.settings.reverb?.irSeed ?? 0,
  };
}

const saved = new Map<string, Capture>();
let timer = 0;
/** what is on this computer, for the map screen: sounds restored at load, sounds that could not be, and the last save error */
const info = { restored: 0, lost: 0, error: '' };
export const persistInfo = () => ({ ...info, saved: saved.size });
let flushing = false;
async function flush() {
  if (flushing) { timer = window.setTimeout(() => void flush(), 500); return; }
  flushing = true;
  try {
    const now = useCaptures.getState().captures;
    const ids = new Set(now.map((c) => c.id));
    for (const id of [...saved.keys()]) if (!ids.has(id)) { await store.deleteCapture(id); saved.delete(id); }
    for (const c of now) {
      if (saved.get(c.id) === c) continue;
      try { await store.putCapture((await recOf(c)) as unknown as { id: string } & Record<string, unknown>); saved.set(c.id, c); info.error = ''; }
      catch (e) { console.error('unPOINT: could not save a capture', e); info.error = e instanceof Error ? e.message : String(e); }
    }
  } finally { flushing = false; }
}

let started = false;
function startSaving() {
  if (started) return;
  started = true;
  let fams = useCaptures.getState().families;
  useCaptures.subscribe((st) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void flush(), 250);
    if (st.families !== fams && st.familiesLoaded) { fams = st.families; void store.putSoundmap('families', fams).catch(() => { /* not kept */ }); }
  });
  // leaving or reloading the page: write what is still waiting
  const now = () => { window.clearTimeout(timer); void flush(); };
  window.addEventListener('pagehide', now);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') now(); });
  void flush();
}

let restoring: Promise<void> | null = null;
/** brings back the captures of earlier sessions (once), then keeps saving every change */
export function restoreCaptures(): Promise<void> {
  if (!restoring) restoring = (async () => {
    try {
      const fams = (await store.getSoundmap('families')) as Family[] | undefined;
      const cur = useCaptures.getState().families;
      useCaptures.setState({ families: [...(fams ?? []), ...cur.filter((f) => !(fams ?? []).some((g) => g.id === f.id))], familiesLoaded: true });
    } catch { useCaptures.setState({ familiesLoaded: true }); }
    try {
      const recs = ((await store.allCaptures()) as unknown as CapRec[]).sort((a, b) => a.createdAt - b.createdAt);
      const have = new Set(useCaptures.getState().captures.map((c) => c.id));
      const srcs = new Map<string, AudioBuffer | null>();
      const irs = new Map<string, AudioBuffer>();
      const st = useCaptures.getState();
      let n = 0;
      for (const r of recs) {
        n++;
        if (have.has(r.id)) continue;
        st.setStatus(`restoring the saved sounds: ${n} / ${recs.length}`);
        try {
          if (!srcs.has(r.srcKey)) {
            const s = await store.getCapSrc(r.srcKey);
            if (s && s.ch.length) {
              const b = new AudioBuffer({ length: s.ch[0].length, numberOfChannels: s.ch.length, sampleRate: s.sr });
              s.ch.forEach((d, c) => b.copyToChannel(d as Float32Array<ArrayBuffer>, c));
              srcKeys.set(b, r.srcKey);
              srcs.set(r.srcKey, b);
            } else srcs.set(r.srcKey, null);
          }
          const buf = srcs.get(r.srcKey);
          if (!buf) { info.lost++; continue; }
          const plan = { ...r.plan, item: { ...r.plan.item, buf } } as Plan;
          let rev: Capture['rev'] = null;
          if (r.rev) {
            const k = `${revSig(r.rev)}|${r.irSeed}|${buf.sampleRate}`;
            if (!irs.has(k)) irs.set(k, seededIr(new OfflineAudioContext(2, 1, buf.sampleRate), r.rev, r.irSeed));
            rev = { p: r.rev, ir: irs.get(k)! };
          }
          const [buffer, bufferMoving] = await Promise.all([renderPlan(plan, r.seed, false, null), renderPlan(plan, r.seed, true, rev)]);
          const c: Capture = { id: r.id, sourceName: r.sourceName, createdAt: r.createdAt, seed: r.seed, settings: r.settings, features: r.features, position: r.position, kept: r.kept, tags: r.tags ?? [], parentId: r.parentId ?? null, origin: r.origin, plan, rev, buffer, bufferMoving };
          saved.set(c.id, c);
          useCaptures.getState().add(c);
          info.restored++;
        } catch (e) { console.error('unPOINT: could not restore a capture', e); info.lost++; info.error = e instanceof Error ? e.message : String(e); }
      }
    } catch (e) {
      console.error('unPOINT: could not read the saved captures', e);
      info.error = `could not read the saved sounds: ${e instanceof Error ? e.message : String(e)}`;
    }
    useCaptures.getState().setStatus(null);
    startSaving();
  })();
  return restoring;
}
