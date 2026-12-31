/** #2327: what the player typed about his hero's body is saved and read back. */
import { expect, it } from 'vitest';

import { transformCharacterData } from '../data-transformers';
import { physicalTraits, serializePersonalityEnvelope } from '../personality-envelope';

import type { Character } from '@/types/character';

import { transformCharacterForStorage } from '@/types/character';

const BODY = { age: 34, height: 67, weight: 150, eyes: 'green', skin: 'olive', hair: 'grey braid' };
const load = (personality_notes: string): Character =>
  transformCharacterData({ id: 'h', race: 'Human', personality_notes } as never, {} as never, []);

it('the save of the wizard keeps them, and the sheet reads them back', () => {
  const sent = transformCharacterForStorage({ name: 'Mira', gender: 'female', ...BODY });
  const sheet = load(sent.personality_notes as string);
  expect(sheet).toMatchObject({ gender: 'female', ...BODY });
  // A save of the sheet writes the same document.
  expect(serializePersonalityEnvelope(sheet)).toBe(sent.personality_notes);
});

it('a hero without them is stored as before', () => {
  const stored = serializePersonalityEnvelope({ gender: 'male' } as Character);
  expect(Object.keys(JSON.parse(stored))).toEqual([
    'gender',
    'traits',
    'ideals',
    'bonds',
    'flaws',
    'inspiration',
    'lastInspiration',
    'inspirationHistory',
  ]);
  expect(load(stored)).not.toHaveProperty('age');
});

it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
  ['nothing', {}, {}],
  ['zero and less', { age: 0, height: -3 }, {}],
  ['text for a number', { age: '34', weight: Number.NaN }, {}],
  ['spaces', { eyes: '   ', hair: ' red ' }, { hair: 'red' }],
  ['another shape', { eyes: { a: 1 }, skin: ['x'] }, {}],
  ['a very long text', { eyes: 'x'.repeat(5000) }, { eyes: 'x'.repeat(5000) }],
])('%s', (_name, given, kept) => {
  expect(physicalTraits(given)).toEqual(kept);
});
