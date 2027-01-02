/** "My scale": the pitches a person chose for the processes that are tuned, as cents above the base (0 200 386 702 …). */
const KEY = 'unpoint.soundmagic.scale';
export const DEFAULT_SCALE = '0 200 400 700 900';

export function parseScale(text: string): number[] {
  const out = text.split(/[\s,;]+/).map(Number).filter((x) => Number.isFinite(x) && x >= 0 && x < 1200);
  return [...new Set(out)].sort((a, b) => a - b).slice(0, 64);
}
export function scaleText(): string {
  try { return (typeof localStorage !== 'undefined' && localStorage.getItem(KEY)) || DEFAULT_SCALE; } catch { return DEFAULT_SCALE; }
}
export function saveScale(text: string) { try { localStorage.setItem(KEY, text); } catch { /* storage full */ } }
export function myScale(): number[] { const s = parseScale(scaleText()); return s.length ? s : parseScale(DEFAULT_SCALE); }

/** how a value is shown, by the unit the engine gives for it */
export function show(unit: string, v: number): string {
  switch (unit) {
    case '%': return `${Math.round(v * 100)}%`;
    case 's': return v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`;
    case 'ms': return `${v.toFixed(v < 10 ? 1 : 0)} ms`;
    case 'Hz': return v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${v.toFixed(v < 10 ? 2 : 0)} Hz`;
    case 'dB': return v <= -99.5 ? 'off' : `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
    case 'ct': return `${v > 0 ? '+' : ''}${Math.round(v)} cents`;
    case 'st': return `${v > 0 ? '+' : ''}${v.toFixed(2)} st`;
    case 'x': return `× ${v.toFixed(2)}`;
    case 'oct': return `${v.toFixed(2)} oct`;
    case 'win': return `${Math.round(v)} windows`;
    case 'bins': return `${Math.round(v)} bins`;
    case 'bins/s': return `${Math.round(v)} bins/s`;
    default: return Number.isInteger(v) ? String(v) : v.toFixed(3);
  }
}
