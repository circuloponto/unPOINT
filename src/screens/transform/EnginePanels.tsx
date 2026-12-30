/* Clatter: the panels for the sources and engines beside the banks (see clatterEngines.ts) */
import type { ReactNode } from 'react';
import { Button, Panel as BasePanel, Slider } from '../../components/ui';
import { SYN_KINDS } from './clatterEngines';
import type { EngSpec } from './clatterEngines';

const note = { textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 } as const;
const P = (p: { title: string; aside?: ReactNode; children: ReactNode }) => <BasePanel fold foldKey="clatter" defaultShut {...p} />;
const logOf = (hz: number, lo: number) => Math.round(Math.log2(hz / lo) * 100);
const hzOf = (v: number, lo: number) => lo * Math.pow(2, v / 100);
const hzText = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`);

export function EnginePanels({ eng, setEng, micOn, onMic, onCapture, hasSounds }: {
  eng: EngSpec;
  setEng: (e: EngSpec) => void;
  micOn: boolean;
  onMic: () => void;
  onCapture: (secs: number) => void;
  hasSounds: boolean;
}) {
  const up = <K extends keyof EngSpec>(k: K, patch: Partial<EngSpec[K]>) => setEng({ ...eng, [k]: { ...eng[k], ...patch } } as EngSpec);
  const { syn, drone, fb, react, accum, live } = eng;
  const onOff = (on: boolean, f: () => void) => <Button small active={on} onClick={f}>{on ? 'on' : 'off'}</Button>;
  return (
    <>
      <P title="Synthetic sounds (a source beside the banks)" aside={onOff(syn.on, () => up('syn', { on: !syn.on }))}>
        <span className="label" style={note}>A share of the triggers plays a sound made on the spot instead of a recording. It takes its length from the Duration panel and then goes through everything a recording does: paths, reverb, effects, the resonant body, the feedback network.</span>
        {syn.on && (
          <>
            <Slider label="Share of the triggers that are synthetic" value={syn.pct} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => up('syn', { pct: v })} />
            <Slider label="Composite: chance that a recording gets a synthetic layer of the same length" value={syn.layer} min={0} max={100} step={1} format={(v) => (v === 0 ? 'never' : `${v}%`)} onChange={(v) => up('syn', { layer: v })} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {SYN_KINDS.map(([k, text]) => <Button key={k} small active={syn.kinds[k]} title={text} onClick={() => up('syn', { kinds: { ...syn.kinds, [k]: !syn.kinds[k] } })}>{text.split(':')[0]}</Button>)}
            </div>
            {!hasSounds && (syn.kinds.cloud || syn.kinds.resynth) && <span className="label" style={note}>Grain clouds and resynthesis are made from the sounds in the banks: load some, or they are skipped.</span>}
            <Slider label="Lowest pitch" value={logOf(syn.lo, 20)} min={0} max={logOf(8000, 20)} step={1} format={() => hzText(syn.lo)} onChange={(v) => { const hz = hzOf(v, 20); up('syn', { lo: hz, hi: Math.max(hz, syn.hi) }); }} />
            <Slider label="Highest pitch" value={logOf(syn.hi, 20)} min={0} max={logOf(8000, 20)} step={1} format={() => hzText(syn.hi)} onChange={(v) => { const hz = hzOf(v, 20); up('syn', { hi: hz, lo: Math.min(hz, syn.lo) }); }} />
            <Slider label="Brightness" value={syn.bright} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => up('syn', { bright: v })} />
            <Slider label="Level of the synthetic sounds" value={syn.db} min={-30} max={6} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={(v) => up('syn', { db: v })} />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button small active={syn.textOn} onClick={() => up('syn', { textOn: !syn.textOn })}>{syn.textOn ? 'a text drives them' : 'text: off (random)'}</Button>
              {syn.textOn && <input value={syn.text} onChange={(e) => up('syn', { text: e.target.value })} placeholder="type any text" style={{ flex: 1, minWidth: 180, background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '6px 10px' }} />}
            </div>
            {syn.textOn && <span className="label" style={note}>Data as sound: each synthetic sound takes the next character. The letter gives the pitch and the kind of sound, a capital makes it twice as long, a space or punctuation is a rest. The text repeats, so it gives a shape that comes back.</span>}
          </>
        )}
      </P>
      <P title="Feedback network (struck by the sounds)" aside={onOff(fb.on, () => up('fb', { on: !fb.on }))}>
        <span className="label" style={note}>Three delay lines feed one another in a ring. The network is silent until a sound enters it; with enough feedback it keeps going on its own, swelling and dying back. It is a sound source, not an effect on everything.</span>
        {fb.on && (
          <>
            <Slider label="Share of the sounds that enter the network" value={fb.send} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => up('fb', { send: v })} />
            <Slider label="Feedback" value={fb.amount} min={0} max={100} step={1} format={(v) => (v >= 80 ? `${v}% · sustains itself` : `${v}%`)} onChange={(v) => up('fb', { amount: v })} />
            <Slider label="Size (length of the delays)" value={fb.size} min={0} max={100} step={1} format={(v) => { const s = 0.004 * Math.pow(400, v / 100); return s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(2)} s`; }} onChange={(v) => up('fb', { size: v })} />
            <Slider label="Colour" value={fb.tone} min={0} max={100} step={1} format={(v) => hzText(60 * Math.pow(120, v / 100))} onChange={(v) => up('fb', { tone: v })} />
            <Slider label="Chance that an entering sound reorganises the network" value={fb.jump} min={0} max={100} step={1} format={(v) => (v === 0 ? 'never' : `${v}%`)} onChange={(v) => up('fb', { jump: v })} />
            <Slider label="How much of the resonant body feeds the network" value={fb.body} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none' : `${v}%`)} onChange={(v) => up('fb', { body: v })} />
            <Slider label="Level of the network" value={fb.db} min={-36} max={6} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={(v) => up('fb', { db: v })} />
          </>
        )}
      </P>
      <P title="Drone (beating tones)" aside={onOff(drone.on, () => up('drone', { on: !drone.on }))}>
        <span className="label" style={note}>A few pure tones a little apart, so they beat against one another. It only sounds while triggering runs, and it comes and goes.</span>
        {drone.on && (
          <>
            <Slider label="Pitch" value={logOf(drone.hz, 25)} min={0} max={logOf(1600, 25)} step={1} format={() => hzText(drone.hz)} onChange={(v) => up('drone', { hz: hzOf(v, 25) })} />
            <Slider label="Beating" value={drone.beat} min={0} max={12} step={0.05} format={(v) => `${v.toFixed(2)} Hz apart`} onChange={(v) => up('drone', { beat: v })} />
            <Slider label="Tones" value={drone.n} min={1} max={4} step={1} onChange={(v) => up('drone', { n: v })} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Sounds</span>
              {([['against', 'only in the gaps between sounds'], ['with', 'only while sounds play'], ['always', 'whatever the sounds do']] as const).map(([k, text]) => <Button key={k} small active={drone.gate === k} onClick={() => up('drone', { gate: k })}>{text}</Button>)}
            </div>
            <Slider label="Presence: how much of the time it can be there" value={drone.pres} min={0} max={100} step={1} format={(v) => (v === 100 ? 'always' : `${v}% of the time`)} onChange={(v) => up('drone', { pres: v })} />
            <Slider label="Length of an episode" value={drone.ep} min={1} max={90} step={1} format={(v) => `about ${v} s`} onChange={(v) => up('drone', { ep: v })} />
            <Slider label="Level of the drone" value={drone.db} min={-48} max={0} step={0.5} format={(v) => `${v} dB`} onChange={(v) => up('drone', { db: v })} />
          </>
        )}
      </P>
      <P title="Reaction and build-up (other ways a sound begins)">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="label">Reaction</span>
          {onOff(react.on, () => up('react', { on: !react.on }))}
          <span className="label" style={note}>a loud moment is answered by a new sound</span>
        </div>
        {react.on && (
          <>
            <Slider label="How loud a moment must be" value={react.thr} min={-40} max={0} step={0.5} format={(v) => `${v} dB`} onChange={(v) => up('react', { thr: v })} />
            <Slider label="Chance of an answer" value={react.chance} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => up('react', { chance: v })} />
            <Slider label="The answer comes after" value={react.delay} min={0} max={2000} step={10} format={(v) => `${v} ms`} onChange={(v) => up('react', { delay: v })} />
            <Slider label="Rest before the next answer" value={react.cool} min={100} max={5000} step={50} format={(v) => `${v} ms`} onChange={(v) => up('react', { cool: v })} />
          </>
        )}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="label">Build-up</span>
          {onOff(accum.on, () => up('accum', { on: !accum.on }))}
          <span className="label" style={note}>sounds add up, and every so many set off a burst</span>
        </div>
        {accum.on && (
          <>
            <Slider label="Sounds needed for a burst" value={accum.need} min={2} max={60} step={1} onChange={(v) => up('accum', { need: v })} />
            <Slider label="Sounds in the burst" value={accum.burst} min={2} max={16} step={1} onChange={(v) => up('accum', { burst: v })} />
            <Slider label="Time between the sounds of a burst" value={accum.gap} min={10} max={500} step={5} format={(v) => `${v} ms`} onChange={(v) => up('accum', { gap: v })} />
          </>
        )}
      </P>
      <P title="Live input (microphone)" aside={<Button small active={micOn} onClick={onMic}>{micOn ? 'on: listening' : 'off'}</Button>}>
        <span className="label" style={note}>What the microphone hears can strike the resonant body, enter the feedback network, be heard straight, or set off sounds. Use headphones when it is heard straight or feeds the network, or the loudspeakers will howl. The switch is not saved: the microphone is never opened by loading a preset.</span>
        {micOn && (
          <>
            <Slider label="Into the resonant body" value={live.body} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => up('live', { body: v })} />
            <Slider label="Into the feedback network (it must be on)" value={live.fb} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => up('live', { fb: v })} />
            <Slider label="Heard straight" value={live.mon} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => up('live', { mon: v })} />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button small active={live.trig} onClick={() => up('live', { trig: !live.trig })}>{live.trig ? 'a loud input sets off a sound' : 'input does not set off sounds'}</Button>
              <Button small onClick={() => onCapture(4)} title="records the next 4 seconds of the input and adds them to bank P">record 4 s into bank P</Button>
              <Button small onClick={() => onCapture(12)} title="records the next 12 seconds of the input and adds them to bank P">record 12 s into bank P</Button>
            </div>
            {live.trig && <Slider label="How loud the input must be" value={live.thr} min={-60} max={0} step={0.5} format={(v) => `${v} dB`} onChange={(v) => up('live', { thr: v })} />}
          </>
        )}
      </P>
    </>
  );
}
