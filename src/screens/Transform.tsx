import { useEffect, useMemo, useRef, useState } from 'react';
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
import { Chain } from './transform/Chain';
import { Deck } from './transform/Deck';
import { ModulePanel } from './transform/ModulePanel';
import { ModMatrix } from './transform/ModEditor';
import { MutatePanel } from './transform/MutatePanel';
import { Palette } from './transform/Palette';
import { TextureEngine } from './transform/TextureEngine';
import { ParticleEngine } from './transform/ParticleEngine';
import { ScreenFrame } from './ScreenFrame';

/** Turns rendered audio into an AudioBuffer the deck can play. */
async function toBuffer(a: Audio): Promise<AudioBuffer> {
  const ctx = await engine.ensure();
  const b = ctx.createBuffer(a.ch.length, a.ch[0].length, a.sr);
  a.ch.forEach((d, c) => b.copyToChannel(d as Float32Array<ArrayBuffer>, c));
  return b;
}

export function Transform() {
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const peaks = useApp((s) => (s.selectedId ? s.peaks[s.selectedId] : undefined));
  const audioRev = useApp((s) => s.audioRev);
  const chain = useApp((s) => s.chain);
  const warmth = useApp((s) => s.warmth);
  const view = useApp((s) => s.view);

  const [live, setLive] = useState(true);
  const [preview, setPreview] = useState<{ peaks: Float32Array; duration: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const recorder = useRef<TapRecorder | null>(null);
  const palette = useRef<HTMLDivElement>(null);
  /** what is currently on the deck: "src:<id>:<rev>" or "prev:<id>:<rev>:<chain>" */
  const deckKey = useRef('');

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
  const chainKey = useMemo(() => JSON.stringify(head.map((m) => [m.moduleId, m.params, m.mods, m.modSteps])), [head]);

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
    const delay = wantChain && id && deckKey.current.includes(`:${id}:`) ? 180 : 0;

    const timer = window.setTimeout(async () => {
      await deck.init();
      const src = sound ? await getBuffer(sound.id) : null;
      if (cancelled) return;
      if (!sound || !src) {
        deck.load(null);
        deckKey.current = '';
        setPreview(null);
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
        setMessage(null);
        return;
      }

      try {
        setBusy('rendering chain');
        const t0 = performance.now();
        const out = await renderChain(bufferToAudio(src), head, warmth / 100, (_f, label) => !cancelled && setBusy(`rendering ${label}`), ac.signal);
        if (cancelled) return;
        const buf = await toBuffer(out);
        if (cancelled) return;
        put(buf);
        deckKey.current = `prev:${sound.id}:${audioRev}:${chainKey}:${warmth}`;
        setPreview({ peaks: computePeaks(buf), duration: buf.duration });
        setMessage({ text: `hearing the chain · ${head.length} module(s) · ${secs(buf.duration)} · rendered in ${Math.round(performance.now() - t0)} ms${out.notes?.length ? ` · ${out.notes.join(' · ')}` : ''} · not saved until you render` });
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
  }, [sound?.id, audioRev, chainKey, warmth, live, view]); // eslint-disable-line react-hooks/exhaustive-deps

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
      if (!deck.output) return;
      const r = new TapRecorder();
      await r.start(deck.output);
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

  const doRender = async () => {
    if (!sound) return;
    setMessage(null);
    setBusy('rendering');
    const ac = new AbortController();
    renderAbort.current = ac;
    try {
      const src = await getBuffer(sound.id);
      if (!src) throw new Error('sound not available');
      const out = await renderChain(bufferToAudio(src), chain, warmth / 100, (_f, label) => setBusy(`rendering ${label}`), ac.signal);
      const names = active.map((m) => moduleById(m.moduleId)?.id.replace(/-/g, '_') ?? 'x');
      const s = await addRendered({
        channels: out.ch,
        sampleRate: out.sr,
        name: `${sound.name}_${names[names.length - 1] ?? 'render'}`,
        parents: [sound.id],
        tags: [...sound.tags],
        recipe: active.map((m) => ({ module: moduleById(m.moduleId)?.name ?? m.moduleId, params: m.params })),
      });
      useApp.getState().setLibraryTab('TRANSF');
      setMessage({ text: `rendered ${s.name} (${secs(s.duration)}) → library (TRANSF). select it to keep transforming.` });
    } catch (e) {
      if (e instanceof RenderCancelled) setMessage({ text: 'render cancelled' });
      else setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    renderAbort.current = null;
    setBusy(null);
  };

  if (view === 'texture') return <TextureEngine />;
  if (view === 'particle') return <ParticleEngine />;

  if (!sound) {
    return (
      <ScreenFrame
        title="Transform"
        subtitle="select a sound in the library"
        main={<div className="placeholder">pick a sound from the library to put on the deck</div>}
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
            <Button active={live} onClick={() => setLive(!live)}>
              Live chain {live ? 'on' : 'off'}
            </Button>
            <Button primary disabled={!!busy || active.length === 0} onClick={doRender}>▸ Render → library</Button>
            {renderAbort.current && <Button onClick={() => renderAbort.current?.abort()}>Cancel render</Button>}
            <span className="label" style={{ color: preview ? 'var(--accent)' : undefined }}>
              {busy ?? (preview ? 'deck is playing the chain result' : 'deck is playing the plain source')}
              {!busy && live && rate !== 1 ? ` · varispeed live ${rate.toFixed(2)}×` : ''}
              {!busy && live && liveLoop ? ' · loop live' : ''}
            </span>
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
