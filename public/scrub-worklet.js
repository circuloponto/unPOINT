// Platter-style scrubber.
//
// - position is a float sample index into the loaded sound (sub-sample accurate, kept as a double)
// - velocity chases a target through a one-pole smoother, so the platter has inertia and
//   direction changes pass smoothly through zero (no clicks)
// - reads use 4-point cubic Hermite interpolation
// - above 1x the read is a box average over the span covered by one output sample (anti-aliasing)
// - 'swap' replaces the sound without touching position or speed: the playhead keeps its
//   proportional place and the old sound crossfades into the new one (used for live chain changes)
const SWAP_FADE = 1440; // samples, about 30 ms at 48 kHz

function readAt(ch, len, p) {
  if (p < 0 || p > len - 1) return 0;
  const i = Math.floor(p);
  const f = p - i;
  const y0 = ch[i > 0 ? i - 1 : 0];
  const y1 = ch[i];
  const y2 = ch[i + 1 < len ? i + 1 : len - 1];
  const y3 = ch[i + 2 < len ? i + 2 : len - 1];
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * f + c2) * f + c1) * f + y1;
}

class ScrubProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ch = [];
    this.len = 0;
    this.srcRate = sampleRate;
    this.pos = 0;
    this.vel = 0;
    this.playing = false;
    this.motor = 1; // speed the motor drives the platter at while playing
    this.held = false; // a hand is on the platter
    this.heldSpeed = 0;
    this.inertia = 0.6; // 0..1
    this.loop = false;
    this.loopStart = 0; // seconds
    this.loopEnd = 0; // seconds; end <= start means no region (whole sound)
    this.loopFade = 0.03; // seconds: the end of the loop crossfades into its start
    this.sinceReport = 0;
    this.old = null; // { ch, len, rate, pos } while crossfading out
    this.fade = 0;
    this.port.postMessage({ type: 'ready', version: 4 });
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'load') {
        this.ch = m.channels;
        this.len = m.channels[0] ? m.channels[0].length : 0;
        this.srcRate = m.sampleRate;
        this.pos = 0;
        this.vel = 0;
        this.old = null;
      } else if (m.type === 'swap') {
        const had = this.len > 1 && this.ch.length > 0;
        const frac = had ? this.pos / (this.len - 1) : 0;
        this.old = had ? { ch: this.ch, len: this.len, rate: this.srcRate, pos: this.pos } : null;
        this.fade = 0;
        this.ch = m.channels;
        this.len = m.channels[0] ? m.channels[0].length : 0;
        this.srcRate = m.sampleRate;
        this.pos = Math.min(Math.max(0, frac * (this.len - 1)), Math.max(0, this.len - 1));
        // velocity, play state and loop settings are deliberately left alone
      } else if (m.type === 'set') {
        for (const k of ['playing', 'motor', 'held', 'heldSpeed', 'inertia', 'loop', 'loopStart', 'loopEnd', 'loopFade']) {
          if (k in m) this[k] = m[k];
        }
      } else if (m.type === 'seek') {
        this.pos = Math.min(Math.max(0, m.t * this.srcRate), Math.max(0, this.len - 1));
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const frames = out[0].length;
    const nCh = this.ch.length;
    if (nCh === 0 || this.len === 0) return true;

    const target = this.held ? this.heldSpeed : this.playing ? this.motor : 0;
    // hand on the platter reacts fast; letting go spins up/down with the inertia setting
    const tau = this.held ? 0.008 + 0.12 * this.inertia : 0.04 + 0.9 * this.inertia;
    const a = 1 - Math.exp(-1 / (tau * sampleRate));
    const ratio = this.srcRate / sampleRate;

    // loop bounds in samples, and the crossfade length at the seam
    let ls = 0;
    let le = this.len - 1;
    let X = 0;
    if (this.loop) {
      const hasRegion = this.loopEnd > this.loopStart;
      ls = hasRegion ? this.loopStart * this.srcRate : 0;
      le = hasRegion ? Math.min(this.loopEnd * this.srcRate, this.len - 1) : this.len - 1;
      X = Math.max(0, Math.min(this.loopFade * this.srcRate, (le - ls) / 2));
    }
    const span = Math.max(1, le - ls);

    for (let i = 0; i < frames; i++) {
      this.vel += (target - this.vel) * a;
      const step = this.vel * ratio; // source samples per output sample (signed)
      const mag = Math.abs(step);
      const taps = mag > 1 ? Math.min(8, Math.ceil(mag)) : 1;

      const old = this.old;
      const g = old ? this.fade / SWAP_FADE : 1;

      for (let c = 0; c < out.length; c++) {
        const src = c < nCh ? c : nCh - 1;
        const d = this.ch[src];
        let acc = 0;
        if (taps === 1) {
          acc = readAt(d, this.len, this.pos);
        } else {
          for (let k = 0; k < taps; k++) acc += readAt(d, this.len, this.pos + step * ((k + 0.5) / taps - 0.5));
          acc /= taps;
        }
        if (old) {
          const od = old.ch[c < old.ch.length ? c : old.ch.length - 1];
          acc = acc * g + readAt(od, old.len, old.pos) * (1 - g);
        }
        // seam crossfade: near the loop end blend in the loop start (and the mirror image going backwards)
        if (X > 0) {
          if (step > 0 && this.pos >= le - X && this.pos < le) {
            const t = (this.pos - (le - X)) / X;
            acc = acc * Math.cos(t * Math.PI * 0.5) + readAt(d, this.len, ls + (this.pos - (le - X))) * Math.sin(t * Math.PI * 0.5);
          } else if (step < 0 && this.pos > ls && this.pos <= ls + X) {
            const t = (ls + X - this.pos) / X;
            acc = acc * Math.cos(t * Math.PI * 0.5) + readAt(d, this.len, le - (ls + X - this.pos)) * Math.sin(t * Math.PI * 0.5);
          }
        }
        out[c][i] = acc;
      }

      if (old) {
        old.pos += this.vel * (old.rate / sampleRate);
        if (++this.fade >= SWAP_FADE) this.old = null;
      }

      this.pos += step;
      if (this.loop) {
        // the crossfade has already played the first X of the loop, so re-enter X in
        if (step > 0 && this.pos >= le) this.pos = ls + X + ((this.pos - le) % Math.max(1, span - X));
        else if (step < 0 && this.pos < ls) this.pos = le - X - ((ls - this.pos) % Math.max(1, span - X));
      } else if (this.pos < 0 || this.pos > this.len - 1) {
        this.pos = this.pos < 0 ? 0 : this.len - 1;
        this.vel = 0;
        if (this.playing && step > 0) {
          this.playing = false;
          this.port.postMessage({ type: 'ended' });
        }
      }
    }

    this.sinceReport += frames;
    if (this.sinceReport >= 512) {
      this.sinceReport = 0;
      this.port.postMessage({ type: 'state', pos: this.pos / this.srcRate, vel: this.vel, playing: this.playing });
    }
    return true;
  }
}
registerProcessor('scrub-processor', ScrubProcessor);
