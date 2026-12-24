/**
 * #2100 (a), count only: which narrations name a listed place other than the hero's current one.
 * The `<story_map>` block comes from the real `storyMapPromptBlock`. Names and keys are the real
 * ones from Curse of the Jersey Devil (keys are generateAssetKey of the bible's place names),
 * plus a "Leeds Manor" whose name is the tail of "The Old Leeds Manor".
 */
import { describe, expect, it } from 'bun:test';

import { namesOtherListedPlace, namesUnlistedPlace } from '../story-map-missing-place.js';
import {
  storyMapPromptBlock,
  type MapEdge,
  type MapPlace,
  type MapProgress,
} from '../story-map-rules.js';

const place = (placeKey: string, name: string, zoneKey: string): MapPlace => ({
  placeKey,
  name,
  zoneKey,
  x: 0.5,
  y: 0.5,
});
const PLACES = [
  place('the-old-leeds-manor', 'The Old Leeds Manor', 'leeds-point'),
  place('leeds-manor', 'Leeds Manor', 'leeds-point'),
  place('the-sawyer-inn', "The Sawyer's Inn", 'leeds-point'),
  place('the-boundary-stones', 'The Boundary Stones', 'the-pine-barrens-wilderness'),
  place('the-furnace-ruins', 'The Furnace Ruins', 'the-ironworks'),
];
const EDGES: MapEdge[] = [
  { fromKey: 'the-old-leeds-manor', toKey: 'the-boundary-stones', hidden: false, label: 'lane' },
];
const at = (...visited: string[]): MapProgress => ({
  rows: visited.map((placeKey, minute) => ({
    placeKey,
    state: 'visited',
    visitedAt: new Date(Date.UTC(2026, 11, 20, 0, minute)),
  })),
  revealed: [],
});
const blockAt = (...visited: string[]): string =>
  storyMapPromptBlock(PLACES, EDGES, at(...visited));
const MANOR = blockAt('the-old-leeds-manor');

describe('#2100 namesOtherListedPlace', () => {
  it.each([
    ['a listed name, as whole words', 'You reach the Boundary Stones at dusk.', true],
    ['any letter case', 'THE BOUNDARY STONES loom.', true],
    ['a possessive name', "The lamps of the Sawyer's Inn glow ahead.", true],
    ['a possessive name with a curly quote', 'The lamps of the Sawyer’s Inn glow ahead.', true],
    ['a possessive after the name', "The Boundary Stones' shadow; the Sawyer's Inn's door.", true],
    ['a name beside a dash', 'You see the Boundary Stones—grey and cold.', true],
    ['a location tag for another place', '[ASSET:location:the-boundary-stones] They wait.', true],
    ['part of a word', 'The Boundary Stonesmith waves.', false],
    ['part of a name', 'You think of an inn, and of a sawyer.', false],
    ['a place that is not listed', 'You think of the Furnace Ruins.', false],
    ['no place at all', 'The rain falls.', false],
    ['an empty narration', '', false],
  ])('%s', (_case, narration, expected) => {
    expect(namesOtherListedPlace(MANOR, narration)).toBe(expected);
  });

  it.each([
    ['the current name alone', 'Remy sits in The Old Leeds Manor.', false],
    ['the current name twice', 'The Old Leeds Manor. The Old Leeds Manor!', false],
    ['the current place tag', '[ASSET:location:the-old-leeds-manor] The Old Leeds Manor.', false],
    ['the current tag alone', '[ASSET:location:the-old-leeds-manor] It is dark.', false],
    ['the current name after a dash', 'Home—the Old Leeds Manor—is dark.', false],
    ['the current name and another place', 'From The Old Leeds Manor to the Sawyer’s Inn.', true],
    ['the current name and the shorter name', 'The Old Leeds Manor is not Leeds Manor.', true],
    ['the shorter name alone', 'You arrive at Leeds Manor.', true],
  ])('hero at The Old Leeds Manor, "Leeds Manor" listed: %s', (_case, narration, expected) => {
    expect(namesOtherListedPlace(MANOR, narration)).toBe(expected);
  });

  it('a longer listed name that holds the current name is another place', () => {
    const block = blockAt('leeds-manor');
    expect(namesOtherListedPlace(block, 'You arrive at The Old Leeds Manor.')).toBe(true);
    expect(namesOtherListedPlace(block, 'You wait at Leeds Manor.')).toBe(false);
  });

  it('a hero with no place yet: every listed name counts', () => {
    expect(namesOtherListedPlace(blockAt(), 'You wake in The Old Leeds Manor.')).toBe(true);
    expect(namesOtherListedPlace(blockAt(), 'You wake in the dark.')).toBe(false);
  });

  it('an empty map names nothing', () => {
    const block = storyMapPromptBlock([], [], at());
    expect(namesOtherListedPlace(block, 'You reach the Boundary Stones.')).toBe(false);
    expect(namesOtherListedPlace('', 'You reach the Boundary Stones.')).toBe(false);
  });
});

describe('#2100 namesUnlistedPlace', () => {
  const ALL = [...PLACES.map((p) => p.name), 'The Forge', 'Batsto Village'];
  const unlisted = (narration: string): boolean => namesUnlistedPlace(MANOR, narration, ALL);

  it.each([
    ['a map place the block does not list', 'Smoke rises over Batsto Village.', true],
    ['only listed places', 'You walk from the Old Leeds Manor to the Boundary Stones.', false],
    ['one listed and one not', "The Sawyer's Inn and the Forge glow.", true],
    ['part of a name', 'A village of batsmen.', false],
    ['an empty narration', '', false],
    ['a very long narration', `${'You walk. '.repeat(5000)}Batsto Village.`, true],
  ])('%s', (_label, narration, expected) => {
    expect(unlisted(narration)).toBe(expected);
  });

  it('a listed longer name is not also an unlisted shorter one', () => {
    expect(namesUnlistedPlace(MANOR, 'The Old Leeds Manor is dark.', ['Old Leeds'])).toBe(false);
  });
});
