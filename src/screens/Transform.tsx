import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { computePeaks, getBuffer } from '../audio/buffers';
import { deck } from '../audio/deck';
import { engine } from '../audio/engine';
import { TapRecorder } from '../audio/tapRecorder';
import { Button } from '../components/ui';
import { moduleById } from '../dsp/modules';
import { RenderCancelled, bufferToAudio, renderChain } from '../dsp/render';
import type { Audio } from '../dsp/types';
import { secs } from '../lib/format';
import { addRendered } from '../lib/ingest';
import { useApp } from '../state/store';
import { MicromontageView, PhonogeneView, WavesetView } from './transform/Instruments';
import { MorphView } from './transform/Morph';
import { LpgView } from './transform/LowPassGate';
import { BreathView } from './transform/Breath';
import { HachoirView } from './transform/Hachoir';
import { ManegeView } from './transform/Manege';
import { ObliqueView } from './transform/Oblique';
import { EvolutionView } from './transform/Evolution';
import { CutupView } from './transform/Cutup';
import { SoundMagicView } from './transform/SoundMagic';
import { TurntableView } from './transform/Turntable';
import { LoopsView } from './transform/Loops';
import { SwarmView } from './transform/Swarm';
import { SpeakView } from './transform/Speak';
import { VoidView } from './transform/Void';
import { CouveeView } from './transform/Couvee';
import { CorpusView } from './transform/Corpus';
import { LearnView } from './transform/Learn';
import { StudyView } from './transform/Study';
import { ClatterView } from './transform/Clatter';
import { SoundMapView } from './transform/SoundMap';
import { Chain } from './transform/Chain';
import { Deck } from './transform/Deck';
import { ModulePanel } from './transform/ModulePanel';
import { ModMatrix } from './transform/ModEditor';
import { MutatePanel } from './transform/MutatePanel';
import { Palette } from './transform/Palette';
import { TextureEngine } from './transform/TextureEngine';
import { ParticleEngine } from './transform/ParticleEngine';
import { ScreenFrame } from './ScreenFrame';
import { FxDock } from './transform/FxDock';

/** the instruments that send their sound through an FX channel of their own (Hachoir plays in its own page, Texture and Particle through the deck) */
const INSTRUMENT_VIEWS: Record<string, [string, ComponentType]> = {
  phono: ['Phonogène', PhonogeneView], micro: ['Micromontage', MicromontageView], waveset: ['Wavesets', WavesetView], morph: ['Morph', MorphView],
  lpg: ['Low-pass gate', LpgView], clatter: ['Clatter', ClatterView], breath: ['Breath', BreathView], loops: ['Loops', LoopsView],
  swarm: ['Swarm', SwarmView], speak: ['Speak', SpeakView], void: ['VOID', VoidView], couvee: ['Couvée', CouveeView],
  corpus: ['Corpus', CorpusView], learn: ['Learning', LearnView], study: ['Object study', StudyView], soundmap: ['Sound map', SoundMapView], turntable: ['Bare turntable', TurntableView], cutup: ['Cut-up turntables', CutupView], soundmagic: ['SoundMagic', SoundMagicView],
};

/** Turns rendered audio into an AudioBuffer the deck can play. */
async function toBuffer(a: Audio): Promise<AudioBuffer> {
  const ctx = await engine.ensure();
  const b = ctx.createBuffer(a.ch.length, a.ch[0].length, a.sr);
  a.ch.forEach((d, c) => b.copyToChannel(d as Float32Array<ArrayBuffer>, c));
  return b;
}

/** Applies, offline, what the deck does live at the end of the chain: the endless loop of a region, then the playback speed. */
function bakeLive(a: Audio, speed: number, loop: { params: Record<string, number | string> } | null): Audio {
  let out = a;
  if (loop) {
    const def = moduleById('loop-region');
    const total = out.ch[0].length;
    const st = Math.min(total - 1, Math.round(((loop.params.start as number) / 100) * total));
    const L = Math.min(Math.round(((loop.params.length as number) / 1000) * out.sr), total - st);
    const region: Audio = { ch: out.ch.map((d) => d.slice(st, st + L)), sr: out.sr };
    // the deck keeps looping while you listen: bake the region repeated "Repeats" times, seam-crossfaded
    out = def ? (def.process({ ...region }, { start: 0, length: (L / out.sr) * 1000, repeats: loop.params.repeats ?? 8, xfade: loop.params.xfade ?? 8 }, { warmth: 0, getAudio: async () => null }) as Audio) : region;
  }
  if (Math.abs(speed - 1) > 1e-6) {
    const vs = moduleById('varispeed');
    if (vs) out = vs.process(out, { speed }, { warmth: 0, getAudio: async () => null }) as Audio;
  }
  return out;
}

export function Transform() {
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const peaks = useApp((s) => (s.selectedId ? s.peaks[s.selectedId] : undefined));
  const audioRev = useApp((s) => s.audioRev);
  const chain = useApp((s) => s.chain);
  const warmth = useApp((s) => s.warmth);
  const lowCpu = useApp((s) => s.lowCpu);
  const view = useApp((s) => s.view);

  const [live, setLive] = useState(true);
  const [preview, setPreview] = useState<{ peaks: Float32Array; duration: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** which sound + chain the preview on the deck was rendered from */
  const [previewKey, setPreviewKey] = useState('');
  /** the last commit to the library: what it was made from, and its name */
  const [committed, setCommitted] = useState<{ key: string; name: string } | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const recorder = useRef<TapRecorder | null>(null);
  const palette = useRef<HTMLDivElement>(null);
  /** what is currently on the deck: "src:<id>:<rev>" or "prev:<id>:<rev>:<chain>" */
  const deckKey = useRef('');
  /** the audio of the current preview, so a commit can reuse exactly what was heard */
  const previewAudio = useRef<{ key: string; audio: Audio } | null>(null);
  /** the last rendered preview as a buffer, so switching A/B back to the result is instant (no re-render) */
  const previewBuf = useRef<{ key: string; buf: AudioBuffer } | null>(null);

  // the deck owns the transport while this screen is open
  useEffect(() => {
    let alive = true;
    void deck.init().then(() => {
      if (alive) engine.attach(deck);
    });
    return () => {
      alive = false;
      recorder.current?.stop();
      recorder.current = null;
      deck.release();
      deck.pause();
      engine.attach(null);
    };
  }, []);

  // B key: A/B between the source and the result
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))) return;
      if (e.key === 'b' || e.key === 'B') setLive((x) => !x);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const active = useMemo(() => chain.filter((m) => m.enabled), [chain]);

  /**
   * Varispeed and Loop at the end of the chain are only playback behaviour, so they run live on the deck
   * (continuous, no re-rendering). Everything before them is rendered.
   */
  const { head, rate, liveLoop } = useMemo(() => {
    let end = active.length;
    let r = 1;
    let loop: (typeof active)[number] | null = null;
    while (end > 0 && (active[end - 1].moduleId === 'varispeed' || active[end - 1].moduleId === 'loop-region')) {
      const m = active[end - 1];
      if (m.moduleId === 'varispeed') {
        const sp = m.params.speed as number;
        r *= Math.abs(sp) < 0.05 ? (sp < 0 ? -0.05 : 0.05) : sp;
      } else if (!loop) {
        loop = m; // the last Loop in the chain wins
      }
      end--;
    }
    return { head: active.slice(0, end), rate: r, liveLoop: loop };
  }, [active]);
  const chainKey = useMemo(() => JSON.stringify(head.map((m) => [m.moduleId, m.params, m.mods, m.modSteps, m.gain])), [head]);

  useEffect(() => {
    deck.setRate(live ? rate : 1);
  }, [rate, live]);
  useEffect(() => () => deck.setRate(1), []);

  /**
   * Keeps the deck in step with the selection and the chain:
   * no active modules (or live off) -> the plain source; otherwise the chain's result, re-rendered
   * a moment after the last change. The playhead and play state survive each swap.
   */
  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    const id = sound?.id;
    if (view !== 'chain') {
      deckKey.current = ''; // the texture engine owns the deck; reload the source when we come back
      return;
    }
    const wantChain = live && head.length > 0;
    // tweaking a slider while already previewing this sound: wait for the hand to stop
    const delay = wantChain && id && deckKey.current.includes(`:${id}:`) ? (lowCpu ? 700 : 180) : 0;

    const timer = window.setTimeout(async () => {
      await deck.init();
      const src = sound ? await getBuffer(sound.id) : null;
      if (cancelled) return;
      if (!sound || !src) {
        deck.load(null);
        deckKey.current = '';
        setPreview(null);
        setPreviewKey('');
        return;
      }
      const sameSound = deckKey.current.includes(`:${sound.id}:`);
      const put = (b: AudioBuffer) => (sameSound ? deck.swap(b) : deck.load(b));

      if (!wantChain) {
        const key = `src:${sound.id}:${audioRev}`;
        if (deckKey.current !== key) {
          put(src);
          deckKey.current = key;
        }
        setPreview(null);
        setPreviewKey('');
        setMessage(null);
        return;
      }

      const pkey = `${sound.id}:${audioRev}:${chainKey}:${warmth}`;
      if (previewBuf.current?.key === pkey) {
        // A/B back to a result already rendered: put it straight back
        if (deckKey.current !== `prev:${pkey}`) put(previewBuf.current.buf);
        deckKey.current = `prev:${pkey}`;
        setPreview({ peaks: computePeaks(previewBuf.current.buf), duration: previewBuf.current.buf.duration });
        setPreviewKey(pkey);
        return;
      }
      try {
        setBusy('rendering the preview');
        const t0 = performance.now();
        // low-CPU previews use fewer renders for modulated settings; committed renders never do
        const cheap = lowCpu ? head.map((m) => (m.mods && Object.keys(m.mods).length ? { ...m, modSteps: Math.min(m.modSteps ?? 5, 3) } : m)) : head;
        const out = await renderChain(bufferToAudio(src), cheap, warmth / 100, (_f, label) => !cancelled && setBusy(`rendering ${label}`), ac.signal);
        if (cancelled) return;
        const buf = await toBuffer(out);
        if (cancelled) return;
        put(buf);
        previewBuf.current = { key: pkey, buf };
        previewAudio.current = { key: `${sound.id}:${audioRev}:${chainKey}:${warmth}`, audio: out };
        deckKey.current = `prev:${sound.id}:${audioRev}:${chainKey}:${warmth}`;
        setPreview({ peaks: computePeaks(buf), duration: buf.duration });
        setPreviewKey(`${sound.id}:${audioRev}:${chainKey}:${warmth}`);
        setMessage({ text: `preview ready · ${head.length} processor(s) · ${secs(buf.duration)} · rendered in ${Math.round(performance.now() - t0)} ms${out.notes?.length ? ` · ${out.notes.join(' · ')}` : ''} · not saved until you commit it to the library` });
      } catch (e) {
        if (cancelled || e instanceof RenderCancelled) return;
        console.error('chain failed', e);
        setMessage({ text: e instanceof Error ? e.message : 'chain failed', error: true });
      } finally {
        if (!cancelled) setBusy(null);
      }
    }, delay);

    return () => {
      cancelled = true;
      ac.abort(); // stop a render nobody is waiting for any more
      window.clearTimeout(timer);
    };
  }, [sound?.id, audioRev, chainKey, warmth, live, view, lowCpu]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Loop points on the deck: a live Loop module (last in the chain) takes over, with its own
   * start, length and crossfade; otherwise the loop region drawn in Listen & Classify applies to the plain source.
   */
  const deckDuration = preview?.duration ?? sound?.duration ?? 0;
  const loopWasOn = useRef<boolean | null>(null);
  const loopStartPct = liveLoop ? (liveLoop.params.start as number) : 0;
  const loopLenMs = liveLoop ? (liveLoop.params.length as number) : 0;
  const loopFadeMs = liveLoop ? (liveLoop.params.xfade as number) : 0;
  useEffect(() => {
    if (live && liveLoop && deckDuration > 0) {
      const st = Math.min(deckDuration - 0.01, (loopStartPct / 100) * deckDuration);
      const en = Math.min(deckDuration, st + loopLenMs / 1000);
      if (loopWasOn.current === null) {
        loopWasOn.current = deck.isLooping();
        // jump into the loop the first time it appears
        if (deck.position() < st || deck.position() >= en) deck.seek(st);
      }
      deck.setLoopFade(Math.max(0, loopFadeMs / 1000));
      deck.setRegion({ start: st, end: Math.max(st + 0.01, en) });
      deck.setLoop(true);
    } else {
      if (loopWasOn.current !== null) {
        deck.setLoop(loopWasOn.current);
        loopWasOn.current = null;
      }
      deck.setLoopFade(0.03);
      deck.setRegion(!preview && sound?.loop ? sound.loop : null);
    }
  }, [live, !!liveLoop, loopStartPct, loopLenMs, loopFadeMs, deckDuration, sound?.loop?.start, sound?.loop?.end, !!preview]); // eslint-disable-line react-hooks/exhaustive-deps

  // recording clock
  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => setRecSeconds(recorder.current?.seconds() ?? 0), 100);
    return () => window.clearInterval(t);
  }, [recording]);

  const toggleRec = async () => {
    if (!sound) return;
    if (!recording) {
      const tap = engine.heard ?? deck.output;
      if (!tap) return;
      const r = new TapRecorder();
      await r.start(tap);
      recorder.current = r;
      setRecSeconds(0);
      setRecording(true);
      return;
    }
    const take = recorder.current?.stop();
    recorder.current = null;
    setRecording(false);
    if (!take) {
      setMessage({ text: 'nothing was recorded', error: true });
      return;
    }
    const s = await addRendered({
      channels: take.channels,
      sampleRate: take.sampleRate,
      name: `${sound.name}_scrub`,
      parents: [sound.id],
      tags: [...sound.tags],
      recipe: [{ module: 'scrub deck', params: {} }],
    });
    useApp.getState().setLibraryTab('TRANSF');
    setMessage({ text: `saved ${s.name} to the library (TRANSF)` });
  };

  const renderAbort = useRef<AbortController | null>(null);
  /** the full chain (including live varispeed/loop) this sound would be committed with */
  const fullKey = `${sound?.id}:${JSON.stringify(active.map((m) => [m.moduleId, m.params, m.mods, m.modSteps, m.gain]))}:${warmth}`;

  const doRender = async () => {
    if (!sound) return;
    setMessage(null);
    setBusy('rendering for the library');
    const ac = new AbortController();
    renderAbort.current = ac;
    try {
      const src = await getBuffer(sound.id);
      if (!src) throw new Error('sound not available');
      // what you hear = the chain up to the live Varispeed / Loop, then the deck's own playback.
      // Reuse the preview audio if it is current, otherwise render the same head again.
      const key = `${sound.id}:${audioRev}:${chainKey}:${warmth}`;
      let out: Audio;
      if (!live) out = await renderChain(bufferToAudio(src), chain, warmth / 100, (_f, label) => setBusy(`rendering ${label}`), ac.signal); // auto-preview off: nothing was being heard, so render the whole chain
      else if (head.length > 0 && previewAudio.current?.key === key) out = previewAudio.current.audio;
      else if (head.length > 0) out = await renderChain(bufferToAudio(src), head, warmth / 100, (_f, label) => setBusy(`rendering ${label}`), ac.signal);
      else out = bufferToAudio(src);
      if (live) out = bakeLive(out, rate * deck.baseSpeed(), liveLoop);
      const names = active.map((m) => moduleById(m.moduleId)?.id.replace(/-/g, '_') ?? 'x');
      const s = await addRendered({
        channels: out.ch,
        sampleRate: out.sr,
        name: `${sound.name}_${names[names.length - 1] ?? 'render'}`,
        parents: [sound.id],
        tags: [...sound.tags],
        recipe: active.map((m) => {
          const d = moduleById(m.moduleId);
          // recipes also record their id and DSP version, so a render can be traced and repeated exactly (seed is among the params)
          return { module: d?.name ?? m.moduleId, params: d?.recipe ? { ...m.params, recipeId: d.id, recipeVersion: d.recipe.version } : m.params };
        }),
      });
      useApp.getState().setLibraryTab('TRANSF');
      setCommitted({ key: fullKey, name: s.name });
      setMessage({ text: `committed ${s.name} (${secs(s.duration)}) to the library as a new sound object (TRANSF), made from ${sound.name}. Select it to keep transforming.` });
    } catch (e) {
      if (e instanceof RenderCancelled) setMessage({ text: 'render cancelled' });
      else setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    renderAbort.current = null;
    setBusy(null);
  };

  if (view === 'texture') return <TextureEngine />;
  if (view === 'particle') return <ParticleEngine />;
  if (view === 'hachoir') return <HachoirView />;
  if (view === 'manege') return <ManegeView />;
  if (view === 'oblique') return <ObliqueView />;
  if (view === 'evolution') return <EvolutionView />;
  const inst = INSTRUMENT_VIEWS[view];
  if (inst) {
    const V = inst[1];
    return (
      <>
        <V />
        <FxDock key={view} id={view} label={inst[0]} />
      </>
    );
  }

  if (!sound) {
    return (
      <ScreenFrame
        title="Transform"
        subtitle="select a sound in the library"
        main={
          <>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button primary onClick={() => useApp.getState().setView('speak')} title="record the sound of each letter, write a text, and the letters are assembled into the written words">Speak: letters → words →</Button>
              <Button primary onClick={() => useApp.getState().setView('void')} title="a no-input mixer: eight channels feeding themselves and each other through a feedback matrix">VOID: no-input mixer →</Button>
              <span className="label">need no sound from the library</span>
            </div>
            <div className="placeholder">pick a sound from the library to put on the deck, or open an instrument below</div>
            <Palette />
          </>
        }
      />
    );
  }

  const shownPeaks = preview?.peaks ?? peaks;
  const shownDuration = preview?.duration ?? sound.duration;

  return (
    <ScreenFrame
      title={sound.name}
      subtitle={`transforming · ${sound.origin} · ${secs(sound.duration)}`}
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button active={live} onClick={() => setLive(!live)} title="A/B: B plays the chain's result (re-rendered a moment after each change), A plays the untouched source. Switching back to a result already rendered is instant. Shortcut: B key">
              {live ? 'Hearing B · result' : 'Hearing A · source'}
            </Button>
            <Button primary disabled={!!busy || active.length === 0} onClick={doRender} title="Render the whole chain and save the result as a new sound object. The original is not changed.">▸ Commit to library</Button>
            {renderAbort.current && <Button onClick={() => renderAbort.current?.abort()}>Cancel render</Button>}
            <Button disabled={!sound} onClick={() => useApp.getState().setStage('classify')} title="Open this sound in Classify, where the waveform's trim tool cuts the start and end for good (saved as a new sound). To trim inside the chain instead, add the Trim processor from the Tradition tab.">✂ Trim this sound</Button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 1, border: '1px solid var(--line-strong)' }}>
            {(() => {
              const names = active.map((m) => moduleById(m.moduleId)?.name ?? m.moduleId);
              const current = !!preview && previewKey === `${sound.id}:${audioRev}:${chainKey}:${warmth}`;
              const state = busy ? busy : !active.length ? 'no chain: playing the original' : !live ? 'A: playing the untouched source' : current ? 'preview ready · up to date' : preview ? 'preview out of date' : 'waiting for a preview';
              const done = committed && committed.key === fullKey ? `committed as ${committed.name}` : committed ? `chain changed since ${committed.name}` : 'not committed';
              const cells: [string, string, boolean][] = [
                ['Processing', sound.name, false],
                ['Chain', names.length ? `${names.length}: ${names.join(' → ')}` : 'empty', false],
                ['Preview', state + (!busy && live && rate !== 1 ? ` · varispeed live ${rate.toFixed(2)}×` : '') + (!busy && live && liveLoop ? ' · loop live' : ''), current || !!busy],
                ['Library', done, !!committed && committed.key === fullKey],
              ];
              return cells.map(([k, v, on]) => (
                <div key={k} style={{ padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <span className="label">{k}</span>
                  <span style={{ color: on ? 'var(--accent)' : 'var(--fg)', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}>{v}</span>
                </div>
              ));
            })()}
          </div>
          {message && (
            <div style={{ color: message.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{message.text}</div>
          )}
          <Deck
            peaks={shownPeaks}
            duration={shownDuration}
            recording={recording}
            onToggleRec={toggleRec}
            recSeconds={recSeconds}
            loopRegion={
              live && liveLoop
                ? { start: Math.min(shownDuration - 0.01, (loopStartPct / 100) * shownDuration), end: Math.min(shownDuration, (loopStartPct / 100) * shownDuration + loopLenMs / 1000) }
                : !preview
                  ? (sound.loop ?? null)
                  : null
            }
          />
          <Chain
            sourceName={sound.name}
            sourceInfo={`${sound.kind === 'RAW' ? 'raw' : 'rendered'} · ${secs(sound.duration)}`}
            onAdd={() => palette.current?.scrollIntoView({ behavior: 'smooth' })}
          />
          <ModMatrix />
          <Palette ref={palette} />
          <MutatePanel />
        </>
      }
      right={<ModulePanel />}
    />
  );
}
