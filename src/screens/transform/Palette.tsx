import { forwardRef, useState } from 'react';
import { MODULES } from '../../dsp/modules';
import type { ModuleDef, PaletteTab } from '../../dsp/types';
import { Button, Panel, Tab } from '../../components/ui';
import { useApp } from '../../state/store';

/** What each family is, in one line. Instruments make sound; every other family holds processors that transform a sound you already have. */
export const TABS: { id: PaletteTab; label: string; about: string }[] = [
  { id: 'generate', label: 'Instruments', about: 'Instruments make sound from nothing, or from a recording used as raw material. Their results are saved as new sound objects.' },
  { id: 'tradition', label: 'Tape & Concrete', about: 'Processors from the tape studio and musique concrète: speed, reversal, cutting, splicing, looping.' },
  { id: 'time', label: 'Time', about: 'Processors that rearrange or stretch time: cutting, scrambling, granular reconstruction.' },
  { id: 'granular', label: 'Granular', about: 'Four different operations on grains. Brassage rebuilds one sound from grains; Sausage mixes grains from several sounds; Recursive granulation repeats the process; Grain edit rearranges grains already in the sound. To generate a new grain stream from a recording, use the Particle engine\'s granulator under Instruments.' },
  { id: 'pitch', label: 'Pitch', about: 'Processors that move pitch: shifting, harmonising, glides.' },
  { id: 'spectral', label: 'Spectral', about: 'Processors that work on the sound\'s spectrum: freezing, blurring, morphing, cross-synthesis.' },
  { id: 'filter', label: 'Filter & Resonance', about: 'Processors that remove or ring parts of the spectrum: filters, combs, resonators, formants.' },
  { id: 'space', label: 'Space', about: 'Processors that place a sound in a space: delays, echoes, reverbs.' },
  { id: 'distort', label: 'Distortion', about: 'Processors that break a waveform: saturation, folding, bit reduction, waveset operations.' },
  { id: 'dynamics', label: 'Dynamics', about: 'Processors that shape loudness over time: envelopes, compression, gating, ducking.' },
  { id: 'mod', label: 'Modulation', about: 'Processors that vary one thing with another: ring modulation, FM, chorus, phasing, tremolo-like motion.' },
  { id: 'beast', label: 'BEAST', about: 'Ports of BEASTtools (University of Birmingham, BEAST; GPL-3) to stereo: gate/duck, envelope following, levelling, spectral noise reduction, decorrelation, multi-delay, EQ, filter banks, rotation and wandering panning. Modified from the originals: see Credits.' },
  { id: 'grm', label: 'GRM', about: 'Six instruments in the GRM manner, each also an effect that renders the sound in the chain: Couvée (streams giving birth to grains), Hachoir (a fragment shuffler), Manège (a sound moved around the listener, with Doppler), Oblique (tilted reading heads over the spectrum), Evolution (a timbre sampled at intervals, gliding from one to the next) and Swarm (a frozen sound played by hundreds of loops and grain heads). The buttons open the instrument; the cards below add the effect to the chain.' },
  { id: 'soundmagic', label: 'SoundMagic', about: 'Spectral processes after Michael Norris\'s SoundMagic Spectral, rebuilt from its manual: the sound is turned into bins, the bins are changed, and the result is turned back into sound. Smoothing (averaging, blurring, DroneMaker), sustaining (freezing, gate and hold, weave), excitement (shimmer, shuffle, pulsing), pitch (harmonizer, bin shift, pitch shift, stretch), filtering (tracing, filterbank, gliding filters), granulation, partials (emergence, partial glide) and three on the samples themselves (chorus, grain streamer, SuperFilterbank). The instrument plays them live.' },
  { id: 'recipes', label: 'Recipes', about: 'Effects composed to an idea: each one is a whole gesture over time built from several processes, like an echo that goes deeper into space and reveals more of the sound each time. A growing family.' },
  { id: 'modules', label: 'Devices', about: 'Processors inspired by tape machines and experimental hardware. Each is a processor with its own controls; a saved setting of it would be a preset.' },
];

/** Recipes grouped by family, each with how it works, what it needs and where it fails. Only finished recipes are listed. */
function RecipeBrowser({ items, onAdd }: { items: ModuleDef[]; onAdd: (id: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const families = [...new Set(items.map((m) => m.recipe?.family ?? 'Other'))].sort();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {families.map((fam) => (
        <div key={fam} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="label">{fam}</span>
          {items.filter((m) => (m.recipe?.family ?? 'Other') === fam).map((m) => {
            const r = m.recipe;
            const shown = open === m.id;
            return (
              <div key={m.id} style={{ border: '1px solid var(--line-strong)', padding: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Button small primary onClick={() => onAdd(m.id)} title="add this recipe to the chain">+ {m.name}</Button>
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{m.blurb}</span>
                  <span style={{ flex: 1 }} />
                  <Button small active={shown} onClick={() => setOpen(shown ? null : m.id)}>{shown ? 'hide how it works' : 'how it works'}</Button>
                </div>
                {r && (
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
                    {r.category} · v{r.version} · {r.stochastic ? 'random, repeatable by seed' : 'no randomness'} · {r.needs ? `needs ${r.needs}` : 'needs only the sound'}
                  </span>
                )}
                {shown && r && (
                  <div style={{ fontSize: 12, lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div>{m.about}</div>
                    <div><span className="label">DSP · </span>{r.dsp}</div>
                    <div><span className="label">Suits / limits · </span>{r.limits}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export const Palette = forwardRef<HTMLDivElement>(function Palette(_props, ref) {
  const [tab, setTab] = useState<PaletteTab>('tradition');
  const addModule = useApp((s) => s.addModule);
  const items = MODULES.filter((m) => m.tab === tab);
  const setView = useApp((s) => s.setView);
  const info = TABS.find((t) => t.id === tab)!;

  return (
    <div ref={ref}>
      <Panel title="Processors and instruments" aside={<span className="label">add to the chain below</span>}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {TABS.map((t) => (
            <Tab key={t.id} active={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </Tab>
          ))}
        </div>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{info.about}</span>
        {tab === 'granular' && (
          <Button small onClick={() => setView('particle')} title="the granulator mode lives in the Particle engine">Generate a grain stream → Particle engine (Granulator mode)</Button>
        )}
        {tab === 'generate' && (
          <Button small onClick={() => setView('speak')} title="record the sound of each letter, write a text, and the letters are assembled into the written words">Instrument · Speak (letters → words) →</Button>
        )}
        {tab === 'generate' && (
          <button
            className="btn primary"
            style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4, textTransform: 'none', letterSpacing: 0 }}
            onClick={() => setView('particle')}
            title="Grain cloud, granulator, pulsar and trainlet. Every parameter runs start to end, random, or a drawn curve."
          >
            <span style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }}>Instrument · Particle engine →</span>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>grain cloud, granulator, pulsar, trainlet with drawn envelopes; opens its own view</span>
          </button>
        )}
        {tab === 'generate' && (
          <button
            className="btn primary"
            style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4, textTransform: 'none', letterSpacing: 0 }}
            onClick={() => setView('texture')}
            title="Streams of textons and filaments with state, propagation, spectrum and space. Opens its own view."
          >
            <span style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }}>Instrument · Texture engine →</span>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>streams of tiny sounds between order and chaos; opens its own view</span>
          </button>
        )}
        {tab === 'soundmagic' && (
          <Button small onClick={() => setView('soundmagic')} title="the selected sound loops through one spectral process at a time while you move its controls; plays through the FX dock, renders to the library">Instrument · SoundMagic (spectral processes, live) →</Button>
        )}
        {tab === 'grm' && (
          <>
            <Button small onClick={() => setView('couvee')} title="up to 32 streams give birth to grains, from slow pulses to audible notes; every value has its own modulator">Instrument · Couvée (grain streams) →</Button>
            <Button small onClick={() => setView('swarm')} title="freeze a sound and play it with up to 256 loops and 16 dense grain heads at once, every value agitated, with sixteen memories">Instrument · Swarm freezer (loops + grains) →</Button>
            <Button small onClick={() => setView('hachoir')} title="chops the last three seconds into fragments replayed at random delays: several sounds, per-fragment EQ, agitation, memories">Instrument · Hachoir (fragment shuffler) →</Button>
            <Button small onClick={() => setView('manege')} title="drag a ball on a round field and the sound follows it around the listener: circling up to 100 Hz, Doppler pitch and loudness, agitation, sixteen memories">Instrument · Manège (movement and Doppler) →</Button>
            <Button small onClick={() => setView('oblique')} title="up to eight tilted reading heads over a sonogram of the last ten seconds: each is a delay and a band of frequencies, and a tilted one turns sounds into glides; feedback, agitation, sixteen memories">Instrument · Oblique (spectral reading heads) →</Button>
            <Button small onClick={() => setView('evolution')} title="the timbre of the sound is sampled at intervals and the output glides from one to the next: colour without attacks; scale (pitch) and shift, purity, grain, agitation, sixteen memories">Instrument · Evolution (sampled timbres) →</Button>
          </>
        )}
        {tab === 'generate' && (
          <>
            <Button small onClick={() => setView('void')} title="a no-input mixer: eight channels feed themselves and each other through a feedback matrix; needs no sound">Instrument · VOID (no-input mixer) →</Button>
            <Button small onClick={() => setView('morph')} title="a reel, splices and genes, after the Morphagene">Instrument · Reel &amp; Genes (Morphagene-style) →</Button>
            <Button small onClick={() => setView('lpg')} title="strike pads that open a filter and volume together: struck, organic envelopes">Instrument · Low pass gate (strike pads) →</Button>
            <Button small onClick={() => setView('soundmap')} title="the sounds captured from Clatter: replay, keep and recreate them; later laid out as a 2D map of similar sounds">Study · Sound map →</Button>
            <Button small onClick={() => setView('clatter')} title="BEAST Clatter: banks of sounds triggered by moving over a field, with a gesture-recording copycat">Instrument · Clatter (BEAST) →</Button>
            <Button small onClick={() => setView('breath')} title="a loop region you play with the pointer: shrink it and an impact accelerates">Instrument · Breathing loop (playable loop region) →</Button>
            <Button small onClick={() => setView('loops')} title="drop a folder: up to five loops cut at random from your sounds play together, each for its own span of time and then change, so a rhythm can emerge without a grid">Instrument · Vinyl loops (Otomo-style) →</Button>
            <Button small onClick={() => setView('turntable')} title="a turntable with the music taken away: four pickups over a spinning platter prepared with pieces of material that carry your library sounds, heard when they pass under a pickup; motor, spring, glass, feedback, tilt">Instrument · Bare turntable (prepared platter) →</Button>
            <Button small onClick={() => setView('cutup')} title="four turntables spin discs glued from slices of your library sounds, with a beat, VOID at the joins, scenes, effects per sound and hold pads played from the keyboard">Instrument · Cut-up turntables (glued discs, beat, pads) →</Button>
            <Button small onClick={() => setView('corpus')} title="reference recordings for study: mark segments on a timeline and write down what you hear. Kept apart from the sound library">Study · Corpus Observatory →</Button>
            <Button small onClick={() => setView('learn')} title="rate and compare excerpts of reference works and of Clatter's performances, see how they develop, train a model of what you prefer, and translate what you find into Clatter experiments">Study · Learning →</Button>
            <Button small onClick={() => setView('study')} title="investigate one sound object: describe it, inspect its spectrogram, measure it and save an Object Profile">Study · Object Study →</Button>
            <Button small onClick={() => setView('phono')} title="play the selected sound from a keyboard, at pitch">Instrument · Phonogène keyboard →</Button>
            <Button small onClick={() => setView('micro')} title="a step grid of tiny pieces of the selected sound">Instrument · Micromontage →</Button>
          </>
        )}
        {tab === 'distort' && (
          <Button small onClick={() => setView('waveset')} title="see the wavesets of the sound and work on them">Waveset panel →</Button>
        )}
        {tab === 'recipes' ? (
          <RecipeBrowser items={items} onAdd={addModule} />
        ) : items.length === 0 ? (
          tab === 'generate' ? null : <div className="placeholder">no processors in this family yet</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
            {items.map((m) => (
              <button
                key={m.id}
                className="btn"
                style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4, textTransform: 'none', letterSpacing: 0 }}
                onClick={() => addModule(m.id)}
                title={m.about}
              >
                <span style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }}>{m.name}</span>
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{m.blurb}</span>
              </button>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
});
