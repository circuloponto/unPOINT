import { processModulated } from './lfo';
import { moduleById } from './modules';
import type { Audio, Env, ModuleInstance } from './types';

export const MAX_SECONDS = 600;

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Runs a chain over a sound, one module at a time. Pure: no DOM, no audio context, so it runs
 * the same on the main thread or inside the render worker. Disabled modules are skipped.
 * `extras` holds the audio of any library sounds the chain refers to (second sources).
 */
export async function runChain(
  source: Audio,
  chain: ModuleInstance[],
  warmth: number,
  extras: Record<string, Audio>,
  onProgress: (fraction: number, label: string) => void,
): Promise<Audio> {
  const env: Env = { warmth, getAudio: async (id) => extras[id] ?? null };
  const steps = chain.filter((m) => m.enabled);
  let audio = source;
  const notes: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    const def = moduleById(steps[i].moduleId);
    if (!def) continue;
    onProgress(i / steps.length, def.name);
    await tick();
    const before = audio.ch[0].length / audio.sr;
    audio =
      steps[i].mods && Object.keys(steps[i].mods!).length
        ? await processModulated(def, steps[i], audio, env)
        : await def.process(audio, steps[i].params, env);
    const g = steps[i].gain ?? 0;
    if (Math.abs(g) > 0.01) {
      const k = Math.pow(10, g / 20);
      audio = { ...audio, ch: audio.ch.map((c) => c.map((v) => v * k)) };
    }
    notes.push(`${def.name} ${before.toFixed(1)}→${(audio.ch[0].length / audio.sr).toFixed(1)} s`);
    if (audio.ch[0].length / audio.sr > MAX_SECONDS) {
      throw new Error(`${def.name}: result is longer than ${MAX_SECONDS / 60} minutes`);
    }
  }
  onProgress(1, 'done');
  return { ...audio, notes };
}
