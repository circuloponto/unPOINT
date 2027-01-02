/* Spectral processes after Michael Norris's SoundMagic Spectral, rebuilt from its user documentation (June 2016).
   This is new code written from the manual's descriptions, not a port of the plug-ins: where the manual does not say how
   a thing is done, the choice made here is noted at the process.

   How it works, as the manual describes it: the sound is cut into overlapping windows, each window is turned into bins
   (an FFT of a size you choose), a process changes the bins, and the result is turned back into sound. Four windows overlap.
   Phases are not unwrapped; "Randomise phases" trades the ringing of held bins for a smear.

   The same file runs offline (the effects in the chain) and live (the instrument's audio worklet), so it has no imports
   and a single export line at the end. */

const TAU = Math.PI * 2;
const rnd = Math.random, bi = () => Math.random() * 2 - 1;
const db = (x) => Math.pow(10, x / 20);
const lim = (v, a, b) => (v < a ? a : v > b ? b : v);

const SCALES = {
  chromatic: { name: 'Chromatic', c: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100] },
  major: { name: 'Major', c: [0, 200, 400, 500, 700, 900, 1100] },
  minor: { name: 'Minor', c: [0, 200, 300, 500, 700, 800, 1000] },
  pentatonic: { name: 'Pentatonic', c: [0, 200, 400, 700, 900] },
  minorpent: { name: 'Minor pentatonic', c: [0, 300, 500, 700, 1000] },
  wholetone: { name: 'Whole tone', c: [0, 200, 400, 600, 800, 1000] },
  octatonic: { name: 'Octatonic', c: [0, 200, 300, 500, 600, 800, 900, 1100] },
  fifths: { name: 'Fifths', c: [0, 700] },
  octaves: { name: 'Octaves', c: [0] },
  just: { name: 'Just major', c: [0, 204, 386, 498, 702, 884, 1088] },
  harmonic: { name: 'Harmonics 8 to 15', c: [0, 204, 386, 551, 702, 841, 969, 1088] },
  slendro: { name: 'Slendro (five equal)', c: [0, 240, 480, 720, 960] },
  pelog: { name: 'Pelog', c: [0, 120, 270, 540, 670, 785, 950] },
  quarter: { name: 'Quarter tones', c: Array.from({ length: 24 }, (_, i) => i * 50) },
  custom: { name: 'My scale', c: [0, 200, 400, 700, 900] },
};
const SCALE_OPTS = Object.keys(SCALES).map((k) => [k, SCALES[k].name]);
const VARY = [['none', 'steady'], ['amp', 'follows the loudness'], ['inv', 'against the loudness'], ['lfo', 'slow wave'], ['rand', 'random']];
const ONOFF = [['off', 'off'], ['on', 'on']];
const TRANS = [['stacked', 'stacked'], ['chord', 'chord'], ['harmonics', 'harmonics']];

/* p: [key, label, min, max, step, default, unit]; s: [key, label, default, options] */
const FX = [
  { id: 'averaging', cat: 'Smoothing', name: 'Spectral averaging', fft: 2048, rand: true,
    about: 'Each bin is replaced by its average over a number of windows. The more windows, the smoother: attacks dissolve and the colour stays.',
    p: [['frames', 'Number of windows', 1, 100, 1, 12, 'win']] },
  { id: 'blurring', cat: 'Smoothing', name: 'Spectral blurring', fft: 2048, rand: true,
    about: 'The change of each bin from one window to the next is slowed down, so the sound smears progressively. Blur variance ties the amount to the loudness, a slow wave or chance.',
    p: [['blur', 'Blur amount', 0, 1, 0.01, 0.6, '%'], ['vdepth', 'Blur variance', 0, 1, 0.01, 0, '%'], ['vrate', 'Variance rate', 0.02, 10, 0.01, 0.3, 'Hz']],
    s: [['vtype', 'Variance', 'none', VARY]] },
  { id: 'dronemaker', cat: 'Smoothing', name: 'Spectral DroneMaker', fft: 8192, rand: true,
    about: 'Turns any sound into a slowly changing drone: each bin glides between levels sampled at a distance in time. Before that the sound can be tuned by a bank of comb filters on a scale you choose; bins under the gate level are left out; a flanger can move the result.',
    p: [['interp', 'Interpolation length', 0.05, 10, 0.01, 1.2, 's'], ['interpvar', 'Length variance', 0, 5, 0.01, 0.4, 's'], ['gate', 'Gate level', -100, 0, 1, -100, 'dB'],
      ['comb', 'Comb filterbank level', 0, 1, 0.01, 0, '%'], ['fund', 'Comb fundamental', 20, 880, 1, 110, 'Hz'], ['octaves', 'Number of octaves', 1, 6, 1, 3, ''], ['res', 'Filter resonance', 0, 0.99, 0.01, 0.9, '%'],
      ['flange', 'Flanger amount', 0, 1, 0.01, 0, '%'], ['fdepth', 'Flanger depth', 0.1, 20, 0.1, 4, 'ms'], ['frate', 'Flanger rate', 0.01, 5, 0.01, 0.1, 'Hz']],
    s: [['peak', 'Use peak amplitudes', 'off', ONOFF], ['scale', 'Scale', 'pentatonic', SCALE_OPTS]] },
  { id: 'freezing', cat: 'Sustaining', name: 'Spectral freezing', fft: 2048, rand: false,
    about: 'Also called spectral accumulation. Each bin is held at its peak until a higher peak comes. Freeze factor lets the held level decay: at 100 % it never does.',
    p: [['freeze', 'Freeze factor', 0, 1, 0.001, 0.9, '%'], ['thr', 'Threshold', -100, 0, 1, -50, 'dB']],
    s: [['usethr', 'Use the threshold', 'off', ONOFF], ['zero', 'Zero bins under the threshold', 'off', ONOFF]] },
  { id: 'gatehold', cat: 'Sustaining', name: 'Spectral gate and hold', fft: 2048, rand: false,
    about: 'A bin that crosses the threshold is frozen for a set time, with an optional decay, then falls silent for a moment before it can be caught again. Held bins can be moved up or down.',
    p: [['thr', 'Threshold', -100, 0, 1, -40, 'dB'], ['hold', 'Hold duration', 0.02, 10, 0.01, 0.8, 's'], ['holdvar', 'Hold variance', 0, 5, 0.01, 0.4, 's'], ['decay', 'Decay factor', 0, 1, 0.01, 0.5, '%'],
      ['silence', 'Silence after a hold', 0, 5, 0.01, 0, 's'], ['shift', 'Bin shift of held bins', -200, 200, 1, 0, 'bins']],
    s: [['type', 'Gate type', 'above', [['above', 'bins above the threshold'], ['below', 'bins below the threshold']]], ['zero', 'Zero partials under the threshold', 'on', ONOFF]] },
  { id: 'weave', cat: 'Sustaining', name: 'Spectral weave', fft: 4096, rand: false,
    about: 'Waits until the sound stays above a level and is stable, then samples one window and keeps it as a thread: a sustained sound that fades in and out again and again. Several threads live at once and weave.',
    p: [['thr', 'Threshold', -80, 0, 1, -36, 'dB'], ['threads', 'Number of threads', 1, 12, 1, 5, ''], ['life', 'Thread life', 0.5, 120, 0.5, 20, 's'], ['stab', 'Max stability', 0.5, 24, 0.5, 6, 'dB'], ['stablen', 'Min stability length', 0, 2, 0.01, 0.08, 's'],
      ['hold', 'Hold length', 0.1, 30, 0.1, 4, 's'], ['holdvar', 'Hold length variance', 0, 15, 0.1, 2, 's'], ['fade', 'Fade in and out', 0, 1, 0.01, 1, '%'], ['sil', 'Silence length', 0, 20, 0.1, 1, 's'], ['silvar', 'Silence variance', 0, 10, 0.1, 1, 's'],
      ['holdout', 'Hold out length', 0, 10, 0.05, 0.5, 's'], ['pulse', 'Pulse frequency', 0, 20, 0.05, 0, 'Hz'], ['pulseg', 'Pulse gain', 0, 1, 0.01, 0.5, '%'], ['dry', 'Original sound', 0, 1, 0.01, 0, '%']] },
  { id: 'shimmer', cat: 'Excitement', name: 'Spectral shimmer', fft: 1024, rand: false,
    about: 'Shimmer, jitter, sparkle, pulsation or sizzle: random level changes on a share of the bins, a pulsation wave that travels across the spectrum, and a delay that differs from bin to bin.',
    p: [['jitter', 'Jitter amount', 0, 1, 0.01, 0.5, '%'], ['above', 'Jitter only above', 0, 12000, 10, 0, 'Hz'], ['jlo', 'Low-frequency jitter', 0, 48, 0.5, 6, 'dB'], ['jhi', 'High-frequency jitter', 0, 48, 0.5, 24, 'dB'],
      ['jgate', 'Jitter gate level', -100, 0, 1, -100, 'dB'], ['jhold', 'Jitter hold', 1, 60, 1, 2, 'win'],
      ['pmax', 'Pulse level max', -24, 12, 0.5, 0, 'dB'], ['pmin', 'Pulse level min', -80, 0, 1, -30, 'dB'], ['pwidth', 'Pulse width', 2, 400, 1, 40, 'bins'], ['prate', 'Pulse rate', -200, 200, 1, 20, 'bins/s'],
      ['delay', 'Delay variance', 0, 2.5, 0.01, 0, 's']],
    s: [['ptype', 'Amplitude pulse', 'none', [['none', 'none'], ['square', 'square'], ['sin', 'sine']]], ['dtype', 'Delay type', 'up', [['up', 'sweep up'], ['down', 'sweep down'], ['random', 'random']]]] },
  { id: 'shuffle', cat: 'Excitement', name: 'Spectral shuffle', fft: 1024, rand: false,
    about: 'Blocks of bins are moved at random to other places in the spectrum. "Reshuffle every" is not in the manual: it sets how long one arrangement lasts.',
    p: [['factor', 'Shuffle factor', 0, 1, 0.01, 0.4, '%'], ['range', 'Shuffle range', 1, 800, 1, 60, 'bins'], ['group', 'Bins per group', 1, 200, 1, 8, 'bins'], ['every', 'Reshuffle every', 0.01, 10, 0.01, 0.5, 's']] },
  { id: 'pulsing', cat: 'Excitement', name: 'Spectral pulsing', fft: 1024, rand: false,
    about: 'Switches bins on and off in a pulsating way. The on and off times are set for the lowest bin, then multiplied going up the spectrum and again as time goes by, between a minimum and a maximum.',
    p: [['on', 'On duration', 0.01, 5, 0.01, 0.2, 's'], ['off', 'Off duration', 0.01, 5, 0.01, 0.2, 's'], ['onf', 'On multiplier, frequency', 0.1, 10, 0.01, 2, 'x'], ['offf', 'Off multiplier, frequency', 0.1, 10, 0.01, 0.5, 'x'],
      ['ont', 'On multiplier, time', 0.5, 2, 0.01, 1, 'x'], ['offt', 'Off multiplier, time', 0.5, 2, 0.01, 1, 'x'],
      ['onmin', 'Min on duration', 0.005, 5, 0.005, 0.02, 's'], ['onmax', 'Max on duration', 0.01, 10, 0.01, 2, 's'], ['offmin', 'Min off duration', 0.005, 5, 0.005, 0.02, 's'], ['offmax', 'Max off duration', 0.01, 10, 0.01, 2, 's']],
    s: [['modulo', 'Modulo type', 'ping', [['ping', 'ping-pong between min and max'], ['wrap', 'wrap round']]]] },
  { id: 'harmonizer', cat: 'Pitch', name: 'Spectral harmonizer', fft: 2048, rand: false,
    about: 'The spectrum is transposed by up to three intervals and mixed with the original. Each interval can be repeated: stacked on itself, as a chord through the octaves, or as a series of harmonics.',
    p: [['i1', 'Interval 1', -2400, 2400, 1, 700, 'ct'], ['i2', 'Interval 2', -2400, 2400, 1, 0, 'ct'], ['i3', 'Interval 3', -2400, 2400, 1, 0, 'ct'], ['count', 'Transpositions per interval', 1, 6, 1, 1, ''],
      ['level', 'Level of the transpositions', 0, 1, 0.01, 0.7, '%'], ['orig', 'Original sound', 0, 1, 0.01, 1, '%']],
    s: [['trans', 'Transposition type', 'stacked', TRANS]] },
  { id: 'binshift', cat: 'Pitch', name: 'Spectral bin shift', fft: 1024, rand: false,
    about: 'Moves the whole spectrum up or down by a number of bins. Bins are equally spaced, so harmonics stop being harmonics: strange, distant spectra. Instantaneous feedback shifts the result again within the same window.',
    p: [['bins', 'Bins to shift', -400, 400, 1, 12, 'bins'], ['inst', 'Number of instant feedbacks', 0, 12, 1, 0, ''], ['instg', 'Instant feedback level', 0, 1, 0.01, 0.6, '%']],
    s: [['rotate', 'Rotate', 'off', ONOFF]] },
  { id: 'pitchshift', cat: 'Pitch', name: 'Spectral pitch shift', fft: 2048, rand: false,
    about: 'A pitch shift in which the peaks of the spectrum are found and moved one by one (after Laroche and Dolson). With "Use bins to shift" every peak moves by the same number of bins, which is inharmonic.',
    p: [['shift', 'Pitch shift', -24, 24, 0.01, 7, 'st'], ['bins', 'Bins to shift', -400, 400, 1, 10, 'bins']],
    s: [['usebins', 'Use bins to shift', 'off', ONOFF], ['rotate', 'Rotate', 'off', ONOFF]] },
  { id: 'stretch', cat: 'Pitch', name: 'Spectral stretch', fft: 2048, rand: false,
    about: 'Inharmonic stretches: each peak at frequency w moves to beta × w + alpha × w². Beta variance ties beta to the loudness, a slow wave or chance.',
    p: [['alpha', 'Alpha stretch', -1, 1, 0.001, 0.15, ''], ['beta', 'Beta stretch', 0.25, 4, 0.001, 1, 'x'], ['vdepth', 'Beta variance', 0, 1, 0.01, 0, '%'], ['vrate', 'Variance rate', 0.02, 10, 0.01, 0.3, 'Hz']],
    s: [['vtype', 'Variance', 'none', VARY]] },
  { id: 'tracing', cat: 'Filtering', name: 'Spectral tracing', fft: 2048, rand: false,
    about: 'Keeps only the loudest bins and removes the others. It can also keep the softest, or the bins above or below a threshold.',
    p: [['bins', 'Number of bins', 1, 400, 1, 24, 'bins'], ['thr', 'Threshold', -100, 0, 1, -40, 'dB']],
    s: [['type', 'Tracing type', 'loud', [['loud', 'keep the loudest'], ['soft', 'keep the softest'], ['above', 'keep bins above the threshold'], ['below', 'keep bins below the threshold']]]] },
  { id: 'filterbank', cat: 'Filtering', name: 'Spectral filterbank', fft: 4096, rand: false,
    about: 'A bank of extremely narrow, very pure band-pass filters. Their pitches follow a scale you choose, or an interval repeated from the base frequency (stacked, as a chord, or as harmonics). Side bins widen each filter.',
    p: [['count', 'Number of filters', 1, 64, 1, 16, ''], ['base', 'Base frequency', 20, 2000, 1, 110, 'Hz'], ['interval', 'Interval', 10, 2400, 1, 700, 'ct'], ['hgain', 'Harmonic gain', -12, 0, 0.1, -1, 'dB'],
      ['side', 'Side bins', 0, 12, 1, 1, 'bins'], ['sidegain', 'Side bin gain', -30, 0, 0.5, -9, 'dB']],
    s: [['scale', 'Pitches', 'interval', [['interval', 'from the interval below'], ...SCALE_OPTS]], ['trans', 'Transposition type', 'stacked', TRANS]] },
  { id: 'gliding', cat: 'Filtering', name: 'Spectral gliding filters', fft: 2048, rand: false,
    about: 'A series of narrow filters that are born, glide in pitch for a while and die, with silences between.',
    p: [['count', 'Number of filters', 1, 32, 1, 8, ''], ['width', 'Filter width', 1, 60, 1, 4, 'bins'], ['start', 'Start frequency', 40, 8000, 1, 400, 'Hz'], ['startvar', 'Start frequency variation', 0, 4, 0.01, 2, 'oct'],
      ['glide', 'Pitch glide per second', -2400, 2400, 1, 200, 'ct'], ['glidevar', 'Pitch glide variation', 0, 2400, 1, 400, 'ct'], ['dur', 'Filter duration', 0.1, 30, 0.1, 4, 's'], ['durvar', 'Filter duration variation', 0, 15, 0.1, 2, 's'],
      ['sil', 'Silence duration', 0, 10, 0.05, 0.2, 's'], ['silvar', 'Silence duration variation', 0, 10, 0.05, 0.2, 's']] },
  { id: 'granulation', cat: 'Texturizing', name: 'Spectral granulation', fft: 1024, rand: false,
    about: 'Grains of the spectrum (a range of bins for a length of time) are taken and delayed, each by its own amount, and can be moved up or down and faded in and out. Density is the share of grains that sound.',
    p: [['len', 'Grain length', 0.02, 4, 0.01, 0.3, 's'], ['lenvar', 'Grain length variance', 0, 2, 0.01, 0.15, 's'], ['delay', 'Grain delay', 0, 2.5, 0.01, 0.4, 's'], ['delayvar', 'Grain delay variance', 0, 2.5, 0.01, 0.4, 's'],
      ['shift', 'Bin shift', -200, 200, 1, 0, 'bins'], ['shiftvar', 'Bin shift variance', 0, 200, 1, 0, 'bins'], ['group', 'Bins per grain', 1, 400, 1, 12, 'bins'], ['fade', 'Fade amount', 0, 1, 0.01, 0.6, '%'], ['density', 'Density', 0, 1, 0.01, 0.8, '%']] },
  { id: 'emergence', cat: 'Partials', name: 'Spectral emergence', fft: 2048, rand: false,
    about: 'The partials of the sound are tracked and each one is faded in, held and faded out, which gives a strange pulsating sound. Left and right are tracked apart, so the sound often seems to turn.',
    p: [['fadein', 'Fade in', 0, 400, 1, 40, 'win'], ['hold', 'Hold', 0, 400, 1, 20, 'win'], ['fadeout', 'Fade out', 0, 400, 1, 40, 'win'], ['fuzz', 'Fuzziness', 0, 12, 1, 2, 'bins'], ['maxbins', 'Max bins per partial', 1, 80, 1, 80, 'bins']],
    s: [['recycle', 'Recycle faded peaks', 'on', ONOFF]] },
  { id: 'partialglide', cat: 'Partials', name: 'Spectral partial glide', fft: 2048, rand: false,
    about: 'The partials of the sound are tracked and each one glides in pitch at its own speed, so partials can glide in opposite directions. "Glide range" is not in the manual: a partial that has glided that far starts again.',
    p: [['rate', 'Pitch shift per second', -2400, 2400, 1, 150, 'ct'], ['ratevar', 'Pitch shift variance', 0, 2400, 1, 300, 'ct'], ['mirror', 'Mirror bin', 0, 2000, 1, 0, 'bins'], ['fadein', 'Fade in', 0, 100, 1, 4, 'win'],
      ['range', 'Glide range', 100, 4800, 10, 2400, 'ct'], ['fuzz', 'Fuzziness', 0, 12, 1, 2, 'bins'], ['maxbins', 'Max bins per partial', 1, 80, 1, 80, 'bins']],
    s: [['zerot', 'Zero transients', 'on', ONOFF]] },
  { id: 'chorus', cat: 'Time domain', name: 'Chorus', time: true,
    about: 'A time-varying chorus and flanger: several copies of the sound, each with a delay that moves.',
    p: [['voices', 'Voices', 1, 6, 1, 3, ''], ['rate', 'Rate', 0.01, 8, 0.01, 0.3, 'Hz'], ['depth', 'Depth', 0.05, 25, 0.05, 4, 'ms'], ['base', 'Delay', 0.1, 40, 0.1, 8, 'ms'], ['cfb', 'Feedback', -0.95, 0.95, 0.01, 0.2, '']] },
  { id: 'grainstreamer', cat: 'Time domain', name: 'Grain streamer', time: true,
    about: 'Captures a grain of the sound now and then and repeats it. The manual gives only that sentence; the controls here are this version\'s own.',
    p: [['every', 'Capture every', 0.05, 8, 0.01, 0.6, 's'], ['everyvar', 'Capture variance', 0, 1, 0.01, 0.3, '%'], ['len', 'Grain length', 5, 800, 1, 90, 'ms'], ['repeats', 'Repeats', 1, 64, 1, 8, ''], ['gap', 'Time between repeats', 5, 2000, 1, 120, 'ms'],
      ['gapvar', 'Repeat time variance', 0, 1, 0.01, 0.1, '%'], ['pitch', 'Pitch step per repeat', -12, 12, 0.01, 0, 'st'], ['pitchvar', 'Pitch variance', 0, 12, 0.01, 0, 'st'], ['fall', 'Level step per repeat', -12, 0, 0.1, -2, 'dB'], ['spread', 'Stereo spread', 0, 1, 0.01, 0.5, '%']] },
  { id: 'superfilterbank', cat: 'Time domain', name: 'SuperFilterbank', time: true,
    about: 'A bank of band-pass filters made in the ordinary way (not with bins), on a scale you choose, with a choice of filter: comb, biquad or Butterworth.',
    p: [['base', 'Base frequency', 20, 2000, 1, 110, 'Hz'], ['octaves', 'Number of octaves', 1, 7, 1, 4, ''], ['res', 'Resonance', 0, 1, 0.001, 0.8, '%'], ['hgain', 'Harmonic gain', -12, 0, 0.1, -1, 'dB']],
    s: [['type', 'Filter type', 'biquad', [['comb', 'comb'], ['biquad', 'biquad'], ['butter', 'Butterworth']]], ['scale', 'Scale', 'pentatonic', SCALE_OPTS]] },
];
const BYID = {}; for (const f of FX) BYID[f.id] = f;
const FFTS = ['256', '512', '1024', '2048', '4096', '8192', '16384'].map((n) => [n, n]);

/** every control of one process: its own, then the ones all processes share */
function params(id) {
  const f = BYID[id] || FX[0];
  const p = [...f.p], s = [...(f.s || [])];
  if (!f.time) {
    s.push(['fft', 'FFT size', String(f.fft), FFTS], ['rand', 'Randomise phases', f.rand ? 'on' : 'off', ONOFF]);
    p.push(['bright', 'Brightness', -1, 1, 0.01, 0, ''], ['lo', 'Low bin cutoff', 0, 5000, 1, 0, 'Hz'], ['hi', 'High bin cutoff', 200, 22050, 10, 22050, 'Hz'], ['fb', 'Feedback', 0, 0.95, 0.01, 0, '%']);
  }
  p.push(['mix', 'Mix', 0, 1, 0.01, 1, '%'], ['gain', 'Gain', -36, 12, 0.5, 0, 'dB']);
  return { p, s };
}
function defaults(id) { const q = params(id), v = {}; for (const a of q.p) v[a[0]] = a[5]; for (const a of q.s) v[a[0]] = a[2]; return v; }

class FFT {
  constructor(n) {
    this.n = n; this.rev = new Uint32Array(n); const b = Math.round(Math.log2(n));
    for (let i = 0; i < n; i++) { let r = 0; for (let j = 0; j < b; j++) r |= ((i >> j) & 1) << (b - 1 - j); this.rev[i] = r; }
    this.c = new Float32Array(n >> 1); this.s = new Float32Array(n >> 1);
    for (let i = 0; i < n >> 1; i++) { this.c[i] = Math.cos(TAU * i / n); this.s[i] = Math.sin(TAU * i / n); }
  }
  run(re, im, inv) {
    const n = this.n, rev = this.rev, C = this.c, S = this.s;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) {
      const h = len >> 1, st = n / len;
      for (let i = 0; i < n; i += len) for (let j = 0, k = 0; j < h; j++, k += st) {
        const wr = C[k], wi = inv ? S[k] : -S[k], a = i + j, b = a + h, xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
    if (inv) { const q = 1 / n; for (let i = 0; i < n; i++) { re[i] *= q; im[i] *= q; } }
  }
}

/* ------------------------------------------------------------------ helpers on one window of bins */
function mags(c, re, im, H) { const m = c.mag; for (let k = 0; k <= H; k++) m[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]); return m; }
/* give a bin a new level and keep its phase; a bin that had no level gets a phase by chance */
function setMag(re, im, k, old, nw) {
  if (old > 1e-12) { const g = nw / old; re[k] *= g; im[k] *= g; }
  else if (nw > 0) { const a = rnd() * TAU; re[k] = nw * Math.cos(a); im[k] = nw * Math.sin(a); }
  else { re[k] = 0; im[k] = 0; }
}
/* a parameter tied to the loudness, a slow wave or chance: gives a factor between 1 - depth and 1 */
function vary(E, c, type, depth, rate) {
  if (type === 'none' || !depth) return 1;
  let x;
  if (type === 'amp') x = Math.min(1, c.lev * 3);
  else if (type === 'inv') x = 1 - Math.min(1, c.lev * 3);
  else if (type === 'lfo') x = 0.5 + 0.5 * Math.sin(TAU * rate * c.m * E.dt);
  else { c.vt -= E.dt * rate; if (c.vt <= 0) { c.vt += 1; if (c.vt < 0) c.vt = 1; c.va = c.vb; c.vb = rnd(); } x = c.vb + (c.va - c.vb) * c.vt; }
  return 1 - depth * (1 - x);
}
/* the peaks of the spectrum, each with the region of bins that belongs to it (up to the dips on either side) */
function findPeaks(E, m, H) {
  const pk = E.pk, pl = E.pl, pr = E.pr; let mx = 0, n = 0;
  for (let k = 0; k <= H; k++) if (m[k] > mx) mx = m[k];
  const fl = Math.max(mx * 2e-4, 1e-9);
  for (let k = 1; k < H && n < pk.length; k++) if (m[k] > fl && m[k] > m[k - 1] && m[k] >= m[k + 1]) pk[n++] = k;
  for (let p = 0; p < n; p++) {
    if (p === 0) pl[0] = 0;
    if (p === n - 1) { pr[p] = H; break; }
    let lo = pk[p], lv = m[lo];
    for (let k = pk[p] + 1; k < pk[p + 1]; k++) if (m[k] < lv) { lv = m[k]; lo = k; }
    pr[p] = lo; pl[p + 1] = lo + 1;
    if (pl[p + 1] > pk[p + 1]) pl[p + 1] = pk[p + 1];
  }
  E.np = n; return n;
}
/* move every peak region by its own amount of bins (fn gives it, with fractions); the phase of each region is turned
   a little more in every window, which is what makes the moved partial sound at its new pitch */
function shiftPeaks(E, re, im, H, fn, acc, g, rotate, tr, ti) {
  const n = E.np, pk = E.pk, pl = E.pl, pr = E.pr, W = H + 1;
  for (let p = 0; p < n; p++) {
    const kp = pk[p], d = Math.round(fn(kp)), a = acc[kp], cs = Math.cos(a) * g, sn = Math.sin(a) * g;
    for (let k = pl[p]; k <= pr[p]; k++) {
      let t = k + d; if (t < 0 || t > H) { if (!rotate) continue; t = ((t % W) + W) % W; }
      tr[t] += re[k] * cs - im[k] * sn; ti[t] += re[k] * sn + im[k] * cs;
    }
  }
  for (let k = 0; k <= H; k++) { let a = acc[k] + (TAU / 4) * fn(k); a -= TAU * Math.floor(a / TAU); acc[k] = a; }
}
/* partials followed from window to window: a peak within "fuzz" bins of a peak of the window before is the same partial */
function track(E, c, H, fuzz) {
  const T = c.trk || (c.trk = { at: new Int32Array(H + 1).fill(-1), list: [], bins: [] });
  const n = E.np, pk = E.pk, list = [], bins = [], old = T.list, at = T.at;
  for (let p = 0; p < n; p++) {
    const kp = pk[p]; let f = -1;
    for (let d = 0; d <= fuzz && f < 0; d++) { if (kp - d >= 0 && at[kp - d] >= 0) f = kp - d; else if (kp + d <= H && at[kp + d] >= 0) f = kp + d; }
    let t;
    if (f >= 0) { t = old[at[f]]; at[f] = -1; t.age++; } else t = { age: 0, k0: kp, acc: 0, r: bi(), base: 0 };
    t.k = kp; list.push(t); bins.push(kp);
  }
  for (const b of T.bins) at[b] = -1;
  for (let p = 0; p < n; p++) at[bins[p]] = p;
  T.list = list; T.bins = bins; return list;
}
/* the frames of the last few seconds, for processes that read the past */
function history(E, c, re, im, H) {
  const W = H + 1; let h = c.hist;
  if (!h) { const F = Math.ceil(3 / E.dt) + 2; h = c.hist = { F, re: new Float32Array(F * W), im: new Float32Array(F * W), i: 0 }; }
  h.i = (h.i + 1) % h.F; const o = h.i * W;
  for (let k = 0; k <= H; k++) { h.re[o + k] = re[k]; h.im[o + k] = im[k]; }
  return h;
}
function notes(base, cents, octaves, top, max) {
  const out = []; const cs = cents && cents.length ? cents : [0];
  for (let o = 0; o < octaves; o++) for (const c of cs) { const f = base * Math.pow(2, o + c / 1200); if (f >= 16 && f < top && out.length < max) out.push(f); }
  return out;
}

/* ------------------------------------------------------------------ the spectral processes */
const RUN = {
  averaging(E, c, re, im, H) {
    const F = Math.max(1, Math.round(E.v.frames)), W = H + 1; let s = c.s;
    if (!s || s.F !== F) s = c.s = { F, h: new Float32Array(F * W), sum: new Float64Array(W), i: 0 };
    const m = mags(c, re, im, H), o = s.i * W;
    for (let k = 0; k <= H; k++) { s.sum[k] += m[k] - s.h[o + k]; s.h[o + k] = m[k]; setMag(re, im, k, m[k], Math.max(0, s.sum[k]) / F); }
    s.i = (s.i + 1) % F;
  },
  blurring(E, c, re, im, H) {
    const v = E.v, s = c.s || (c.s = { y: new Float32Array(H + 1) }), m = mags(c, re, im, H);
    const amt = lim(v.blur * vary(E, c, v.vtype, v.vdepth, v.vrate), 0, 1), a = amt <= 0 ? 0 : Math.exp(-E.dt / (0.005 * Math.pow(2000, amt)));
    for (let k = 0; k <= H; k++) { s.y[k] = m[k] + (s.y[k] - m[k]) * a; setMag(re, im, k, m[k], s.y[k]); }
  },
  dronemaker(E, c, re, im, H) {
    const v = E.v, W = H + 1, m = mags(c, re, im, H), peak = v.peak === 'on', gate = v.gate <= -99.5 ? 0 : db(v.gate) * E.ref;
    let s = c.s; if (!s) { s = c.s = { a: new Float32Array(W), b: new Float32Array(W), pk: new Float32Array(W), t: new Int32Array(W), len: new Int32Array(W) }; for (let k = 0; k <= H; k++) { s.len[k] = 1 + Math.floor(rnd() * Math.max(1, v.interp / E.dt)); s.b[k] = m[k]; } }
    for (let k = 0; k <= H; k++) {
      if (m[k] > s.pk[k]) s.pk[k] = m[k];
      if (++s.t[k] >= s.len[k]) {
        let nx = peak ? s.pk[k] : m[k]; if (nx < gate) nx = 0;
        s.a[k] = s.b[k]; s.b[k] = nx; s.pk[k] = 0; s.t[k] = 0; s.len[k] = Math.max(1, Math.round(Math.max(0.02, v.interp + v.interpvar * bi()) / E.dt));
      }
      setMag(re, im, k, m[k], s.a[k] + (s.b[k] - s.a[k]) * s.t[k] / s.len[k]);
    }
  },
  freezing(E, c, re, im, H) {
    const v = E.v, s = c.s || (c.s = { h: new Float32Array(H + 1) }), m = mags(c, re, im, H), use = v.usethr === 'on', thr = db(v.thr) * E.ref, zero = use && v.zero === 'on';
    const ff = lim(v.freeze, 0, 1), dec = ff >= 0.9995 ? 1 : Math.pow(10, -3 * E.dt / (0.05 / ((1 - ff) * (1 - ff))));
    for (let k = 0; k <= H; k++) {
      let h = s.h[k] * dec;
      if (m[k] > h && (!use || m[k] > thr)) h = m[k];
      s.h[k] = h;
      setMag(re, im, k, m[k], h > m[k] ? h : zero && m[k] < thr ? 0 : m[k]);
    }
  },
  gatehold(E, c, re, im, H) {
    const v = E.v, W = H + 1, s = c.s || (c.s = { hr: new Float32Array(W), hi: new Float32Array(W), t: new Int32Array(W), tot: new Int32Array(W), sil: new Int32Array(W) });
    const m = mags(c, re, im, H), thr = db(v.thr) * E.ref, below = v.type === 'below', zero = v.zero === 'on', sh = Math.round(v.shift), silF = Math.round(v.silence / E.dt), tr = E.tr, ti = E.ti;
    tr.fill(0, 0, W); ti.fill(0, 0, W);
    for (let k = 0; k <= H; k++) {
      let r = 0, i = 0, held = false;
      if (s.t[k] <= 0 && s.sil[k] <= 0 && (below ? m[k] < thr && m[k] > thr * 1e-3 : m[k] > thr)) { s.hr[k] = re[k]; s.hi[k] = im[k]; s.tot[k] = s.t[k] = Math.max(1, Math.round(Math.max(0.01, v.hold + v.holdvar * bi()) / E.dt)); }
      if (s.t[k] > 0) {
        /* a held bin is turned a quarter turn per window for every bin number, so it sounds as a steady tone */
        const age = s.tot[k] - s.t[k], g = 1 - (1 - v.decay) * age / s.tot[k], q = (k * age) & 3, a = s.hr[k], b = s.hi[k];
        r = (q === 0 ? a : q === 1 ? -b : q === 2 ? -a : b) * g; i = (q === 0 ? b : q === 1 ? a : q === 2 ? -b : -a) * g; held = true;
        if (--s.t[k] === 0) s.sil[k] = silF;
      } else if (s.sil[k] > 0) s.sil[k]--;
      else if (!zero) { r = re[k]; i = im[k]; }
      const t = held ? k + sh : k; if (t >= 0 && t <= H) { tr[t] += r; ti[t] += i; }
    }
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
  weave(E, c, re, im, H) {
    const v = E.v, W = H + 1, s = c.s || (c.s = { th: [], ref: -200, stab: 0, out: 0 }), tr = E.tr, ti = E.ti, dt = E.dt;
    const L = 20 * Math.log10(c.lev + 1e-9);
    /* is the sound above the threshold and steady? then one window becomes a thread */
    if (s.out > 0) s.out -= dt;
    else if (L > v.thr) {
      if (Math.abs(L - s.ref) <= v.stab) s.stab += dt; else { s.ref = L; s.stab = 0; }
      if (s.stab >= v.stablen) {
        const m = mags(c, re, im, H), t = { r: new Float32Array(W), i: new Float32Array(W), life: v.life, ph: 0, at: 0, len: 0, sil: 0, age: 0 };
        for (let k = 0; k <= H; k++) { const a = rnd() * TAU; t.r[k] = m[k] * Math.cos(a); t.i[k] = m[k] * Math.sin(a); }
        t.len = Math.max(0.05, v.hold + v.holdvar * bi()); s.th.push(t); while (s.th.length > Math.round(v.threads)) s.th.shift();
        s.out = v.holdout; s.stab = 0; s.ref = -200;
      }
    } else { s.stab = 0; s.ref = -200; }
    const dry = v.dry; for (let k = 0; k <= H; k++) { tr[k] = re[k] * dry; ti[k] = im[k] * dry; }
    for (let j = s.th.length - 1; j >= 0; j--) {
      const t = s.th[j]; t.life -= dt; t.age++;
      if (t.life <= 0 && t.ph === 1) { s.th.splice(j, 1); continue; }
      let g = 0;
      if (t.ph === 0) {
        const p = t.at / t.len, f = v.fade * 0.5; g = f > 0 ? Math.min(1, p / f, (1 - p) / f) : 1;
        if (v.pulse > 0) g *= 1 - v.pulseg * (0.5 - 0.5 * Math.cos(TAU * v.pulse * t.at));
        t.at += dt; if (t.at >= t.len) { t.ph = 1; t.at = 0; t.sil = Math.max(0, v.sil + v.silvar * bi()); }
      } else { t.at += dt; if (t.at >= t.sil) { t.ph = 0; t.at = 0; t.len = Math.max(0.05, v.hold + v.holdvar * bi()); } }
      if (g <= 0) continue; g *= 0.7;
      const a = t.age & 3;
      for (let k = 0; k <= H; k++) { const q = (k * a) & 3, x = t.r[k], y = t.i[k]; tr[k] += (q === 0 ? x : q === 1 ? -y : q === 2 ? -x : y) * g; ti[k] += (q === 0 ? y : q === 1 ? x : q === 2 ? -y : -x) * g; }
    }
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
  shimmer(E, c, re, im, H) {
    const v = E.v, W = H + 1, sig = v.dtype + '|' + v.delay;
    let s = c.s; if (!s) s = c.s = { g: new Float32Array(W).fill(1), t: new Int32Array(W), pos: 0, d: new Int32Array(W), sig: '' };
    const binHz = E.sr / E.N;
    if (v.delay > 0) {
      const h = history(E, c, re, im, H), mx = Math.min(h.F - 2, Math.round(v.delay / E.dt));
      if (s.sig !== sig) { s.sig = sig; for (let k = 0; k <= H; k++) s.d[k] = v.dtype === 'random' ? Math.floor(rnd() * (mx + 1)) : Math.round((v.dtype === 'up' ? k / H : 1 - k / H) * mx); }
      for (let k = 0; k <= H; k++) { const d = Math.min(s.d[k], mx); if (d > 0) { const o = ((h.i - d + h.F) % h.F) * W + k; re[k] = h.re[o]; im[k] = h.im[o]; } }
    }
    const from = Math.floor(v.above / binHz), gate = v.jgate <= -99.5 ? 0 : db(v.jgate) * E.ref, hold = Math.max(1, Math.round(v.jhold));
    if (v.jitter > 0) for (let k = from; k <= H; k++) {
      if (--s.t[k] <= 0) { s.t[k] = hold; s.g[k] = rnd() < v.jitter ? db(bi() * (v.jlo + (v.jhi - v.jlo) * k / H)) : 1; }
      if (s.g[k] !== 1 && (gate === 0 || re[k] * re[k] + im[k] * im[k] > gate * gate)) { re[k] *= s.g[k]; im[k] *= s.g[k]; }
    }
    if (v.ptype !== 'none') {
      s.pos += v.prate * E.dt; const w = Math.max(2, v.pwidth), hi = db(v.pmax), lo = v.pmin <= -79.5 ? 0 : db(v.pmin);
      for (let k = 0; k <= H; k++) { let p = (k - s.pos) / w; p -= Math.floor(p); const g = v.ptype === 'square' ? (p < 0.5 ? hi : lo) : lo + (hi - lo) * (0.5 + 0.5 * Math.cos(TAU * p)); re[k] *= g; im[k] *= g; }
    }
  },
  shuffle(E, c, re, im, H) {
    const v = E.v, W = H + 1, bpg = Math.max(1, Math.round(v.group)), G = Math.ceil(W / bpg), tr = E.tr, ti = E.ti;
    let s = c.s; if (!s || s.G !== G) s = c.s = { G, off: new Int32Array(G), t: 0, age: 0 };
    s.t -= E.dt; s.age++;
    if (s.t <= 0) { s.t = v.every; s.age = 0; for (let g = 0; g < G; g++) s.off[g] = rnd() < v.factor ? Math.round(bi() * v.range) : 0; }
    tr.fill(0, 0, W); ti.fill(0, 0, W);
    for (let g = 0; g < G; g++) {
      const d = s.off[g], q = (d * s.age) & 3, e = Math.min(W, (g + 1) * bpg);
      for (let k = g * bpg; k < e; k++) { const t = k + d; if (t < 0 || t > H) continue; const x = re[k], y = im[k]; tr[t] += q === 0 ? x : q === 1 ? -y : q === 2 ? -x : y; ti[t] += q === 0 ? y : q === 1 ? x : q === 2 ? -y : -x; }
    }
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
  pulsing(E, c, re, im, H) {
    const v = E.v, W = H + 1, sig = v.on + '|' + v.off;
    let s = c.s; if (!s || s.sig !== sig) s = c.s = { sig, t: new Float32Array(W), on: new Uint8Array(W).fill(1), a: v.on, b: v.off, da: 1, db: 1 };
    const wrap = v.modulo === 'wrap';
    for (let k = 0; k <= H; k++) {
      s.t[k] -= E.dt;
      if (s.t[k] <= 0) {
        s.on[k] ^= 1;
        if (k === 0 && s.on[0]) {
          /* one whole pulse of the lowest bin has gone by: the times are multiplied, and turned back or wrapped at their limits */
          s.a *= s.da > 0 ? v.ont : 1 / v.ont; s.b *= s.db > 0 ? v.offt : 1 / v.offt;
          if (s.a > v.onmax || s.a < v.onmin) { if (wrap) s.a = s.a > v.onmax ? v.onmin : v.onmax; else { s.da = -s.da; s.a = lim(s.a, v.onmin, v.onmax); } }
          if (s.b > v.offmax || s.b < v.offmin) { if (wrap) s.b = s.b > v.offmax ? v.offmin : v.offmax; else { s.db = -s.db; s.b = lim(s.b, v.offmin, v.offmax); } }
        }
        const f = k / H, d = s.on[k] ? lim(s.a, v.onmin, v.onmax) * Math.pow(v.onf, f) : lim(s.b, v.offmin, v.offmax) * Math.pow(v.offf, f);
        s.t[k] += Math.max(E.dt, d); if (s.t[k] <= 0) s.t[k] = E.dt;
      }
      if (!s.on[k]) { re[k] = 0; im[k] = 0; }
    }
  },
  harmonizer(E, c, re, im, H) {
    const v = E.v, W = H + 1, n = Math.max(1, Math.round(v.count)), rat = [];
    for (const ct of [v.i1, v.i2, v.i3]) {
      if (!ct) continue;
      for (let j = 1; j <= n; j++) { const r = v.trans === 'stacked' ? Math.pow(2, ct * j / 1200) : v.trans === 'chord' ? Math.pow(2, (ct + 1200 * (j - 1) * Math.sign(ct)) / 1200) : Math.max(0.05, Math.abs(ct) / 1200 * j) ** Math.sign(ct); if (Math.abs(r - 1) > 1e-4) rat.push(r); }
    }
    let s = c.s; if (!s || s.acc.length < rat.length) s = c.s = { acc: rat.map(() => new Float32Array(W)) };
    const tr = E.tr, ti = E.ti, g = v.level / Math.sqrt(Math.max(1, rat.length));
    for (let k = 0; k <= H; k++) { tr[k] = re[k] * v.orig; ti[k] = im[k] * v.orig; }
    if (rat.length) { findPeaks(E, mags(c, re, im, H), H); rat.forEach((r, j) => shiftPeaks(E, re, im, H, (k) => k * (r - 1), s.acc[j], g, false, tr, ti)); }
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
  binshift(E, c, re, im, H) {
    const v = E.v, W = H + 1, d0 = Math.round(v.bins), rot = v.rotate === 'on', n = Math.round(v.inst), tr = E.tr, ti = E.ti;
    tr.fill(0, 0, W); ti.fill(0, 0, W);
    let g = 1;
    for (let j = 1; j <= n + 1; j++) {
      const d = d0 * j, q = (d * c.m) & 3;
      for (let k = 0; k <= H; k++) { let t = k + d; if (t < 0 || t > H) { if (!rot) continue; t = ((t % W) + W) % W; } const x = re[k] * g, y = im[k] * g; tr[t] += q === 0 ? x : q === 1 ? -y : q === 2 ? -x : y; ti[t] += q === 0 ? y : q === 1 ? x : q === 2 ? -y : -x; }
      g *= v.instg;
    }
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
  pitchshift(E, c, re, im, H) {
    const v = E.v, W = H + 1, s = c.s || (c.s = { acc: new Float32Array(W) }), tr = E.tr, ti = E.ti, r = Math.pow(2, v.shift / 12) - 1, b = v.bins, ub = v.usebins === 'on';
    tr.fill(0, 0, W); ti.fill(0, 0, W);
    findPeaks(E, mags(c, re, im, H), H);
    shiftPeaks(E, re, im, H, ub ? () => b : (k) => k * r, s.acc, 1, v.rotate === 'on', tr, ti);
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
  stretch(E, c, re, im, H) {
    const v = E.v, W = H + 1, s = c.s || (c.s = { acc: new Float32Array(W) }), tr = E.tr, ti = E.ti, al = v.alpha, be = 1 + (v.beta - 1) * vary(E, c, v.vtype, v.vdepth, v.vrate);
    tr.fill(0, 0, W); ti.fill(0, 0, W);
    findPeaks(E, mags(c, re, im, H), H);
    shiftPeaks(E, re, im, H, (k) => (be - 1) * k + al * k * k / H, s.acc, 1, false, tr, ti);
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
  tracing(E, c, re, im, H) {
    const v = E.v, m = mags(c, re, im, H), W = H + 1;
    if (v.type === 'above' || v.type === 'below') { const thr = db(v.thr) * E.ref, ab = v.type === 'above'; for (let k = 0; k <= H; k++) if (ab ? m[k] < thr : m[k] >= thr) { re[k] = 0; im[k] = 0; } return; }
    const n = Math.min(W, Math.max(1, Math.round(v.bins))), srt = E.srt; srt.set(m.subarray(0, W)); const a = srt.subarray(0, W); a.sort();
    if (v.type === 'loud') { const cut = a[W - n]; let left = n; for (let k = 0; k <= H; k++) { if (m[k] >= cut && left > 0 && m[k] > 0) left--; else { re[k] = 0; im[k] = 0; } } }
    else { let z = 0; while (z < W && a[z] <= 1e-9 * E.ref) z++; const cut = a[Math.min(W - 1, z + n - 1)]; let left = n; for (let k = 0; k <= H; k++) { if (m[k] <= cut && m[k] > 1e-9 * E.ref && left > 0) left--; else { re[k] = 0; im[k] = 0; } } }
  },
  filterbank(E, c, re, im, H) {
    const v = E.v, W = H + 1, sig = [v.count, v.base, v.interval, v.hgain, v.side, v.sidegain, v.scale, v.trans, E.cents.join(','), H].join('|');
    let s = c.s; if (!s || s.sig !== sig) {
      s = c.s = { sig, g: new Float32Array(W) };
      const n = Math.round(v.count), top = E.sr / 2, binHz = E.sr / E.N, fr = [];
      if (v.scale === 'interval') for (let j = 0; j < n; j++) fr.push(v.trans === 'stacked' ? v.base * Math.pow(2, j * v.interval / 1200) : v.trans === 'chord' ? v.base * Math.pow(2, (j >> 1) + (j & 1 ? v.interval / 1200 : 0)) : v.base * (v.interval / 1200) * (j + 1));
      else fr.push(...notes(v.base, E.cents, 12, top, n));
      const side = Math.round(v.side), sg = db(v.sidegain);
      fr.forEach((f, j) => { const k = Math.round(f / binHz); if (k < 1 || k > H) return; let g = db(v.hgain * j); for (let d = 0; d <= side; d++) { if (k - d >= 0 && s.g[k - d] < g) s.g[k - d] = g; if (k + d <= H && s.g[k + d] < g) s.g[k + d] = g; g *= sg; } });
    }
    for (let k = 0; k <= H; k++) { re[k] *= s.g[k]; im[k] *= s.g[k]; }
  },
  gliding(E, c, re, im, H) {
    const v = E.v, W = H + 1, n = Math.round(v.count), s = c.s || (c.s = { f: [], g: new Float32Array(W) }), binHz = E.sr / E.N, dt = E.dt;
    while (s.f.length < n) s.f.push({ ph: 1, at: 0, sil: rnd() * (v.sil + v.dur), hz: 0, rate: 0, dur: 1 });
    s.f.length = n; s.g.fill(0);
    const w = Math.max(1, v.width);
    for (const f of s.f) {
      f.at += dt;
      if (f.ph === 1) { if (f.at < f.sil) continue; f.ph = 0; f.at = 0; f.hz = v.start * Math.pow(2, v.startvar * bi() * 0.5); f.rate = (v.glide + v.glidevar * bi()) / 1200; f.dur = Math.max(0.05, v.dur + v.durvar * bi()); }
      const p = f.at / f.dur; if (p >= 1) { f.ph = 1; f.at = 0; f.sil = Math.max(0, v.sil + v.silvar * bi()); continue; }
      f.hz *= Math.pow(2, f.rate * dt);
      const kc = f.hz / binHz, env = Math.min(1, p * 10, (1 - p) * 10);
      if (kc < 0 || kc > H) continue;
      for (let k = Math.max(0, Math.ceil(kc - w)); k <= Math.min(H, Math.floor(kc + w)); k++) { const g = env * (0.5 + 0.5 * Math.cos(Math.PI * (k - kc) / w)); if (g > s.g[k]) s.g[k] = g; }
    }
    for (let k = 0; k <= H; k++) { re[k] *= s.g[k]; im[k] *= s.g[k]; }
  },
  granulation(E, c, re, im, H) {
    const v = E.v, W = H + 1, bpg = Math.max(1, Math.round(v.group)), G = Math.ceil(W / bpg), h = history(E, c, re, im, H), tr = E.tr, ti = E.ti;
    let s = c.s; if (!s || s.G !== G) s = c.s = { G, left: new Int32Array(G), len: new Int32Array(G), dly: new Int32Array(G), sh: new Int32Array(G), on: new Uint8Array(G) };
    tr.fill(0, 0, W); ti.fill(0, 0, W);
    for (let g = 0; g < G; g++) {
      if (s.left[g] <= 0) {
        s.len[g] = s.left[g] = Math.max(1, Math.round(Math.max(E.dt, v.len + v.lenvar * bi()) / E.dt));
        s.dly[g] = lim(Math.round(Math.max(0, v.delay + v.delayvar * bi()) / E.dt), 0, h.F - 2);
        s.sh[g] = Math.round(v.shift + v.shiftvar * bi()); s.on[g] = rnd() < v.density ? 1 : 0;
      }
      const age = s.len[g] - s.left[g]; s.left[g]--;
      if (!s.on[g]) continue;
      const p = (age + 0.5) / s.len[g], f = v.fade * 0.5, env = f > 0 ? Math.min(1, p / f, (1 - p) / f) : 1, d = s.sh[g], q = (d * c.m) & 3, o = ((h.i - s.dly[g] + h.F) % h.F) * W, e = Math.min(W, (g + 1) * bpg);
      for (let k = g * bpg; k < e; k++) { const t = k + d; if (t < 0 || t > H) continue; const x = h.re[o + k] * env, y = h.im[o + k] * env; tr[t] += q === 0 ? x : q === 1 ? -y : q === 2 ? -x : y; ti[t] += q === 0 ? y : q === 1 ? x : q === 2 ? -y : -x; }
    }
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
  emergence(E, c, re, im, H) {
    const v = E.v, W = H + 1, g = E.tr, fi = Math.round(v.fadein), ho = Math.round(v.hold), fo = Math.round(v.fadeout), cyc = Math.max(1, fi + ho + fo), half = Math.max(0, Math.floor(v.maxbins / 2)), rec = v.recycle === 'on';
    findPeaks(E, mags(c, re, im, H), H); const T = track(E, c, H, Math.round(v.fuzz));
    g.fill(0, 0, W);
    for (let p = 0; p < E.np; p++) {
      let a = T[p].age; if (a >= cyc) { if (!rec) continue; a %= cyc; }
      const e = a < fi ? (a + 1) / (fi + 1) : a < fi + ho ? 1 : 1 - (a - fi - ho + 1) / (fo + 1), kp = E.pk[p];
      for (let k = Math.max(E.pl[p], kp - half); k <= Math.min(E.pr[p], kp + half); k++) g[k] = e;
    }
    for (let k = 0; k <= H; k++) { re[k] *= g[k]; im[k] *= g[k]; }
  },
  partialglide(E, c, re, im, H) {
    const v = E.v, W = H + 1, tr = E.tr, ti = E.ti, half = Math.max(0, Math.floor(v.maxbins / 2)), fi = Math.round(v.fadein), zt = v.zerot === 'on', mir = Math.round(v.mirror);
    findPeaks(E, mags(c, re, im, H), H); const T = track(E, c, H, Math.round(v.fuzz));
    tr.fill(0, 0, W); ti.fill(0, 0, W);
    for (let p = 0; p < E.np; p++) {
      const t = T[p], kp = E.pk[p];
      /* how far this partial has glided, in cents; past the range it starts again from its own pitch */
      let ct = (v.rate + v.ratevar * t.r) * (t.k0 < mir ? -1 : 1) * (t.age - t.base) * E.dt;
      if (Math.abs(ct) > v.range) { t.base = t.age; ct = 0; }
      const D = kp * (Math.pow(2, ct / 1200) - 1), d = Math.round(D);
      t.acc += (TAU / 4) * D; t.acc -= TAU * Math.floor(t.acc / TAU);
      if (zt && t.age < 1) continue;
      const g = fi > 0 ? Math.min(1, (t.age - t.base + 1) / (fi + 1)) : 1, cs = Math.cos(t.acc) * g, sn = Math.sin(t.acc) * g;
      for (let k = Math.max(E.pl[p], kp - half); k <= Math.min(E.pr[p], kp + half); k++) { const q = k + d; if (q < 0 || q > H) continue; tr[q] += re[k] * cs - im[k] * sn; ti[q] += re[k] * sn + im[k] * cs; }
    }
    for (let k = 0; k <= H; k++) { re[k] = tr[k]; im[k] = ti[k]; }
  },
};

/* ------------------------------------------------------------------ processes on the samples themselves */
/* DroneMaker's comb filters, before the bins: they tune the sound to the scale */
function combBank(E, c, x) {
  const v = E.v; if (!(v.comb > 0)) return x;
  const sig = [v.fund, v.octaves, v.scale, E.cents.join(',')].join('|'); let t = c.cb;
  if (!t || t.sig !== sig) t = c.cb = { sig, f: notes(v.fund, E.cents, Math.round(v.octaves), E.sr / 4, 48).map((f) => ({ b: new Float32Array(Math.max(2, Math.round(E.sr / f))), i: 0 })) };
  if (!t.f.length) return x;
  let y = 0; const r = lim(v.res, 0, 0.995);
  for (const q of t.f) { const z = x + r * q.b[q.i]; q.b[q.i] = z; if (++q.i >= q.b.length) q.i = 0; y += z; }
  return x * (1 - v.comb) + y * (1 - r) / Math.pow(t.f.length, 0.6) * v.comb * 2;
}
function flanger(E, c, y) {
  const v = E.v; if (!(v.flange > 0)) return y;
  const f = c.fl || (c.fl = { b: new Float32Array(4096), w: 0, ph: c.q * 0.25 });
  f.ph += v.frate / E.sr; if (f.ph >= 1) f.ph -= 1;
  f.b[f.w & 4095] = y;
  const d = 1 + v.fdepth * 0.001 * E.sr * (0.5 + 0.5 * Math.sin(TAU * f.ph)), a = f.w - Math.min(4000, d), j = Math.floor(a), fr = a - j;
  f.w++;
  return y + v.flange * (f.b[j & 4095] * (1 - fr) + f.b[(j + 1) & 4095] * fr);
}
const TIME = {
  chorus(E, c, x) {
    const v = E.v, s = c.s || (c.s = { b: new Float32Array(16384), w: 0, ph: c.q * 0.37, last: 0 }), n = Math.round(v.voices);
    s.ph += v.rate / E.sr; if (s.ph >= 1) s.ph -= 1;
    s.b[s.w & 16383] = x + s.last * v.cfb;
    let y = 0;
    for (let j = 0; j < n; j++) { const d = Math.min(16000, (v.base + v.depth * (0.5 + 0.5 * Math.sin(TAU * (s.ph + j / n)))) * 0.001 * E.sr + 1), a = s.w - d, i = Math.floor(a), f = a - i; y += s.b[i & 16383] * (1 - f) + s.b[(i + 1) & 16383] * f; }
    s.w++; y /= Math.sqrt(n); s.last = Math.tanh(y);
    return y;
  },
  grainstreamer(E, c, x) {
    const v = E.v, L = 1 << 17, s = c.s || (c.s = { b: new Float32Array(L), w: 0, next: 0, t: 0, pend: [], play: [] });
    s.b[s.w & (L - 1)] = x; s.w++; s.t++;
    if (s.t >= s.next) {
      /* capture: the last "grain length" of sound becomes a grain, and its repeats are put on the calendar */
      const n = Math.min(L - 2, Math.max(16, Math.round(v.len * 0.001 * E.sr))), g = new Float32Array(n);
      for (let i = 0; i < n; i++) g[i] = s.b[(s.w - n + i) & (L - 1)] * Math.min(1, i / 64, (n - 1 - i) / 64);
      let at = s.t; const reps = Math.round(v.repeats);
      for (let j = 0; j < reps && s.pend.length < 256; j++) {
        at += Math.max(16, v.gap * 0.001 * E.sr * (1 + v.gapvar * bi()));
        const side = (c.q ? 1 : -1) * ((j & 1) ? 1 : -1) * v.spread;
        s.pend.push({ at, g, r: Math.pow(2, (v.pitch * (j + 1) + v.pitchvar * bi()) / 12), a: db(v.fall * j) * (1 + side * 0.5) });
      }
      s.next = s.t + Math.max(0.02, v.every * (1 + v.everyvar * bi())) * E.sr;
    }
    for (let j = s.pend.length - 1; j >= 0; j--) if (s.pend[j].at <= s.t) { if (s.play.length < 48) s.play.push({ g: s.pend[j].g, r: s.pend[j].r, a: s.pend[j].a, p: 0 }); s.pend.splice(j, 1); }
    let y = 0;
    for (let j = s.play.length - 1; j >= 0; j--) { const p = s.play[j], i = Math.floor(p.p); if (i >= p.g.length - 1) { s.play.splice(j, 1); continue; } const f = p.p - i; y += (p.g[i] * (1 - f) + p.g[i + 1] * f) * p.a; p.p += p.r; }
    return y;
  },
  superfilterbank(E, c, x) {
    const v = E.v, sig = [v.base, v.octaves, v.res, v.hgain, v.type, v.scale, E.cents.join(',')].join('|'); let s = c.s;
    if (!s || s.sig !== sig) {
      const old = s, fr = notes(v.base, E.cents, Math.round(v.octaves), E.sr * 0.45, 64), Q = 2 * Math.pow(150, lim(v.res, 0, 1));
      s = c.s = { sig, type: v.type, f: fr.map((f, j) => {
        const g = db(v.hgain * j);
        if (v.type === 'comb') return { g, b: new Float32Array(Math.max(2, Math.round(E.sr / f))), i: 0 };
        const w = TAU * f / E.sr, al = Math.sin(w) / (2 * (v.type === 'butter' ? Math.max(0.7, Q * 0.4) : Q)), a0 = 1 + al;
        return { g, b0: al / a0, a1: -2 * Math.cos(w) / a0, a2: (1 - al) / a0, x1: 0, x2: 0, y1: 0, y2: 0, u1: 0, u2: 0, z1: 0, z2: 0 };
      }) };
      /* the filters keep ringing through a change of setting when their number is the same */
      if (old && old.type === s.type && s.type !== 'comb' && old.f.length === s.f.length) s.f.forEach((q, j) => { const o = old.f[j]; q.x1 = o.x1; q.x2 = o.x2; q.y1 = o.y1; q.y2 = o.y2; q.u1 = o.u1; q.u2 = o.u2; q.z1 = o.z1; q.z2 = o.z2; });
    }
    if (!s.f.length) return 0;
    let y = 0;
    if (s.type === 'comb') { const r = 0.5 + 0.495 * lim(v.res, 0, 1); for (const q of s.f) { const z = x + r * q.b[q.i]; q.b[q.i] = z; if (++q.i >= q.b.length) q.i = 0; y += z * (1 - r) * q.g; } }
    else {
      const two = s.type === 'butter';
      for (const q of s.f) {
        let z = q.b0 * (x - q.x2) - q.a1 * q.y1 - q.a2 * q.y2; q.x2 = q.x1; q.x1 = x; q.y2 = q.y1; q.y1 = z;
        if (two) { const u = q.b0 * (z - q.u2) - q.a1 * q.z1 - q.a2 * q.z2; q.u2 = q.u1; q.u1 = z; q.z2 = q.z1; q.z1 = u; z = u; }
        y += z * q.g;
      }
    }
    return y * 2 / Math.pow(s.f.length, 0.5);
  },
};

class Engine {
  constructor(sr) {
    this.sr = sr; this.N = 0; this.id = ''; this.def = FX[0]; this.v = {}; this.cents = SCALES.pentatonic.c; this.custom = SCALES.custom.c;
    this.ch = [{ q: 0 }, { q: 1 }];
    this.set('averaging', {});
  }
  /** choose a process and its values; "custom" is the scale used where a process asks for "My scale" (cents above the base) */
  set(id, vals, custom) {
    const def = BYID[id] || FX[0], v = defaults(def.id), q = params(def.id);
    if (vals) {
      for (const a of q.p) { const x = Number(vals[a[0]]); if (vals[a[0]] !== undefined && x === x) v[a[0]] = lim(x, a[1], a[2]); }
      for (const a of q.s) { const x = vals[a[0]]; if (x !== undefined && a[3].some((o) => o[0] === String(x))) v[a[0]] = String(x); }
    }
    if (Array.isArray(custom) && custom.length) this.custom = custom.filter((x) => x === x).slice(0, 64);
    const sc = v.scale && v.scale !== 'interval' ? v.scale : 'pentatonic';
    this.cents = sc === 'custom' ? (this.custom.length ? this.custom : [0]) : SCALES[sc].c;
    const N = def.time ? 1024 : Number(v.fft) || 1024, fresh = def.id !== this.id || N !== this.N;
    this.v = v; this.def = def; this.id = def.id;
    if (fresh) this.size(N);
  }
  size(N) {
    const H = N >> 1;
    this.N = N; this.hop = N >> 2; this.dt = this.hop / this.sr; this.ref = N / 4;
    this.fft = new FFT(N); this.win = new Float32Array(N); for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(TAU * i / N);
    this.tr = new Float32Array(H + 1); this.ti = new Float32Array(H + 1); this.srt = new Float32Array(H + 1);
    this.pk = new Int32Array(1024); this.pl = new Int32Array(1024); this.pr = new Int32Array(1024); this.np = 0;
    this.ch = [0, 1].map((q) => ({ q, ib: new Float32Array(N), ob: new Float32Array(N), re: new Float32Array(N), im: new Float32Array(N), mag: new Float32Array(H + 1), w: 0, cnt: 0, m: 0, lev: 0, vt: 0, va: 0.5, vb: 0.5, s: null, trk: null, hist: null, cb: null, fl: null }));
  }
  /** samples between a sound going in and coming out */
  latency() { return this.def.time ? 0 : this.N; }
  frame(c) {
    const N = this.N, H = N >> 1, mask = N - 1, re = c.re, im = c.im, win = this.win, v = this.v;
    let e = 0;
    for (let j = 0; j < N; j++) { const x = c.ib[(c.w + j) & mask]; e += x * x; re[j] = x * win[j]; im[j] = 0; }
    c.lev += (Math.sqrt(e / N) - c.lev) * 0.35;
    this.fft.run(re, im, false);
    RUN[this.id](this, c, re, im, H);
    /* what every process shares: brightness, the two cutoffs, phases by chance */
    const binHz = this.sr / N, lo = Math.ceil(v.lo / binHz), hi = Math.floor(v.hi / binHz), br = v.bright, rp = v.rand === 'on';
    for (let k = 0; k <= H; k++) {
      if (k < lo || k > hi) { re[k] = 0; im[k] = 0; continue; }
      if (br) { const g = lim(Math.pow((k + 0.5) / (H * 0.06), br * 1.2), 0.02, 8); re[k] *= g; im[k] *= g; }
      if (rp) { const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]), a = rnd() * TAU; re[k] = m * Math.cos(a); im[k] = m * Math.sin(a); }
      if (!(re[k] === re[k]) || !(im[k] === im[k])) { re[k] = 0; im[k] = 0; }
    }
    im[0] = 0; im[H] = 0;
    for (let k = 1; k < H; k++) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    this.fft.run(re, im, true);
    for (let j = 0; j < N; j++) c.ob[(c.w + j) & mask] += re[j] * win[j] * (2 / 3);
    c.m++;
  }
  process(iL, iR, oL, oR, n) {
    const v = this.v, mix = v.mix, g = db(v.gain), id = this.id;
    if (this.def.time) {
      const f = TIME[id];
      for (let q = 0; q < 2; q++) { const c = this.ch[q], x = q ? (iR || iL) : iL, o = q ? oR : oL; for (let i = 0; i < n; i++) { const d = x ? x[i] : 0; let y = f(this, c, d); if (!(y === y)) { y = 0; c.s = null; } o[i] = (d * (1 - mix) + y * mix) * g; } }
      return;
    }
    const N = this.N, mask = N - 1, hop = this.hop, fb = v.fb, drone = id === 'dronemaker';
    for (let q = 0; q < 2; q++) {
      const c = this.ch[q], x = q ? (iR || iL) : iL, o = q ? oR : oL;
      for (let i = 0; i < n; i++) {
        const dry = c.ib[c.w]; let wet = c.ob[c.w]; c.ob[c.w] = 0;
        let s = x ? x[i] : 0; if (!(s === s)) s = 0;
        if (drone) s = combBank(this, c, s);
        c.ib[c.w] = fb ? s + Math.tanh(wet) * fb : s;
        c.w = (c.w + 1) & mask;
        if (drone) wet = flanger(this, c, wet);
        o[i] = (dry * (1 - mix) + wet * mix) * g;
        if (++c.cnt >= hop) { c.cnt = 0; this.frame(c); }
      }
    }
  }
}

export { Engine, FX, SCALES, params };
