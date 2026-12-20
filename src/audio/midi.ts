/**
 * Listens to pitch-bend on every MIDI input and reports it as -1..1.
 * Returns a stop function, or null if Web MIDI isn't available or access was refused.
 */
export async function listenPitchWheel(onBend: (v: number) => void): Promise<(() => void) | null> {
  if (!('requestMIDIAccess' in navigator)) return null;
  let access: MIDIAccess;
  try {
    access = await navigator.requestMIDIAccess();
  } catch {
    return null;
  }
  const handler = (e: MIDIMessageEvent) => {
    const d = e.data;
    if (!d || d.length < 3) return;
    if ((d[0] & 0xf0) === 0xe0) onBend(((d[2] << 7) | d[1]) / 8192 - 1);
  };
  const attach = () => access.inputs.forEach((i) => (i.onmidimessage = handler));
  attach();
  access.onstatechange = attach;
  return () => {
    access.inputs.forEach((i) => (i.onmidimessage = null));
    access.onstatechange = null;
  };
}
