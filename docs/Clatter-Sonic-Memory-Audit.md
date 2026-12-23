# Clatter Sonic Memory — Stage 1 audit (no code changed)

Verified against the current source, branch `clatter-sonic-memory`, from main at `3f6fc44`.

## Where things live (all in `src/screens/transform/Clatter.tsx`)

| Concern | Current state |
|---|---|
| Sources | `Item { name, buf, peak, rms }`, held in `banks {P, Q}` (React state). Items from uploaded folders have **no id**. Items added from the library (`addFromLibrary`, ~l.421) are decoded copies and **drop the library sound id** — only the file name survives. |
| Selection | `draw(y)` (~l.440): picks bank P/Q by the `mix` slider, then a uniform random Item. Fully independent per event. No history anywhere. |
| Randomisation | `draw` also rolls pitch, portion (off/span), trajectory, reverb amount, level/tame, fade in/out, FX chain; `bake()` may replace the item with a Transform-processed buffer (`mods`). All stored as numbers in `Plan`. |
| Plan | `Plan` = every random choice for one sound. `Ev { t, plan }`. Plan has **no event id, parent, generation or family**. |
| Playback | `trigger()` → `draw` → optional `bake` → `playPlan(ctx, plan, when, dry, wetIn)`. Same `playPlan` is used by the offline stem export. |
| Scheduling | Not a scheduler: a `setTimeout` loop (`rate` ± `loose`) calls `trigger()`; events are decided at the moment they play. There is no future event list. |
| Recording | `recStart` + `events.current: Ev[]` (React ref, in memory only). "Record performance" → `addRendered({ parents: [], tags: [], recipe: [{module:'Clatter (played)'...}] })`. **Parents are empty**: the saved take has no ancestry. Events are lost on reload; they only live for stem export. |
| Export | `exportStems` re-renders `events.current` via `playPlan`; writes `sounds.csv` (file,start,source name,semis,traj,reverb,tamed,effects). No ids/relationships. |
| Lineage model | `Sound.parents: string[]` (library ids) and `Sound.recipe`; `Sound.tags: string[]`. No family field, no event concept. |

## Consequences for the brief

1. **Event-count recurrence is feasible without a new scheduler.** Because events are decided at trigger time, "return after N..M intervening events" is a history list plus a pending list checked inside `draw`: when an event becomes eligible and the probability roll passes, `draw` is told to reuse that identity instead of picking at random. No future-time scheduling needed; "not beyond the end" is moot in live mode (there is no composition end) and only matters if a length is added.
2. **Source ids must be added.** `Item` needs `sourceId` (library id when known, otherwise a stable id made at load, e.g. `file:<bank>:<name>:<size>`), otherwise "preserve the original source ID" cannot be satisfied for folders.
3. **Families:** the lightest fit is a `family:<name>` entry in the existing `Sound.tags` for library sounds, plus an in-memory family map for dropped files. Avoids a new library subsystem or a schema change. Assignment UI = a small chip row in the existing Clatter library picker. (Decision needed: see below.)
4. **Event metadata** (`id, identity, parentEventId, generation, relation, transformation`) is added to `Plan` — which survives into `events.current` and export automatically — and written as extra CSV columns. The saved library take can set `parents` to the distinct source library ids (so the existing lineage tree works) and put the event list in `recipe`/notes. Per-event full history is **not** persisted in the library today; keeping it across reloads would need a new stored field (affects saved data → confirm first).
5. **Behaviours map onto existing code:** echo = small pitch/offset/pan deltas around the parent Plan; mutation = larger deltas, optional reverse/slice, optionally re-`bake`; distant relative = pick another Item with the same family. No new DSP.
6. **High-level controls vs existing ones.** Proposed grouping (the existing sliders stay, moved under "Advanced", and the three controls scale their ranges, never overwrite them):
   - **Variation** scales: pitch range, portion length spread, reverb min–max spread, fade spread, tame chance, FX chance/length, trajectory variety.
   - **Identity** scales how much of the *parent's* Plan is inherited on a recurrence (source/family, level, portion offset, pitch, FX chain, pan kind) and the size of the deltas applied to it. Independent of Variation (high+high = large deltas on some axes, parent's source and character kept on others).
   - **Recurrence** = probability that an eligible past identity returns, with min/max intervening events, max depth, max pending.
   Stay independent: fade, band-pass, reverb preset/EQ, level matching, voice cap, bank mix, trigger rate/looseness, baked Transform palette.
7. **Mode switch** `Independent | Memory`, default Independent, is trivial and backward compatible (no saved Clatter config exists today — all Clatter state is component state).
8. **Visual feedback:** a compact event list under the performance panel (time, source, family, ●first / ↺echo / ≈mutation / ◇relative, parent #, generation), built from the stored `Plan` metadata.

## Conflict with the brief (needs a decision)

Stage 7 asks me to run `tsc`, the production build and browser tests. The standing rule for this project is that **I never run tests, builds, type-checks or the app; Nuno tests**. I will follow the project rule, so every stage ships with a "How to check" list, and nothing is reported as verified.

## Questions before Stage 2

- Family storage: `family:<name>` tags on library sounds (+ in-memory for dropped files) — OK?
- Persisting the memory/event list into the library on "Record performance": minimal (set `parents` + summarise in recipe) or add a new stored field?

## Stage 2 — done (event metadata, in-memory only)

- `Item` now has `sourceId` (library id, or `file:<size>:<name>` for dropped files) and optional `familyId`; baked items inherit both from the original.
- `Plan` now has `eid`, `parent?`, `gen`, `relation` (`first | echo | mutation | relative`). All events are currently `first`/gen 0; Memory mode will fill the rest in Stage 4.
- Stem-export `sounds.csv` gained columns: `event_id, source_id, family, parent_event, generation, relation`.
- Unchanged: library data, saved lineage, scheduling, all audio behaviour.

## Stage 3 — done (sound families)

Decisions: family = `family:<name>` tag on a library sound (no new storage format); dropped-folder sounds keep their family only in memory.

- `Item.familyId` is read from the library tag when a library sound is added to a bank, and set by the new **Sound families** panel in Clatter: name field → "all of bank P / Q" or "ticked library sounds". Library sounds also get/lose the tag in the library. An empty name clears the family.
- "Draw sounds from: all sounds | family X" restricts the random draw to one family (default: all, so existing behaviour is unchanged).
- Event source id and family are already in each event (`sounds.csv`).
- Not done yet: family-based recurrence (Stage 4).

## Compose from a Clatter export (added on request, outside the stages)

- `src/lib/roles.ts`: `analyse` measures a sound's envelope (active duration, onset ms, peak position, tail/head ratio, peak dB); `roleFrom` turns that into attack / continuation / ending; `parseCsv` reads sounds.csv.
- Clatter's "one file per sound" export writes those measurements into `sounds.csv` (`dur_s, onset_ms, peak_pos, tail_ratio, peak_db, role, portion_start_pct, portion_end_pct`), measured on the sound itself without the reverb tail. Packed-track exports leave the measurement columns empty.
- Compose → Auto: drop the export folder with its csv. Roles come from the csv measurements (so thresholds can be changed later without re-exporting); without them the audio is measured. Family, event id, parent event and source id are read too.
- "Build new sound objects": attack + up to N continuations + ending, crossfaded, with related parts (descendant > same source > same family) preferred; saved as OBJ with parents/family tag.
- "Compose in phrases": Auto places phrases instead of single sounds.
- "Save the parts, marked by role": dropped sounds go to the library with `phaseRole`, which Build already uses.

## Stage 4 — done (memory recurrence)

- New **Sonic memory** panel in Clatter: `Independent` (default, unchanged behaviour) / `Memory`.
- Memory mode counts events. Each new event can bring back an earlier one that has had at least `earliest` and at most `latest` other sounds since; the chance is per new sound (`recProb`). Past `latest` it is forgotten. Each event returns at most once.
- Three behaviours (weights): **echo** (same sound, pitch ±0.4 st, nearly the same portion/level/path/reverb, same fade and effects), **mutation** (same sound and effect chain, pitch ±7 st, a fresh portion, path and reverb), **distant relative** (another sound of the same family, pitch ±2 st of the parent's, the parent's effect chain; falls back to mutation if the family has no other sound).
- Returning sounds are not re-processed by the random Transform baking, so they keep their identity. Only existing draw/playback code is used.
- Safeguards: `depth` (generations a chain may reach; 1 = only first appearances return), `most remembered at once`, one return per event, memory cleared by Stop all and when switching mode.
- Every event's `parent`, `gen` and `relation` are filled and written to the export csv; the "last sound" line shows `↺ echo of e12 (gen 1)`.
- Not done: Variation / Identity / Recurrence master controls (Stage 5), event list (Stage 6). There is no composition end in live mode, so "not beyond the end" does not apply.

## Stage 5 — done (Variation, Identity, Recurrence)

Three sliders in the Sonic memory panel; 50 means every detailed setting works exactly as set, so existing behaviour is unchanged at the defaults. They scale, and never overwrite, the detailed settings.

| Control | Applies in | What it scales |
|---|---|---|
| Variation | Independent and Memory | the random ranges: pitch range, portion-length spread, reverb min–max spread, fade spread, chance of dynamics, chance of effects (0 = narrow, 100 = twice as wide) |
| Identity | Memory | how far a returning sound moves from its parent (pitch, portion jitter, level, reverb deltas, echo/mutation/relative alike), and how likely its effects are kept (always at 50 and above, never at 0) |
| Recurrence | Memory | the chance an eligible sound returns, and how many sounds are remembered |

Variation and Identity are independent axes: Variation widens what fresh choices (portion, path, space) can be, Identity governs what is carried over from the parent (source, effects, size of the pitch/level moves). The detailed return settings sit under "Advanced".
