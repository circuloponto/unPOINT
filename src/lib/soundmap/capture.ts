/** Makes a capture from a plan outside Clatter (variations and bridges on the map): rendered without and with movement, analysed, added. */
import { captureId, isSilent, useCaptures } from '../../state/captures';
import type { Capture } from '../../state/captures';
import { balanceChain, renderPlan, settingsOf } from '../../screens/transform/Clatter';
import type { Plan } from '../../screens/transform/Clatter';
import { ensureAnalysed } from './analyse';

export async function captureFromPlan(plan0: Plan, seed: number, like: Capture, origin: Capture['origin'], parentId: string | null): Promise<Capture | null> {
  // a change to the effect settings changes the loudness: measured and brought back, as in Clatter
  const plan = plan0.fx.length || plan0.noise ? await balanceChain(plan0) : plan0;
  const [buffer, bufferMoving] = await Promise.all([renderPlan(plan, seed, false, null), renderPlan(plan, seed, true, like.rev)]);
  if (isSilent({ buffer, bufferMoving })) return null;
  const c: Capture = {
    id: captureId(), sourceName: plan.item.name, createdAt: Date.now(), seed,
    settings: settingsOf(plan, like.rev?.p ?? null, like.settings.reverb?.irSeed ?? 0),
    buffer, bufferMoving, features: null, position: null, kept: false, tags: [], parentId, origin, plan, rev: like.rev,
  };
  useCaptures.getState().add(c);
  ensureAnalysed();
  return c;
}
