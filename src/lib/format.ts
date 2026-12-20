/** 00:03.66 style timecode */
export function timecode(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.floor(rest);
  const cs = Math.floor((rest - whole) * 100);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(m)}:${p(whole)}.${p(cs)}`;
}

export function secs(seconds: number): string {
  return `${seconds.toFixed(1)} s`;
}

export function uid(): string {
  return crypto.randomUUID();
}
