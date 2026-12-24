/**
 * Vocal gestures: short human articulations used as musical material. They are ordinary library sounds that carry a
 * `vocal` record (and optionally `punct` roles); this file holds the shared vocabulary and helpers.
 */
import { useApp } from '../state/store';
import type { Sound, VocalGestureMetadata } from './types';

export const VOCAL_TAG = 'vocal';

export const CATEGORIES = ['Clicks', 'Ejectives', 'Implosives', 'Uvulars', 'Pharyngeals', 'Glottals', 'Laterals', 'Nasals', 'Trills', 'Vowels', 'Voice qualities', 'Non-lexical gestures', 'Plosives', 'Fricatives', 'Affricates', 'Liquids', 'Breath'];

export const PUNCT: [string, string][] = [
  ['full stop', 'abrupt, closed, decisive transient'], ['comma', 'soft, short, connective'], ['question', 'rising or unresolved'],
  ['exclamation', 'strong, energetic attack'], ['ellipsis', 'breath, fade or suspended vowel'], ['colon', 'two-part, anticipates what follows'],
  ['interruption', 'sudden cut or unexpected articulation'], ['transition', 'connects two sound events'],
];

export const DELIVERY: NonNullable<VocalGestureMetadata['delivery']>[] = ['neutral', 'whispered', 'breathy', 'voiced', 'exaggerated', 'other'];
export const VOICING: NonNullable<VocalGestureMetadata['voicing']>[] = ['voiced', 'voiceless', 'mixed', 'not-applicable'];
export const SOURCES: NonNullable<VocalGestureMetadata['sourceType']>[] = ['unknown', 'self-recorded', 'licensed-recording', 'public-domain', 'reference', 'other'];

/** a starter vocabulary: picking one only fills in the form, and everything stays editable */
export interface Starter { ipa: string; name: string; category: string; place?: string; manner?: string; voicing?: VocalGestureMetadata['voicing'] }
export const STARTERS: Starter[] = [
  { ipa: 'ǀ', name: 'dental click', category: 'Clicks', place: 'dental', manner: 'click', voicing: 'voiceless' },
  { ipa: 'ǃ', name: 'alveolar click', category: 'Clicks', place: 'alveolar', manner: 'click', voicing: 'voiceless' },
  { ipa: 'ǁ', name: 'lateral click', category: 'Clicks', place: 'lateral', manner: 'click', voicing: 'voiceless' },
  { ipa: 'ʘ', name: 'bilabial click', category: 'Clicks', place: 'bilabial', manner: 'click', voicing: 'voiceless' },
  { ipa: 'pʼ', name: 'bilabial ejective', category: 'Ejectives', place: 'bilabial', manner: 'ejective', voicing: 'voiceless' },
  { ipa: 'tʼ', name: 'alveolar ejective', category: 'Ejectives', place: 'alveolar', manner: 'ejective', voicing: 'voiceless' },
  { ipa: 'kʼ', name: 'velar ejective', category: 'Ejectives', place: 'velar', manner: 'ejective', voicing: 'voiceless' },
  { ipa: 'ɓ', name: 'bilabial implosive', category: 'Implosives', place: 'bilabial', manner: 'implosive', voicing: 'voiced' },
  { ipa: 'ɗ', name: 'alveolar implosive', category: 'Implosives', place: 'alveolar', manner: 'implosive', voicing: 'voiced' },
  { ipa: 'ɠ', name: 'velar implosive', category: 'Implosives', place: 'velar', manner: 'implosive', voicing: 'voiced' },
  { ipa: 'q', name: 'voiceless uvular stop', category: 'Uvulars', place: 'uvular', manner: 'stop', voicing: 'voiceless' },
  { ipa: 'χ', name: 'voiceless uvular fricative', category: 'Uvulars', place: 'uvular', manner: 'fricative', voicing: 'voiceless' },
  { ipa: 'ʁ', name: 'voiced uvular fricative', category: 'Uvulars', place: 'uvular', manner: 'fricative', voicing: 'voiced' },
  { ipa: 'ħ', name: 'voiceless pharyngeal fricative', category: 'Pharyngeals', place: 'pharyngeal', manner: 'fricative', voicing: 'voiceless' },
  { ipa: 'ʕ', name: 'voiced pharyngeal approximant', category: 'Pharyngeals', place: 'pharyngeal', manner: 'approximant', voicing: 'voiced' },
  { ipa: 'ʔ', name: 'glottal stop', category: 'Glottals', place: 'glottal', manner: 'stop', voicing: 'voiceless' },
  { ipa: 'h', name: 'voiceless glottal fricative', category: 'Glottals', place: 'glottal', manner: 'fricative', voicing: 'voiceless' },
  { ipa: 'ɦ', name: 'voiced glottal fricative', category: 'Glottals', place: 'glottal', manner: 'fricative', voicing: 'voiced' },
  { ipa: 'ɬ', name: 'voiceless lateral fricative', category: 'Laterals', place: 'alveolar', manner: 'lateral fricative', voicing: 'voiceless' },
  { ipa: 'ɮ', name: 'voiced lateral fricative', category: 'Laterals', place: 'alveolar', manner: 'lateral fricative', voicing: 'voiced' },
  { ipa: 'm', name: 'bilabial nasal', category: 'Nasals', place: 'bilabial', manner: 'nasal', voicing: 'voiced' },
  { ipa: 'n', name: 'alveolar nasal', category: 'Nasals', place: 'alveolar', manner: 'nasal', voicing: 'voiced' },
  { ipa: 'ŋ', name: 'velar nasal', category: 'Nasals', place: 'velar', manner: 'nasal', voicing: 'voiced' },
  { ipa: 'ɲ', name: 'palatal nasal', category: 'Nasals', place: 'palatal', manner: 'nasal', voicing: 'voiced' },
  { ipa: 'r', name: 'alveolar trill', category: 'Trills', place: 'alveolar', manner: 'trill', voicing: 'voiced' },
  { ipa: 'ʀ', name: 'uvular trill', category: 'Trills', place: 'uvular', manner: 'trill', voicing: 'voiced' },
  { ipa: 'ʙ', name: 'bilabial trill', category: 'Trills', place: 'bilabial', manner: 'trill', voicing: 'voiced' },
  { ipa: 'ə', name: 'central vowel (schwa)', category: 'Vowels', manner: 'vowel', voicing: 'voiced' },
  { ipa: 'ɨ', name: 'close central unrounded vowel', category: 'Vowels', manner: 'vowel', voicing: 'voiced' },
  { ipa: 'ɯ', name: 'close back unrounded vowel', category: 'Vowels', manner: 'vowel', voicing: 'voiced' },
  { ipa: 'y', name: 'close front rounded vowel', category: 'Vowels', manner: 'vowel', voicing: 'voiced' },
  { ipa: 'ø', name: 'close-mid front rounded vowel', category: 'Vowels', manner: 'vowel', voicing: 'voiced' },
  { ipa: '', name: 'breath / sigh', category: 'Non-lexical gestures', voicing: 'not-applicable' },
  { ipa: '', name: 'whispered vowel', category: 'Voice qualities', voicing: 'voiceless' },
  { ipa: '', name: 'lip pop', category: 'Non-lexical gestures', voicing: 'not-applicable' },
  { ipa: '', name: 'tongue release', category: 'Non-lexical gestures', voicing: 'not-applicable' },
];

export const isVocal = (s: Sound) => !!s.vocal;

/** one lowercase string with everything searchable about a gesture (IPA, names, articulation, language, roles, tags) */
export function vocalText(s: Sound): string {
  const v = s.vocal;
  if (!v) return '';
  return [v.ipaSymbol, v.displayName, s.name, v.category, v.articulationPlace, v.articulationManner, v.voicing, v.airflow, v.language, v.dialectOrVariety, v.delivery, ...(s.punct ?? []), ...s.tags]
    .filter(Boolean).join(' ').toLowerCase();
}

/** every term of the query must appear; IPA symbols are matched as typed */
export function matchesVocal(s: Sound, query: string): boolean {
  const t = vocalText(s);
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => t.includes(w));
}

/** gives a sound its vocal record (merging into any it already has) and the `vocal` tag */
export function setVocal(id: string, patch: Partial<VocalGestureMetadata>, punct?: string[]) {
  const app = useApp.getState();
  const s = app.sounds.find((x) => x.id === id);
  if (!s) return;
  const vocal: VocalGestureMetadata = { displayName: s.name, category: 'Non-lexical gestures', sourceType: 'unknown', ...s.vocal, ...patch };
  const tags = s.tags.includes(VOCAL_TAG) ? s.tags : [...s.tags, VOCAL_TAG];
  app.updateSound(id, { vocal, tags, ...(punct ? { punct } : {}) });
}

/** next take number for this symbol and delivery, so takes never overwrite one another */
export function nextTake(ipa: string, name: string, delivery?: string): number {
  const same = useApp.getState().sounds.filter((s) => s.vocal && (s.vocal.ipaSymbol ?? '') === ipa && s.vocal.displayName === name && s.vocal.delivery === delivery);
  return same.reduce((m, s) => Math.max(m, s.vocal?.takeNumber ?? 0), 0) + 1;
}

/** whether a sound may be handed to someone else (stem export): its rights must be known */
export function exportable(s: Sound): boolean {
  const t = s.vocal?.sourceType;
  return !t || t === 'self-recorded' || t === 'public-domain' || t === 'licensed-recording';
}
