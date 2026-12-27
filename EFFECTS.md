# Effects catalogue

Every effect planned for unPOINT, grouped into the families of the Transform palette. Each row names where the idea comes from: **CDP** (Composers Desktop Project Release 8, process names in capitals), **Roads** (Microsound, Composing Electronic Music, The Computer Music Tutorial), **concrete** (the earlier prototype), **tradition** (musique concrète and tape practice) or **module** (hardware-inspired).

CDP is open source under the LGPL-2.1 licence, with sources at [github.com/ComposersDesktop/CDP8](https://github.com/ComposersDesktop/CDP8) and a commercial licence available from CDP. Its algorithms can be ported to WebAssembly for the browser, with attribution and the licence’s conditions for linked or modified code. Most CDP processes render offline rather than in real time, so unPOINT plays them as **render** effects with a progress bar, and the real-time palette covers the rest.

The granulation, glisson, pulsar and trainlet options are specified in full in the main tab (Particle engine); here they appear only by name. The tradition tools (closed groove, cut bell, tape gestures, scrubbing) and the module-inspired processors are also detailed there.

## Time and tape

| Effect | What it does | Source |
| --- | --- | --- |
| Varispeed | Speed and pitch change together, with tape-like inertia | tradition, CDP MODIFY SPEED |
| Scrub | Real-time forward and reverse scrubbing from mouse, disk or MIDI wheel | concrete, Roads |
| Reverse | Whole sound, or segments reversed in place | tradition, CDP DISTMORE SEGSBKWD |
| Back-to-back | Reversed copy joined to the original | CDP EXTEND BAKTOBAK |
| Time stretch and shrink | Change duration without pitch: granular, phase vocoder, waveset or wavelet method | Roads, CDP STRETCH TIME, SPECTSTR |
| Freeze | Hold one moment indefinitely: grain freeze, spectral freeze, or fluid freeze by iteration | Roads, CDP FOCUS FREEZE, EXTEND FREEZE |
| Closed groove | Loop a fragment until it becomes an object | tradition |
| Loop | Loop a region inside a sound, with variable loop points | CDP EXTEND LOOP |
| Zigzag | Read back and forth between points | CDP EXTEND ZIGZAG |
| Hover | Zigzag-read around a point at a set rate; with inverted copies | CDP EXTEND HOVER, HOVER2 |
| Drunk | Splice segments read along a random walk through the source | CDP EXTEND DRUNK |
| Bounce | Repeats that accelerate and decay, like a bouncing object | CDP EXTEND BOUNCE |
| Shrink | Repeats that get shorter each time | CDP EXTEND SHRINK |
| Stutter | Randomly repeated segments cut from the sound’s elements | CDP EXTEND STUTTER |
| Repeater | Plays the source with chosen elements repeating | CDP EXTEND REPEATER |
| Doublets | Splices repeated segments | CDP EXTEND DOUBLETS |
| Fast-forward skip | Shortens a sound by skipping portions, like a CD fast-forward | CDP DVDWIND |
| Splice and cut bell | Cut and rejoin; remove or swap the attack | tradition |
| Tape speed ramps | Accelerations and slowdowns drawn as curves | tradition |

## Envelope and dynamics

| Effect | What it does | Source |
| --- | --- | --- |
| Envelope redraw | Impose, replace, warp or scale a drawn envelope | CDP ENVEL IMPOSE, REPLACE, WARP, SCALED |
| Attack emphasis | Strengthen or sharpen the attack | CDP ENVEL ATTACK |
| Pluck | Pluck-like start on any sound | CDP ENVEL PLUCK |
| Swell, spike, curtail, dovetail | Fade in and out from the peak; spike at the peak; fade out early; shape start and end | CDP ENVEL |
| Exponential decay | True exponential decay to silence | CDP ENVNU EXPDECAY |
| Peak chop | Isolate peaks and rearrange them | CDP ENVNU PEAKCHOP |
| Flatten | Even out the level of separate elements | CDP ENVEL FLATTEN |
| Tremolo | Amplitude modulation, with width control; narrowing after the peak | CDP ENVEL TREMOLO, TREMENV |
| Transient shaper | Boost or soften attacks and sustains separately | Roads |
| Gate | Silence below a threshold; noise gate with hold | Roads, CDP HOUSEKEEP GATE |
| Compressor, expander, limiter | Classic dynamics, downward and upward | Roads |
| Multiband dynamics | Compression or expansion per frequency band | Roads |
| Spectral dynamics | Gate, duck, expand or compress each band and time slice; thresholds can come from another sound | Roads |
| Ducking | One sound lowers another’s level | Roads |
| Output limiter | Safety limiter and loudness warning on the master | unPOINT |

## Pitch

| Effect | What it does | Source |
| --- | --- | --- |
| Pitch shift | Transpose without changing duration: granular, phase vocoder, formant-preserving or formant-shifting | Roads, CDP REPITCH TRANSPOSE, TRANSPOSEF |
| Phonogène keyboard | Play a sound across the MIDI keyboard at different speeds | tradition |
| Harmonizer | Add transposed voices | Roads |
| Stack | Stacked transposed copies of the sound | CDP MODIFY STACK |
| Spectral chord | Superimpose transposed versions inside the original spectral envelope | CDP PITCH CHORD, CHORDF |
| Octave move | Octave transposition without moving the formants | CDP PITCH OCTMOVE |
| Tune | Pull partials onto the harmonics of chosen pitches, fixed or changing | CDP PITCH TUNE, TUNEVARY |
| Spectral tune | Find the most prominent pitch and transpose to a target | CDP SPECTUNE |
| Alternate harmonics | Delete every other harmonic (clarinet-like hollowing) | CDP PITCH ALTHARMS |
| Verges | Brief glissandi up or down at chosen moments | CDP MODIFY VERGES |
| Pitch contour edits | Exaggerate, invert, smooth, quantise, randomise or add vibrato to the pitch line, then resynthesise | CDP REPITCH |
| Vibrato | Periodic or random pitch modulation | Roads |
| Glissando | Continuous pitch bend, drawn or start→end | Roads |
| Latent pitch steps | Transpose each repetition of an unpitched sound by a set interval to reveal pitch | Roads |
| Pitch quantise | Snap shifted pitches to a scale or a set of values | Roads (GranQ) |

## Filters and resonators

| Effect | What it does | Source |
| --- | --- | --- |
| Multimode filter | Low-pass, high-pass, band-pass, notch, shelving, peaking; analogue-modelled with self-oscillation | Roads, concrete, module |
| Fixed boost or cut | Cut or boost around a frequency | CDP FILTER FIXED |
| Sweeping filter | Filter whose focus sweeps over time | CDP FILTER SWEEPING, VARIABLE |
| Comb filter | Peaks or notches at regular intervals; tuned to a pitch | Roads |
| Allpass and phasing | Frequency-dependent phase shift; phaser | Roads, CDP FILTER PHASING, PHASOR |
| Filterbank | Bank of band-pass filters, fixed or time-varying, with variable Q; tuned to harmonics, scales or user lists | CDP FILTER BANK, VARIBANK, USERBANK |
| Iterated filtering | Cumulative repeated filtering for resonant smears | CDP FILTER ITERATED |
| Constant-Q per grain | A different band-pass or band-reject on every grain | Roads (GranQ) |
| Resonator bank | High-Q resonators excited by any sound, dust or impulses; tuning from a recording’s partials | Roads, Nyström |
| Formant filter and vowels | Impose vowel formants | CDP HILITE VOWELS |
| Graphic EQ | Fixed-band equaliser on the spectrum | CDP HILITE GREQ |
| Spectral filters | Brick-wall low, high, band and notch in the frequency domain | CDP HILITE FILTER |
| Band split | Split into bands and process each separately | CDP HILITE BAND, SPECNU SLICE |
| Cavitation | Cut holes in the time-frequency image, opening windows onto layers beneath | Roads |
| Vertical illusion filters | Filtering that makes a sound seem higher or lower in space | Roads |
| Time/filter delay | Multi-tap delay with filters in many feedback paths | module (Bruxa-style) |

## Modulation

| Effect | What it does | Source |
| --- | --- | --- |
| Ring modulation | Multiply by a carrier: sum and difference frequencies | Roads, concrete |
| Amplitude modulation | Audio-rate AM with sidebands; tremolo at low rates | Roads |
| Frequency shifter | Single-sideband shift of all partials by a fixed amount, making them inharmonic | Roads, CDP STRANGE SHIFT |
| Frequency modulation | Audio-rate FM of a sound or oscillator; nested FM | Roads, CDP MULTIOSC |
| Noise modulation | Noise-driven AM and FM for aperiodic tremolo, vibrato and coloured bands | Roads |
| Chorus | Slightly detuned, delayed copies | Roads |
| Flanger | Swept short delay mixed with the original | Roads, concrete |
| Phaser | Swept allpass chain | Roads, CDP PHASOR |
| Shudder | Stereo amplitude shuddering | CDP MODIFY SHUDDER |
| Flutter | Tremolo distributed across loudspeakers | CDP MULTICHANNEL FLUTTER |
| Waver | Oscillate between harmonic and inharmonic states | CDP STRANGE WAVER |
| Auto-pan | Periodic or random panning | concrete |
| Modulation matrix | Any source to any parameter: LFOs (sine, triangle, square, saw, ramp, sample-and-hold), envelopes, random sources, audio followers | Roads, concrete |
| Random sources | Fluctuating, quantised and stored random voltages (Buchla 266 model) | Roads |

## Distortion and degradation

| Effect | What it does | Source |
| --- | --- | --- |
| Saturation | Smooth, oversampled soft clipping at every stage | module (analogue warmth), concrete |
| Tube and tape re-recording | Run a sound through emulated tube preamp or tape machine and record the result | Roads |
| Tape character | Hysteresis, wow and flutter, hiss, head bump, high-frequency loss | module, concrete |
| Waveshaping | Shaping functions, Chebyshev (chosen harmonics), movable and fractional shaping | Roads |
| Wavefolding | Fold peaks back into the waveform | Roads |
| Clip | Hard clip at a level, or per half-waveform | CDP CLIP |
| Overload | Clip with noise or a (time-varying) waveform in place of the flat top | CDP DISTORT OVERLOAD |
| Quirk | Raise sample values to a power | CDP QUIRK |
| Rectify | Make the waveform one-sided (half or full) | Roads |
| Bitcrush | Reduce bit depth | module |
| Sample-rate reduction | Downsample with aliasing | module |
| Gray noise injection | Random bit flips in the samples | Roads |
| Bucket-brigade and lo-fi chip | Dark, noisy, degrading delay character | module (Bruxa-style) |
| Buffer glitch | Repeated or skipped buffers, digital errors | module (Alva Noto direction) |
| Copy degradation | Re-process a sound through the same chain many times, each pass losing detail | module (Alva Noto direction) |
| Feedback (howlround) | Recirculating output into input, with gain and filtering in the loop | concrete |
| Distortion stack | Several distortions in series with gain staging between them | module (Merzbow direction) |
| Noise floor | Dosed hum and hiss in place of digital silence | module (analogue warmth) |

## Waveset (Wishart, CDP DISTORT)

A waveset is the stretch of signal between two zero crossings in the same direction: a pseudo-cycle that exists in any sound, pitched or not. Operating on wavesets gives a family of distortions unique to this tradition. All processes below are from CDP’s DISTORT group and Release 8 waveset additions.

| Effect | What it does |
| --- | --- |
| AVERAGE | Average the waveshape over N cycles: mushy, watery, sample-hold-like |
| DELETE | Shorten by deleting cycles (keep one, or the strongest, in each group) |
| TELESCOPE | Shorten by telescoping N cycles into one |
| FILTER | Shorten by filtering out cycles |
| OMIT | Replace A of every B cycles with silence |
| REPEAT | Stretch by repeating each cycle |
| REPEAT2 | Repeat cycles without stretching |
| REPLIM | Stretch by repeating only cycles below a frequency |
| INTERPOLATE | Stretch by repeating cycles and interpolating between them |
| DISTREP, DISTORTT | Stretch by repeating wavesets; repeat within a given duration |
| MULTIPLY | Multiply each cycle’s frequency |
| DIVIDE | Divide each cycle’s frequency |
| DISTMORE DOUBLE | Double (quadruple) each waveset’s frequency |
| PITCH | Pitch-warp cycles |
| DISTWARP | Warp cycles by a multiplier |
| HARMONIC | Superimpose harmonics onto each cycle |
| FRACTAL | Superimpose miniature copies of cycles onto themselves |
| FRACTAL WAVE | Fractally distort a sound or a single cycle |
| REFORM | Change the shape of each cycle |
| ENVEL | Impose an envelope over each group of cycles |
| PULSED | Impose regular pulsations |
| REPLACE | The strongest cycle in each group replaces the others |
| REVERSE | Reverse cycles in groups |
| SHUFFLE | Shuffle cycle order |
| SCRAMBLE | Scramble wavesets randomly, or by size or level |
| DISTSHIFT | Time-shift or swap cycles |
| SPLINTER | Repeat a waveset group while shrinking it into splinters |
| DISTCUT | Cut into waveset groups with falling envelopes |
| DISTMARK | Interpolate between waveset groups at marked points |
| DISTMORE BRIGHT | Reorder segments by brightness (zero-crossing rate) |
| DISTMORE SEGSBKWD, SEGZIG | Reverse chosen segments; zigzag across segments |
| INTERACT | Waveset interaction of two sounds in the time domain |
| OVERLOAD, CLIP, QUIRK | See Distortion and degradation |

concrete’s waveset panel (rearrange and retime, per-group shape, neighbour interaction, multi-source) is the starting interface.

## Granular and grain-level

| Effect | What it does | Source |
| --- | --- | --- |
| Grain cloud, granulator, glissons, pulsars, trainlets | Full option set in the main tab (Particle engine) | Roads |
| Brassage | Granular reconstitution: segment size, overlap, advance speed; modes for pitch shift, stretch, reverb, scramble, granulate | CDP MODIFY BRASSAGE |
| Sausage | Brassage across several sources scrambled together | CDP MODIFY SAUSAGE |
| Wrappage | Brassage spread over multichannel space | CDP WRAPPAGE |
| New texture | Time-varying texture of transposable segments from several sources | CDP NEWTEX |
| Grain find and count | Detect grains in an iterative sound (rolls, rattles, trills) | CDP GRAIN FIND, COUNT |
| Grain reorder, reverse, omit, duplicate | Rearrange the detected grains | CDP GRAIN |
| Grain repitch, rerhythm, remotif | Change grain pitches, rhythm, or both | CDP GRAIN |
| Grain reposition and align | Move onsets; synchronise onsets to another sound | CDP GRAIN REPOSITION, ALIGN |
| Grain timewarp and extend | Stretch a grainy sound without stretching its grains; extend iterative sounds | CDP GRAIN TIMEWARP, R\_EXTEND, GREXTEND |
| Noise extend | Stretch only the noise components | CDP GRAIN NOISE\_EXTEND |
| Pitch-synchronous grains (FOFs) | Find pitch-period grains in voice and other pitched sounds; stretch, shrink, sustain, interpolate, reinforce harmonics, split into subharmonics | CDP PSOW |
| FOF transplant | Impose FOFs onto another or a synthetic sound; replace FOFs with tweets or noise | CDP PSOW IMPOSE, SYNTH, TWEET, FOFEX |
| Granular spatial scattering | Spray each grain to its own position, sound otherwise unchanged | Roads |
| Recursive granulation | Granulate the result again, generation after generation | Roads |

## Spectral

These work on a phase-vocoder analysis of the sound and resynthesise it. Most are CDP processes.

| Effect | What it does | Source |
| --- | --- | --- |
| Spectral blur | Smear spectral data over time | CDP BLUR BLUR, Roads |
| Upper-band blur | Time-blur only the upper channels | CDP CALTRAIN |
| Average | Average energy across neighbouring channels | CDP BLUR AVRG |
| Spectral chorus | Random variation of channel amplitudes or frequencies | CDP BLUR CHORUS |
| Spectral clouds | Soft patches of silence drift across time and frequency together (2D Perlin noise), so whole registers appear and vanish | unPOINT |
| Drunk, shuffle, weave | Walk randomly through analysis windows; shuffle them by a scheme; weave among them in a pattern | CDP BLUR |
| Scatter, spread, noise | Thin the spectrum randomly; spread peaks; add noise to the spectrum | CDP BLUR |
| Suppress | Remove the most prominent channels or partials in a band | CDP BLUR SUPPRESS, SUPPRESS PARTIALS |
| Self-similar | Replace windows with similar, louder windows | CDP SELFSIM |
| Spectral freeze, hold, step | Freeze at chosen times; hold; step-frame by freezing at intervals | CDP FOCUS FREEZE, HOLD, STEP |
| Accumulate | Sustain each band until louder data arrives (spectral sustain) | CDP FOCUS ACCU, SUPERACCU |
| Exaggerate, focus | Exaggerate the spectral contour; focus energy onto peaks | CDP FOCUS EXAG, FOCUS |
| Fold | Octave-fold components into a range; fold, invert or randomise the spectrum | CDP FOCUS FOLD, SPECFOLD |
| Squeeze | Squeeze the spectrum into a range around a centre | CDP SPECNU SQUEEZE |
| Spectral stretch | Stretch or compress the spacing of frequencies (inharmonic) | CDP STRETCH SPECTRUM |
| Spectral shift | Linear shift of the whole spectrum | CDP STRANGE SHIFT |
| Invert | Invert the spectrum | CDP STRANGE INVERT |
| Inner glissandi | Glissandi inside the changing spectral envelope | CDP STRANGE GLIS |
| Arpeggiate | Arpeggiate the spectrum | CDP HILITE ARPEG |
| Trace | Keep only the N loudest (or softest) partials per window | CDP HILITE TRACE, Roads |
| Blur and trace | Blur over time and trace partials | CDP HILITE BLTR |
| Pluck | Emphasise spectral changes | CDP HILITE PLUCK |
| Glisten | Partition the spectrum randomly into sets of bins and play them in turn | CDP GLISTEN |
| Bare | Silence channels that hold no harmonics | CDP SPEC BARE |
| Clean, gate, subtract | Spectral denoise; remove channels below a threshold; subtract a noise print | CDP SPEC, SPECNU |
| Remove a pitch | Remove a pitched component from the spectrum | CDP SPECNU REMOVE |
| Randomise windows | Shuffle the order of spectral windows | CDP SPECNU RAND |
| Speculate | Versions with channels progressively permuted | CDP SPECULATE |
| Spectral grids | Partition the spectrum into parts over a grid | CDP SPECGRIDS |
| Matrix | Matrix operations on the spectrum | CDP SPECNU MATRIX |
| Fractal spectrum | Fractal distortion by transposition | CDP FRACTAL SPECTRUM |
| Formant-relative reshape | Reshape the spectrum around formant peaks (23 modes) | CDP SPECFNU |
| Magnify | Expand one analysis window into a long sound | CDP SPEC MAGNIFY |
| Transient extraction | Keep only the attacks | Roads |
| Spectrum randomiser | Random amplitude changes on a share of bins | Roads |
| Sonogram image operations | Rotate, blur, emboss, displacement map, graphical echo and reverb, repeat, pulse, contrast, invert pitch | Roads |
| Atomic operations | Decompose into time-frequency atoms; delete long, short, loud or soft atoms; filter, move and scrub atoms | Roads |

## Cross-synthesis and morphing

| Effect | What it does | Source |
| --- | --- | --- |
| Convolution | Cross two sounds’ time structures and spectra | Roads, CDP MODIFY CONVOLVE, FASTCONV |
| Rhythm mapping | A pulse or click pattern convolved with a sound places the sound on every pulse | Roads |
| Cloud convolution | A particle cloud as impulse response | Roads |
| Vocoder | Impose one sound’s spectral envelope on another | Roads, CDP FORMANTS VOCODE |
| Spectral envelope transfer | Apply file 2’s spectral envelope to file 1; combine formant or total envelopes | CDP SPECENV, SPECTWIN |
| Sphinx | One sound’s amplitudes on another’s frequencies | CDP SPECSPHINX |
| Partial interpolation | Pull one sound’s partials toward another’s | CDP SPECROSS PARTIALS |
| Spectral sum, difference, mean, max | Add spectra; keep the difference; average; keep the loudest per window | CDP COMBINE |
| Window interleave | Interleave groups of analysis windows from several sounds | CDP COMBINE INTERLEAVE |
| Morph | Morph between two spectra, including dissimilar ones; bridging interpolation | CDP MORPH NEWMORPH, BRIDGE |
| Formant transplant | Extract formants and impose them elsewhere; single formant get and put | CDP FORMANTS GET, PUT, ONEFORM |
| Inbetween mixes | Weighted mixes between two sounds, or zero-crossing interpolation | CDP SUBMIX INBETWEEN, INBETWEEN2 |
| Waveset interaction | Time-domain waveset interaction of two sounds | CDP DISTORT INTERACT |
| LPC cross-synthesis | Filter one sound with another’s linear-prediction model | Roads |
| Switching | Switch between two or more sounds along a pattern | CDP SFEDIT SPHINX, TWIXT |
| Envelope following | One sound’s loudness drives another’s parameter | Roads |

## Delays and echoes

| Effect | What it does | Source |
| --- | --- | --- |
| Delay | Fixed delay with feedback, filtering and saturation in the loop | Roads |
| Multi-tap delay | Several taps with their own times, levels and pans | CDP REVERB TAPDELAY |
| Ping-pong | Echoes alternating between channels | Roads |
| Tape echo | Varispeed head, wow, saturation, darkening repeats; self-sustaining at high feedback | Roads, module |
| Morphophone loops | Tape loop with several playback heads, building echoes and accumulations | tradition |
| Pitch-shifted feedback delay | Each repeat transposed, spiralling up or down | Roads |
| Pitch-defined delay | Delay tuned to a pitch, ringing like a string | CDP MODIFY NEWDELAY |
| Reverse echo | Echoes that come before the sound | Roads |
| Cascade | Repeat-echoed segments superimposed on the source | CDP CASCADE |
| Granular delay | Delay line read by grains, with pitch, spray and density | Roads |
| Time/filter delay | Many feedback paths with filters, accumulating noise and degradation | module (Bruxa-style) |
| Bucket-brigade delay | Dark, noisy, clock-modulated analogue delay | module |
| Echo and resonance | Echo, reverb or resonance from one tool | CDP MODIFY REVECHO |

## Reverbs and virtual spaces

| Effect | What it does | Source |
| --- | --- | --- |
| Algorithmic reverb | Schroeder comb and allpass networks; feedback delay networks | Roads, CDP REVERB |
| Room reverb | Room simulation with early reflections | CDP ROOMVERB, ROOMRESP |
| Convolution reverb | Real spaces, or the composer’s own recordings as impulse responses | Roads, concrete |
| Synthetic impulse responses | Spaces built from particle clouds: impossible rooms, time-varying echo density | Roads |
| Granular reverb | Reverberation made of grains | Roads |
| Waveguide reverb | Physical model of a space | Roads |
| Plate and spring | Emulations of classic mechanical reverbs | Roads (history), module |
| Reverse reverb | Reverberation that swells into the sound | Roads |
| Reverb freeze | Hold the reverb tail indefinitely | Roads |
| Shimmer | Pitch-shifted reverb feedback | Roads |
| Reverb chords | Several pitch-shifted copies of one reverb cloud stacked | Roads |
| Per-grain reverb | Each grain its own wet/dry amount, or its own reverb from a bank | Roads |
| Local and global reverb | Reverb that gathers toward the source as it moves away (multichannel) | Roads |
| Multiple-stream reverb | Several reverbs on separate streams | Roads |
| Fictional reverb | Gated, filtered, infinite or otherwise unphysical tails | Roads |
| Morphing space | A space that changes over time, intimate to cathedral | Roads |

## Space and motion

| Effect | What it does | Source |
| --- | --- | --- |
| Pan | Constant-power panning, stereo and multichannel | Roads, CDP MCHANPAN |
| Depth | Distance cues together: level, air-absorption filter, direct-to-reverb ratio, local versus global reverb | Roads |
| Doppler | Pitch shift from motion toward or away; Doppler on panned sound | Roads, CDP MODIFY DSHIFT, concrete |
| Width | Widen, narrow or shift the stereo image; phase-invert one channel | Roads, CDP MODIFY PHASE, CHANPHASE |
| Channel swap | Swap left and right, intermittently on short segments | Roads |
| Binaural | HRTF placement for headphones: distance, azimuth, elevation | concrete |
| Orbit and drawn path | Circular motion or a hand-drawn path | concrete |
| Rotating loudspeaker | Leslie-style simulation | Roads |
| Spin | Spin a stereo image around multichannel space | CDP SPIN STEREO, SPIN QUAD |
| Panorama | Spread several sources across an angle | CDP PANORAMA |
| Fracture | Mono fragments distributed over channels | CDP FRACTURE |
| Crumble | Segments projected onto shrinking groups of channels | CDP CRUMBLE |
| Crystal | Events from the vertices of a rotating 3D crystal | CDP CRYSTAL |
| Shred | Random segment reassembly across channels | CDP MCHSHRED |
| Scattered iteration | Fluid iteration scattered over channels | CDP MCHITER |
| Madrid | Spatially syncopated repetitions | CDP MADRID |
| Tesselate | Repeating patterns shifted in space and time | CDP TESSELATE |
| Granular spatial scattering, flocking | Each grain placed individually; swarming algorithms | Roads |
| Analysis-based spatialisation | Transients, long components, bands, or sinusoidal and noisy parts each sent differently | Roads |
| Ambisonics | First and second-order B-format panning and decoding | CDP ABFPAN, FMDCODE |
| Vertical illusions | Filtering that suggests height | Roads |

## Segmentation and rearrangement

| Effect | What it does | Source |
| --- | --- | --- |
| Envelope cut | Cut a sound into elements with falling envelopes | CDP ENVCUT, DISTCUT |
| Isolate and rejoin | Isolate portions by marked times or loudness; remix them | CDP SFEDIT ISOLATE, REJOIN |
| Syllables | Separate vocal syllables | CDP SFEDIT SYLLABLES |
| Zero-crossing cuts | Cut cleanly at zero crossings | CDP SFEDIT ZCUT, ZCUTS |
| Random chunks and cuts | Cut random chunks, or cut at random times | CDP SFEDIT RANDCHUNKS, RANDCUTS |
| Scramble | Rearrange chunks at random | CDP EXTEND SCRAMBLE |
| Sorter | Chop and reorder elements by loudness or duration | CDP SORTER |
| Retime | Rearrange and retime events (14 modes) | CDP RETIME |
| Cantor holes | Cut holes in the pattern of a Cantor set | CDP CANTOR |
| Constrict | Shorten the silent gaps | CDP CONSTRICT |
| Partition | Split into blocks of wavesets | CDP PARTITION |
| Packet | Isolate or generate a short packet | CDP PACKET |
| Excise and insert | Remove chunks and close the gap; insert another sound | CDP SFEDIT |
| Join by pattern | Join files in a patterned sequence, or by a loudness pattern | CDP JOINSEQ, JOINDYN |
| Micromontage | Place particles by hand on a micro time grid | Roads |
| Wavetable from sound | Turn a slice of a sound into a wavetable for synthesis | CDP WAVEFORM |

## Iteration and texture generators

These turn one or a few sounds into longer streams and textures, a bridge between Transform and Compose.

| Effect | What it does | Source |
| --- | --- | --- |
| Iterate | Fluid iteration of a sound, with pitch and level scatter | CDP EXTEND ITERATE |
| Iterate along a line | Iterate along a transposition line; a set of sounds along a line | CDP ITERLINE, ITERLINEF |
| Sequence | Repeat with a timed sequence of transpositions; from several sounds | CDP EXTEND SEQUENCE, SEQUENCE2 |
| Pulser | Iterate into enveloped, pitched packets; from several shuffled sounds; from synthesised partials | CDP PULSER, PULSER MULTI, PULSER SYNTH |
| Motor | A faster pulse stream inside a slower pulsed envelope | CDP MOTOR |
| Rotor | Note-sets that grow and shrink in pitch range and speed | CDP ROTOR |
| Shifter | Repetitions with a shifting focus | CDP SHIFTER |
| Ceracu | Repeat in several cycles that resynchronise after set counts | CDP CERACU |
| Brownian | Sampled elements wandering in pitch and space | CDP BROWNIAN |
| Texture family | Textures from single events, groups, motifs, ornaments and decorations; timed or free; on a harmonic field | CDP TEXTURE (SIMPLE, GROUPED, MOTIFS, ORNATE, DECORATED and timed variants) |
| Multichannel texture | Textures spread over a multichannel frame | CDP TEXMCHAN |
| Texture engine | Textons, filaments, propagation, distribution and states | Nyström (main tab) |
| Particle replication | Repeat one particle into pulse or tone | Roads |

**Synthesis sources in CDP** (for the Generate family): simple waves, chords, clicks, impulses, noise, spectral bands, filtered noise with time-varying filterbank (SYNFILT), waveforms from smoothly joined random points (SYNSPLINE), nested FM (MULTIOSC), sound from time-series data (TS OSCIL, TS TRACE), multi-stream synthesis from a score (MULTISYNTH).
