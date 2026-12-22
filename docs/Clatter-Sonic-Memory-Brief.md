# unPOINT — Clatter: Sonic Memory & Controlled Recurrence

## Implementation brief for Claude Code

### Objective

Improve Clatter so that generated events can form recognisable relationships over time.

The current generator can produce a large amount of variation, but events are largely selected and transformed independently. The result can feel like an accumulation of unrelated sounds rather than a coherent acousmatic composition.

Introduce a compositional memory system that allows a sound to disappear, return later, and remain recognisable even when transformed.

The central principle is:

> Variation creates alternatives. Lineage creates relationships. Recurrence creates musical memory.

This is a focused architectural and compositional improvement. Do not add more effect types or expand the number of independent randomisation controls.

---

# 1. Audit the current implementation first

Before editing:

- Inspect the current `Clatter.tsx` and all components it uses.
- Trace how source banks P and Q are populated and selected.
- Trace event generation, scheduling, playback, baking and recording.
- Inspect how pitch, slicing, fades, trajectories, reverb, dynamics and effects are randomised.
- Inspect how generated events are represented and whether event-level metadata survives recording and export.
- Inspect the existing sound-object lineage model and how parent relationships are stored.
- Identify the current Clatter performance recording and export paths.

Do not assume the previous implementation description is still accurate. Verify the current source.

Produce a short audit before making changes. Identify which existing controls can be grouped under higher-level controls and which must remain independently adjustable.

---

# 2. Core concept: Sonic Memory

Introduce a system that gives generated events a limited memory of previous events.

An event should be able to:

1. Appear for the first time.
2. Become part of a recognisable sound identity.
3. Disappear while other events occur.
4. Return later, either as the original source or as a transformed relative.
5. Establish a lineage with the earlier event.

The generator should not simply replay an identical buffer whenever recurrence occurs. It should be able to preserve selected identity characteristics while changing other characteristics.

The composer must retain control over the relationships. Do not make the system behave as an opaque automatic composer.

---

# 3. Sound Families

Introduce the concept of a **Sound Family**.

A family groups sound objects that should be treated as related in a composition.

Initially, families should be assigned manually using existing library sound IDs. Do not introduce AI sound recognition or expensive automatic classification in this phase.

A family can contain multiple different recordings. They do not have to be identical or near-duplicates; they should have a meaningful compositional relationship.

Examples:

- Metallic impacts and resonances.
- Mechanical clicks, motors and friction.
- Organic impacts, wood and leaves.
- Water, droplets and flowing textures.

## Requirements

- Allow the composer to assign existing sound objects to a family.
- Allow a family to be selected as an event source.
- Allow Clatter to select different objects from the same family.
- Preserve the original source ID for every generated event.
- Do not duplicate or destructively modify the original library sound.
- Do not force every sound into a family. Unassigned sounds must remain usable.

Keep family management lightweight. Avoid building a large new library-management subsystem.

---

# 4. Event memory and identity

Add event-level metadata so that Clatter can remember what has happened.

Use the following as a conceptual model. Adapt it to existing project types rather than creating duplicate or incompatible data structures.

```ts
interface SoundIdentity {
  familyId?: string;
  sourceId: string;
  attack?: number;
  spectralProfile?: number[];
  gesture?: number[];
}

interface ClatterEvent {
  id: string;
  identity: SoundIdentity;
  parentEventId?: string;
  generation: number;
  transformation?: {
    pitch?: number;
    duration?: number;
    spectralChange?: number;
    spatialChange?: number;
  };
}
```

The metadata should identify:

- The original source sound.
- Its family, if assigned.
- Whether the event is a recurrence or descendant of an earlier event.
- Which event it descends from.
- The degree or generation of transformation.
- Which identity characteristics were intended to survive.

Do not claim that a numerical identity profile guarantees perceptual recognition. Initially, identity preservation can be based on source and family relationships, with a small number of measurable or manually controlled characteristics.

If spectral or attack analysis is not already available, do not build a complex analysis engine for this task.

---

# 5. Recurrence behaviour

Introduce a recurrence mechanism that can schedule the return of earlier sound identities.

A recurrence does not have to use the exact same recording. It can select another recording from the same family.

Support three behaviours:

## A. Echo of identity

The original source returns with relatively subtle changes.

Possible changes:

- Pitch.
- Duration.
- Playback position.
- Spatial position.
- Filtering or spectral character.

The sound should remain close to its original identity.

## B. Mutation

The original source returns with a more substantial transformation.

Possible changes:

- Pitch and duration.
- Slicing or playback direction, where supported.
- Existing spectral or time transformations.
- Existing effects and spatial processing.

The sound should still retain selected identity characteristics.

## C. Distant relative

A different source from the same family is selected.

It should retain a family relationship without sounding like a simple replay of the original.

Do not invent new DSP to implement these behaviours. Use existing source selection and transformation functionality.

---

# 6. Recurrence timing

The composer should be able to control when a sound can return.

Start with event-count-based recurrence:

- Minimum number of intervening events.
- Maximum number of intervening events.
- Probability of recurrence when eligible.

For example, an event may become eligible to return after 4 events and remain eligible until 12 events have occurred.

Do not make recurrence happen immediately after the source event by default. The purpose is to create musical memory through absence and return.

Avoid a complicated scheduler in the first implementation. Use the existing event scheduling architecture and ensure recurrence does not create an infinite chain of events.

Provide safeguards:

- A maximum recurrence generation or depth.
- A maximum number of pending recurrence events.
- No recurrence of an event that is already a recurrence unless explicitly permitted.
- No event should be scheduled beyond the composition's end.
- Reset memory correctly when the performance is cleared or regenerated.

If the current architecture cannot support reliable event-count scheduling, explain the limitation before implementing a workaround.

---

# 7. Three high-level compositional controls

Reduce the need to adjust many independent randomisation controls by introducing three high-level controls.

These should coordinate existing parameters, not replace or disconnect the underlying controls.

## Variation

Controls how different individual events can become.

- Low: smaller changes and narrower random ranges.
- High: broader changes and more diverse event characteristics.

## Identity

Controls how strongly events preserve characteristics of their source or family.

- Low: source identity can be heavily altered.
- High: preserve more of the original source's recognisable characteristics.

## Recurrence

Controls how often previous identities return.

- Low: most events appear only once.
- High: more previous identities return after a period of absence.

### Important interaction

Variation and Identity should not be treated as simple opposites.

The system must allow high variation and high identity simultaneously. For example, pitch, duration and spatial position can change substantially while the source's attack or spectral character remains recognisable.

These controls should influence existing parameters in a predictable and documented way.

Do not add another layer of random behaviour without explaining how it affects event generation.

---

# 8. Preserve advanced controls

Do not remove the existing advanced controls merely to simplify the interface.

Instead:

- Keep the three high-level controls prominent.
- Move detailed randomisation settings into an Advanced section.
- Preserve individual controls where they provide meaningful creative control.
- Avoid exposing several controls that perform nearly the same function.
- Make the relationship between high-level controls and advanced settings clear.

The user must be able to understand why changing Variation, Identity or Recurrence changes the generated result.

Do not create decorative controls or controls that are not connected to working behaviour.

---

# 9. Preserve the existing Clatter generator

The existing independent random generator must remain available.

Add a clear mode distinction:

- **Independent** — events are generated without deliberate recurrence relationships, preserving the existing behaviour.
- **Memory** — event generation uses sound families, event history and recurrence.

Do not silently change the behaviour of existing projects or saved configurations.

If a new mode is introduced, choose a backward-compatible default for existing projects.

Do not change existing fade, pitch, slicing, trajectory, reverb, dynamics or effects behaviour unless a specific change is required to integrate the new system.

---

# 10. Lineage and performance recording

Clatter should preserve the relationships it creates.

Currently, inspect whether the performance recording path stores source ancestry. If it does not, extend it so that generated performance objects retain their event relationships.

Requirements:

- Preserve the original source sound ID.
- Preserve family ID where applicable.
- Preserve parent event ID for recurrences and descendants.
- Preserve transformation metadata.
- Preserve the distinction between an original event, a recurrence and a distant relative.
- Keep the existing sound-object lineage model compatible.

Do not make every event a separate library object unless the current architecture requires that. Event metadata can be stored in the performance record, with source references retained.

Ensure recording and export do not lose the event history.

---

# 11. Visual feedback

Provide a compact way to see the memory relationships during or after generation.

A full complex graph editor is not required in this phase.

At minimum, show:

- Which family an event belongs to.
- Whether it is a first appearance or recurrence.
- Which earlier event it relates to.
- Its recurrence or generation number.

A simple timeline or event list with relationship markers is sufficient for the first version.

If a lineage graph is implemented, it should be a visualisation of actual stored relationships, not a speculative graph generated from sound similarity.

The user should be able to inspect a relationship and understand why two events are connected.

---

# 12. Musical behaviour and acceptance tests

Test the system with a small number of deliberately different sources.

## Test A — One source, recurring identity

- Use one source sound.
- Generate several unrelated intervening events.
- Allow the original sound to return.
- Verify that the returning sound is recognisable but transformed.

## Test B — Multiple sources in one family

- Assign three different recordings to one family.
- Generate events from the family.
- Allow distant-relative recurrence.
- Verify that the returning source can differ while retaining the family relationship.

## Test C — High variation, high identity

- Set Variation high.
- Set Identity high.
- Verify that events can change substantially while retaining selected identity characteristics.

## Test D — Low recurrence

- Set Recurrence low.
- Verify that events mostly appear once.

## Test E — Performance recording

- Record a performance containing first appearances, mutations and recurrences.
- Verify that the resulting performance retains source and parent-event relationships.

## Test F — Independent mode

- Use Independent mode.
- Verify that the existing Clatter behaviour remains available and does not accidentally use memory-based recurrence.

---

# 13. Technical constraints

Mandatory:

1. Do not rewrite the existing sound-generation engine.
2. Do not add new effect types.
3. Do not add a new family of randomisation parameters.
4. Do not introduce AI sound recognition.
5. Do not duplicate existing DSP.
6. Do not destructively modify source recordings.
7. Do not break existing projects or saved configurations.
8. Do not break performance recording or export.
9. Do not create infinite recurrence chains.
10. Do not claim perceptual identity preservation without testing it.
11. Do not report a feature as working merely because TypeScript compiles.
12. Keep the implementation incremental and reversible.

---

# 14. Implementation sequence

Work in stages.

## Stage 1 — Audit

Map current Clatter event generation, scheduling, source selection, recording and lineage.

Report the existing files, types and data paths that will be affected.

Do not modify code yet.

## Stage 2 — Event metadata

Add the smallest compatible event identity and ancestry model.

Verify that metadata survives event generation and performance recording.

## Stage 3 — Sound families

Add lightweight family assignment and family-based source selection.

Do not build a new library-management system.

## Stage 4 — Memory recurrence

Implement event-count-based recurrence with the three behaviours:

- Echo of identity.
- Mutation.
- Distant relative.

Use existing transformations only.

## Stage 5 — High-level controls

Add Variation, Identity and Recurrence.

Map these controls to existing generator behaviour and document the mapping.

## Stage 6 — Visual feedback

Show event families, first appearances and recurrences in a compact timeline or event list.

## Stage 7 — Verification

Run TypeScript checks, production build and browser tests.

Test actual audio output, event timing, recurrence, recording and export.

After each stage, report:

- Files changed.
- Existing behaviour preserved.
- New behaviour implemented.
- Known limitations.
- Tests performed.
- Remaining work.

Wait for confirmation before proceeding to the next stage if the changes affect saved data, event scheduling or the existing sound-object lineage model.

---

# Final product principle

Clatter should not merely produce a sequence of different sounds.

It should be able to create a sound world in which events have relationships, identities and histories.

A sound may appear once and disappear. It may return much later, transformed but recognisable. Another sound may emerge as a distant relative. Some sounds should never return.

The composer should be able to shape this behaviour without having to manage dozens of unrelated randomisation parameters.

**The objective is not more variation. It is meaningful variation, musical memory and recognition through transformation.**
