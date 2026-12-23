# unPOINT: project phases

Source of truth: "Acousmatic composition app concept notes.md" (spec), [EFFECTS.md](EFFECTS.md) (effects catalogue) and the five screens in `~/Downloads/Acousmatic app layout-png/` (Listen & Classify, Transform scrub deck, Transform texture engine, Compose Build, Compose Sketch).

**Working rule: Claude never runs tests, test runners or the app. The owner tests. Each phase ends with a "How to check" list for the owner.**

## Vocabulary (used in every label and description)
- **Instrument:** a sound-generating system (Particle engine, Texture engine, generators).
- **Processor:** a tool that transforms an existing sound. An **effect** is a processor with one specific sonic function.
- **Chain:** an ordered sequence of processors, rendered offline.
- **Recipe:** a curated starting setting that initialises an *instrument*. All its parameters stay editable.
- **Preset:** a setting the user saved. Not built yet; the architecture keeps room for it.
- **Sound object:** a recorded, imported, generated or transformed sound in the library.
A recipe is not an effect; a preset is not an instrument; a chain is not a recipe.

## Decisions to start with (change any of them)

- **Stack:** Vite + TypeScript + React, plain CSS with design tokens. Web Audio API, AudioWorklet for custom DSP, WebAssembly (Rust or C) later for CDP ports.
- **Local first:** IndexedDB for audio and metadata, with a JSON session export/import (as in concrete). Cloud sync comes late.
- **Look:** black ground, neon #00ff9c (user-selectable), IBM Plex Mono, uppercase spaced labels, 1 px hairlines, square corners, outline buttons, hairline sliders with round thumbs. Blue slider thumbs as in the screens.
- **Shell:** top bar (logo, 5 stage tabs, piece title, WARMTH slider, DIARY), left library panel, centre workspace, right inspector, bottom transport (PLAY, LOOP, time, speed, output/MIDI status).
- **Audio engine is separate from the UI.** The concrete prototype's engine struggled, so reuse its features, not its code.

## Phase 0: Foundation
- Scaffold project, design tokens, shared components (tab, button, hairline slider, tag chip, panel, waveform canvas, select).
- App shell with the 5 stage routes, empty screens, transport bar.
- State store (library, tags, notes, diary, session) and IndexedDB persistence layer.
- Audio engine skeleton: AudioContext, master bus, output limiter and loudness warning, transport.
- **Check:** shell matches the screens; reload keeps state.

## Phase 1: Library and Collect (stage 1)
- Upload audio (decode, store, peak data for waveforms). Record from mic with input device choice.
- Library panel: RAW / TRANSF / OBJ tabs, origin badges (REC, IMP), filter by tag, mini waveforms.
- Collect screen (no mockup yet: design it in the same language).
- **Check:** load and record files, they appear and persist.

## Phase 2: Listen & Classify (stage 2). Matches screen 1
- Main waveform with time ruler, loop region (drag), shift-drag scrub, playback with loop.
- Vocabulary: flat tags, apply/remove, new term, manage terms (rename, merge, define).
- Notes per sound, diary (latest entry panel, full diary view), phase role (attack/continuation/ending, by hand for now), PREV / NEXT UNTAGGED.
- Family tree panel as a placeholder ("proposed").
- **Check:** tagging, notes and loop survive reload.

## Phase 3: Transform core: scrub deck and chain (stage 3). Matches screen 2
- Clean scrub engine in an AudioWorklet: high-quality interpolation, anti-aliasing, no clicks on direction change, platter inertia, sub-sample position.
- Scrub deck UI: disk, waveform, speed, direction, inertia, input (mouse, MIDI wheel via Web MIDI).
- Module chain (source, processors, drag to reorder, add module), palette tabs, right-hand parameter panel, module warmth stacking on global warmth.
- Offline render to library with progress; the result gets a family-tree link to its parent.
- First processors: Tape & Microsound (Morphagene-style), tape character, time/filter delay, varispeed, reverse, splice, closed groove, cut bell.
- **Check:** scrub feels clean, render lands in TRANSF.

## Phase 4: Effects palette breadth (nearly complete: see the note at the end of this phase)

Full list with sources: [EFFECTS.md](EFFECTS.md) (the effects catalogue). Everything in it that is not claimed by Phase 5, 6 or 10 below gets ported here, in the slices below. Each slice is usable end to end before the next starts.

### Porting strategy: three tiers
- **Tier A, TypeScript DSP** (`src/dsp/`): effects built from delays, filters, envelopes, resampling and cutting. Most of the catalogue. Pure functions on sample arrays, as in Phase 3.
- **Tier B, spectral framework in TypeScript**: one STFT / phase-vocoder engine (analysis, frame operations, resynthesis), then each spectral effect is a small per-frame function. Move to WebAssembly if too slow.
- **Tier C, CDP ported to WebAssembly**: CDP Release 8 C sources ([github.com/ComposersDesktop/CDP8](https://github.com/ComposersDesktop/CDP8), LGPL-2.1) compiled with Emscripten and run in a Web Worker. Used where the CDP algorithm is the point (waveset, grain, PSOW, morph, texture family). Keep CDP attribution and the LGPL conditions (credits page, source offer for modified code); a commercial licence is available from CDP if needed.
- Anything that only renders offline shows a progress bar; real-time effects stay in AudioWorklets.

### 4.0 Infrastructure (before the families)
- [x] Move rendering into a Web Worker so long renders never block the UI; cancel button.
- [x] Module registry supports second sources and drawn-curve parameters. (Multi-output modules: not needed so far.)
- [x] STFT / phase-vocoder framework (Tier B): `stft.ts` (true-frequency analysis, remap, resynthesis).
- [x] Output gain slider (-24 to +12 dB) on every processor in the chain (not on live Varispeed / Loop). Untested.
- [ ] Emscripten build pipeline for CDP code (Tier C), with one trivial process ported as proof.
- [x] LFO on any number parameter (sine, triangle, square, saw, ramp, sample-and-hold, fluctuating, quantised, drawn; Hz or cycles across the sound; stored seeds) with a modulation matrix. Implemented by cross-fading renders at several values (max two parameters per module).
- [x] Mutate: random chains from chosen families, keep or discard.
- [x] Credits and licence page (top bar).

### 4.1 Time and tape
- [x] Varispeed, Reverse (whole or per segment), Closed groove, Splice and cut bell (remove or swap attack), Scrub
- [x] Back-to-back, Time stretch (WSOLA and granular), Freeze (grain), Loop, Zigzag, Hover, Drunk, Bounce, Shrink, Stutter, Repeater, Doublets, Fast-forward skip, Tape speed ramp (linear / exponential / ease curves)
- [ ] Still to do in 4.1: phase-vocoder stretch and spectral freeze (need the 4.0 spectral engine), fluid freeze by iteration, speed ramps drawn by hand

### 4.2 Envelope and dynamics
- [x] Envelope redraw (impose, replace; drawn editor; warp/scale still open), Attack emphasis, Pluck, Swell / spike / curtail / dovetail, Exponential decay, Peak chop, Flatten, Tremolo
- [x] Transient shaper, Gate, Compressor / expander / limiter, Multiband dynamics, Ducking (needs a second source)
- [x] Output limiter and loudness warning (master)
- [ ] Spectral dynamics (after 4.9)

### 4.3 Filters and resonators
- [x] Multimode filter (analogue-modelled, self-oscillation), Fixed boost or cut, Sweeping filter, Comb, Allpass and phasing, Filterbank, Iterated filtering, Resonator bank (dust or impulses exciting high-Q resonators), Formant filter and vowels, Graphic EQ, Band split
- [x] Vertical illusion filters
- [x] Time/filter delay (Bruxa-style)
- [ ] Spectral filters, Cavitation, Constant-Q per grain (after 4.9 / 4.10)

### 4.4 Delays, echoes and reverbs
- [x] Delay, Multi-tap, Ping-pong, Tape echo, Pitch-shifted feedback delay, Reverse echo, Cascade, Bucket-brigade delay, Granular delay (pitch-defined delay = the Comb filter)
- [ ] Morphophone loops, Echo and resonance
- [x] Algorithmic reverb (FDN), Room reverb, Convolution reverb (own recordings as impulse responses), Plate and spring, Reverse reverb, Reverb freeze, Shimmer
- [x] Reverb chords, Morphing space, Synthetic impulse responses from particles (Particle space)
- [ ] Fictional reverb, Granular and waveguide reverb

### 4.5 Modulation and distortion / degradation
- [x] Ring mod, Amplitude mod, Frequency shifter (SSB), FM, Noise modulation, Chorus, Flanger, Shudder, Waver, Auto-pan (Phaser is in the Filter tab)
- [x] Tape character (wow, flutter, hiss, head bump, HF loss), Saturation (oversampled)
- [x] Tube and tape re-recording, Waveshaping (Chebyshev, movable, fractional), Wavefolding, Clip (incl. overload), Rectify, Bitcrush, Sample-rate reduction, Buffer glitch, Copy degradation, Feedback (howlround), Distortion stack, Noise floor
- [ ] Quirk, Gray noise injection

### 4.6 Pitch
- [x] Pitch shift (WSOLA and granular), Harmonizer, Stack, Octave move, Vibrato, Glissando, Pitch steps
- [ ] Phase-vocoder and formant-preserving shift, Verges, Pitch quantise, Alternate harmonics (need 4.9)
- [ ] Spectral chord, Tune, Spectral tune, Pitch contour edits (after pitch tracking, 4.9)
- [ ] Phonogène keyboard (MIDI keyboard playing a sound at different speeds)

### 4.7 Segmentation and rearrangement
- [x] Envelope cut, Isolate and rejoin, Syllables, Zero-crossing cuts, Random chunks, Scramble, Sorter, Retime, Cantor holes, Constrict, Partition, Excise and insert (all in the Time tab)
- [ ] Packet, Join by pattern, Wavetable from sound
- [ ] Micromontage (hand-placed particles on a micro time grid; UI in Phase 5)

### 4.8 Waveset (Wishart, CDP DISTORT, Tier C)
- [x] Core waveset group done in TypeScript (omit, repeat, reverse, shuffle, average, telescope, multiply, divide, filter, stretch). Still open from the full list: AVERAGE, DELETE, TELESCOPE, FILTER, OMIT, REPEAT, REPEAT2, REPLIM, INTERPOLATE, DISTREP, DISTORTT, MULTIPLY, DIVIDE, DOUBLE, PITCH, DISTWARP, HARMONIC, FRACTAL, FRACTAL WAVE, REFORM, ENVEL, PULSED, REPLACE, REVERSE, SHUFFLE, SCRAMBLE, DISTSHIFT, SPLINTER, DISTCUT, DISTMARK, BRIGHT, SEGSBKWD, SEGZIG, INTERACT, OVERLOAD, CLIP, QUIRK
- [ ] Waveset panel UI (rearrange and retime, per-group shape, neighbour interaction, multi-source), starting from concrete's panel

### 4.9 Spectral and cross-synthesis (Tier B, Tier C where needed)
- [x] Blur (+ upper-band), Spectral chorus, Window shuffle / drunk / reverse, Scatter, Suppress / Bare (Peaks), Freeze / hold / step, Accumulate, Exaggerate / focus, Fold, Squeeze / stretch / shift (Spectral warp), Invert, Arpeggiate, Pluck, Gate / subtract noise, Spectral time stretch, Transient extraction (tonal / transient split), PV pitch shift with formant keeping
- [ ] Average, Self-similar, Inner glissandi, Trace, Blur and trace, Glisten, Remove a pitch, Speculate, Spectral grids, Matrix, Fractal spectrum, Formant-relative reshape, Magnify, Spectrum randomiser, Sonogram image operations, Atomic operations
- [x] Cross-synthesis: Vocoder / envelope transfer, Sum / difference / mean / max / product, Window interleave (switching), Morph (partial interpolation, inbetween mixes), Formant transplant, Envelope following; convolution reverb exists in 4.4
- [ ] Rhythm mapping, Cloud convolution, Sphinx, Waveset interaction, LPC cross-synthesis

### 4.10 Granular and grain-level (Tier C)
- [x] Brassage, Sausage, Grain find, Grain reorder / reverse / omit / duplicate, Grain repitch / rerhythm (timewarp), Recursive granulation (done in TypeScript, no WASM needed)
- [ ] New texture, Grain count, remotif, reposition and align, extend, Noise extend, PSOW (FOF) family and transplant
- [ ] The Roads grain cloud, granulator, glissons, pulsars and trainlets are specified in the particle engine (Phase 5), not here.

### Where the rest of the catalogue goes
- **Phase 5:** Iteration and texture generators (Iterate, Iterate along a line, Sequence, Pulser, Motor, Rotor, Shifter, Ceracu, Brownian, Texture family, Multichannel texture, Texture engine, Particle replication) and the CDP synthesis sources (simple waves, chords, clicks, impulses, noise, spectral bands, SYNFILT, SYNSPLINE, MULTIOSC, time-series sound, MULTISYNTH).
- **Phase 6:** Pan, Depth (distance cues), Doppler, Width, Channel swap, Binaural, Orbit and drawn path, Rotating loudspeaker, per-grain and local/global reverb placement.
- **Phase 10 (multichannel):** Spin, Panorama, Fracture, Crumble, Crystal, Shred, Scattered iteration, Madrid, Tesselate, Ambisonics, Wrappage, flutter across loudspeakers, analysis-based spatialisation.
- **Check (each slice):** a short list of sounds to try, given at the end of each slice.

## Phase 5: Generate: particle and texture engines. Matches screen 3
- [x] Particle engine screen done (grain cloud, granulator, pulsar, trainlet; start/end, random, drawn curve per parameter; fill-factor readout and zone hints). Also done: 14 waveforms + morph (A to B), drawn cycle, wavetable from a recording, two-source granulator, recipes in both engines, noise from a recording. Still open: per-grain spatial scatter in depth, multichannel space.
- Particle engine: grain cloud, granulator, pulsar, trainlet, with start/end, random range and drawn envelope for every parameter; fill-factor readout and perceptual zone hints.
- Noise sources (white, pink, brown, velvet, dust, crackle, from a recording) and the noise-particle recipe.
- [x] First slice done: texture engine screen (streams, state, propagation, spectrum and space views, texton shape, coordination, forming, spectrum from a recording, audition, render, coalesce → object), plus Noise / Dust and crackle / Tones generators. Still open: particle engine (grain cloud, pulsar, trainlet), drawn envelopes per parameter, recipes, multi-channel space.
- Texture engine (Nyström): state selector with entropy slider, propagation modes per stream, spectrum and space views (pan x depth), texton shape, coordination and motion, forming (deform, coalesce, transform), spectrum from a recording. Streams list on the left; coalesce saves a sound object.
- Recipes (starting chains such as "pulsar cloud", "noise wall").
- **Check:** audition each mode; coalesce produces a library object.

## Phase 6: Compose: Build (stage 4). Matches screen 4
- [x] First slice done (untested): three-column builder with mood-steered suggestions, swap, suggest again; markers on the waveform with pan / depth / filter / reverb; pan × depth field; distance as level + air absorption + reverb balance + Doppler; audition, save as OBJ, send to Export. Leftovers now done (untested): width, channel swap, binaural, orbit, rotating loudspeaker, playhead, pairings feeding suggestions. Still open: freehand drawn path, per-grain reverb placement.
- Object builder: attack / continuation / ending columns with suggestions drawn from tagged library sounds, swap, SUGGEST AGAIN.
- Gesture and path: markers on the waveform, pan/depth/filter/reverb per marker, curves, pan x depth field, depth as distance (level, air absorption, direct/reverb ratio, Doppler).
- SEND to EXPORT.
- **Check:** build an object, hear the path moving.

- [x] Auto compose (Compose > Auto): drop a folder of sound objects, random composition by form/density with random pitch, level, panning trajectories, reverb and reversal; save to library or export separated tracks (untested).

## Phase 7: Compose: Sketch. Matches screen 5
- [x] First slice done (untested): free node field fed by dragging from the library; tools Layer (stack), Chain (gap/overlap, join), Interact (duck, loudness drives filter, convolve, ring-mod), Wander (random walk); ▶ per node and MIDI keys trigger a node with what it sets off; Play sketch; Rec → library (OBJ); Export stems (one WAV per object, aligned); rated pairings with notes copied to the diary; works/no ratings steer Build suggestions. Leftovers done: cue points in stems, MIDI key learn. Still open: Interact by cross-synthesis, a live playhead on the field.
- Free node field: Layer (stack), Chain (arrow, gap/overlap, join), Interact (ducking, envelope to filter, convolution), Wander (random walk).
- Trigger nodes by click or MIDI key; PLAY SKETCH; REC to library; rated pairings (works / maybe / no) with notes to the diary; pairings feed Compose suggestions.
- **Check:** rate pairings, record a sketch.

## Phase 8: Export (stage 5)
- [x] First version done (untested; layout is mine, no mockup): tick sounds by kind; WAV 16 (dithered) / 24 / 32 float; rate, channels, peak normalise, fades; name template; loop points as cue markers; name, tags, notes and parents written inside the WAV; .json per file, manifest.csv, family_tree.txt, diary.md; one .zip or separate files. Still open: multichannel (Phase 10), Sketch stems from this screen, marker cues from Build objects.
- No mockup yet. Export objects and stems with cue points, metadata (tags, notes, family tree) and useful names. Output channel options (stereo first, multichannel later).
- **Check:** open exports in the DAW.

## Phase 9: Family tree, sessions and polish
- [x] First slice done (untested): Family tree overlay (lineage, identity/mutation/transmutation estimate, open in Transform); session file save/load (library with audio, settings, projects, diary); Settings (light theme, highlight colour picker, low-CPU mode, typomorphology terms + library filter); guided tour (first-run, once). Then done: warmth drift and noise floor (Tape microsound), graph colours follow the theme and highlight. Still open: waveform canvases keep fixed greens, warmth extras only in Tape microsound, a typomorphology filter that understands more than tags.
- Family tree view with distance-from-parent (identity, mutation, transmutation).
- Session save/load, guided tour, low-CPU mode, light theme, highlight colour picker, typomorphology filter.
- Warmth: global amount plus per-module, oversampled saturation, drift, noise floor.

## Phase 10: Sync and mobile
- Cloud storage and sync of sounds, tags and notes; mobile layout limited to listening, tagging and notes.
- Multichannel output (quad, 8-channel) if you decide to include it.

## Open decisions that block specific phases
- Phase roles tagged by hand or by auto-cut (Phase 2, 6).
- Output channels (Phase 8).
- Warmth target sound (Phase 9).
- Sync backend and storage cost (Phase 10).
- Collect and Export screens need designs (Phases 1, 8).

## Architecture consolidation (brief of 2026-12-21)
- [x] Stage 1 audit, 2 vocabulary/labels, 3 Granular family, 4 processor identity line, 5 Particle engine (shared / mode controls, Vary disclosure), 6 Texture engine hierarchy, 7 recipe feedback and preview status (Processing / Chain / Preview / Library). All untested.
- [ ] Stage 8 verification: owner runs the type-check, build and listening checks.
- Later: user presets (save a processor or instrument setting); a recipe is not a preset.


### Phase 4 completion batch (spectral2.ts + more.ts)
- [x] Spectral: dynamics, filter, cavitation, average, self-similarity, fractal, glissandi, blur trace, glisten, remove pitch, alternate harmonics, speculate, grids, matrix, formant reshape, magnify, randomise, sonogram image ops, atoms, sphinx, verges, pitch quantise, LPC cross-synthesis
- [x] Time/other: Trim (non-destructive, region or silence), Quirk, Gray noise, Packet, Join by pattern, Wavetable from sound, Rhythm mapping, Cloud convolution, Morphophone, Echo and resonance, Fictional / Granular / Waveguide reverb, Grain filter, Grain count / reposition / extend, New texture, Noise extend, Waveset interaction, PSOW
- [x] Transform: "Trim this sound" shortcut to Classify's trim tool
- [x] Pitch tracking (YIN) + Tune, Pitch contour, Spectral tune, Spectral chord, FOF transplant (dsp/pitchmods.ts)
- [x] Atoms: delete / filter / move / scrub; Sonogram image: rotate, flip time, flip frequency; Grain filter is now a Constant-Q bank
- [x] Phonogene keyboard, Micromontage grid, Waveset panel (screens/transform/Instruments.tsx; opened from the Generate and Distort palette tabs)
- [~] CDP to WASM: loader, generic module, build script and notes exist (src/dsp/cdp.ts, scripts/build-cdp.sh, wasm/cdp/); the build itself has NOT been done or run, and dispatch.c is a placeholder
- [x] Reel & Genes: Morphagene-style instrument (src/dsp/morph.ts, src/screens/transform/Morph.tsx): reel, splice markers, Gene-Size, Slide, Morph, Organize, Vari-Speed, Scan, SOS, live play and committed render share one planner

## BEAST tools port (GPL-3, stereo only; started 2026-12-21)
Decision (owner): direct port under GPL-3, stereo only. unPOINT is now GPL-3.0-or-later (LICENSE, NOTICE.md, Credits). Palette tab "BEAST".
- [x] Batch 1 (src/dsp/beast/tools1.ts): GateDuck, EnvFol, Leveler, DNoiz, Decorrel8, MultiDelay, MultiEQ, Filtr8, Convo, Rot8, MixPan, Circul8
- [x] Batch 2 (src/dsp/beast/tools2.ts, grains.ts, screens/transform/Clatter.tsx): Granul8, Brassage, Splatter, Splutter, Clatter (instrument view)
- [ ] Batch 3: Equal8 (spectral snapshot filtering), Loc8 / Matrix / MixBus (stereo routing; mostly redundant), EXTERNALinput / Plugger / VST8 / Meters (no browser equivalent, skipped)

## Voice: a mouth take guides Compose
- [x] Compose → Voice: record or open a mouth take; it is cut into gestures (loudness contour, timing); every sound of a dropped folder/zip is measured (duration, contour, onset, brightness, noisiness); gestures are matched to the closest sounds; the piece places them at the gestures' times with each sound's amplitude reshaped to the mouth's contour. Mouth takes can be saved to the library (tag `mouth`, `type:...`).
- [x] Clatter driven by a mouth take: Mouth score panel; each gesture triggers a Clatter sound at its time, as loud and as long as the gesture, shaped by the mouth contour, brightness steering pitch.
- [ ] Tune the descriptors and weights on real mouth takes and real matter.
