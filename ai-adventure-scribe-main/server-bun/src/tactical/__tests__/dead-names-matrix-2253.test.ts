import { describe, expect, test } from 'bun:test';

import { acceptWhateverWasEmitted } from '../accept-attack-dialects.js';
import { assignEntitySlugs } from '../identity.js';
import { MAX_TYPED_ACTION_LENGTH } from '../player-attack-input.js';
import { buildTacticalPrompt } from '../prompt.js';

import type { DMResponse } from '../../services/dm/dm-response-schema.js';
import type { MapEntity, TacticalMap } from '../types.js';

/**
 * #2253: typed messages on a board with a dead and a living creature where one name is a part of the
 * other, and a Bandit nearer than both. No message may go to a creature that it does not name.
 */
const SPELLS = [
  'guiding-bolt',
  'magic-missile',
  'burning-hands',
  'fireball',
  'cure-wounds',
  'healing-word',
];

interface Board {
  dead: string[];
  living: string[];
  /** The creatures are the hero's companions. */
  allies?: boolean;
}

/** The slugs that the hero's actions go to, and the DM's text. */
function type(
  { dead, living, allies }: Board,
  words: string,
  model: 'silent' | 'at the bandit' = 'silent',
) {
  const make = (id: string, name: string, x: number, type: MapEntity['type']): MapEntity => ({
    id,
    name,
    x,
    y: 4,
    size: 'medium',
    type,
    speedFeet: 30,
    movementRemaining: 30,
  });
  const kind = allies ? 'pc' : 'monster';
  const entities = assignEntitySlugs([
    make('hero', 'Esme', 1, 'pc'),
    ...dead.map((name, i) => ({ ...make(`d${i}`, name, 3 + i, kind), isLiving: false })),
    make('decoy', 'Bandit', 2, 'monster'),
    ...living.map((name, i) => make(`l${i}`, name, 6 + i, kind)),
  ]);
  const map: TacticalMap = {
    id: 'map',
    sessionId: 'session',
    width: 12,
    height: 10,
    round: 1,
    sceneDescription: 'test',
    cells: Array.from({ length: 10 }, () =>
      Array.from({ length: 12 }, () => ({
        terrain: 'floor' as const,
        blocksMovement: false,
        blocksSight: false,
        cover: 0 as const,
        elevation: 0,
      })),
    ),
    entities,
  };
  const order = entities
    .map(
      (entity, i) =>
        `${i ? '  ' : '→ '}${i + 1}. ${entity.slug} | ${entity.name} | ${entity.isLiving === false ? 0 : 20}/20 HP | action:available${entity.isLiving === false ? ' DEAD' : ''} | role:${entity.type === 'pc' ? 'player' : 'hostile'}`,
    )
    .join('\n');
  const prompt = `<tactical_context>\n${buildTacticalPrompt(map, 'esme')}\n\n<turn_order round="1">\n${order}\n</turn_order>\n</tactical_context>`;
  const { response } = acceptWhateverWasEmitted(
    {
      text: 'The dust settles.',
      narration_segments: [],
      roll_requests: [],
      combat_transition: 'none',
      scene_spec: null,
      map_actions: [],
      handout_actions: [],
      combatants: [],
      combat_actions:
        model === 'silent'
          ? []
          : [
              {
                actor_id: 'esme',
                action_type: 'attack',
                target_ids: ['bandit'],
                weapon_id: 'sword',
                spell_id: null,
                slot_level: null,
                movement_feet: 0,
              },
            ],
    } as unknown as DMResponse,
    prompt,
    true,
    words,
    SPELLS,
  );
  return {
    text: response.text,
    hit: response.combat_actions.flatMap((action) =>
      'target_ids' in action
        ? action.target_ids
        : 'direction' in action && action.direction
          ? [`towards ${Math.sign(action.direction.x)}`]
          : ['a point'],
    ),
  };
}

const PAIRS: Array<[string, string]> = [
  ['Dire Wolf', 'Wolf'],
  ['Half-Orc', 'Orc'],
  ['Goblin Boss', 'Goblin'],
  ['Goblin 1', 'Goblin 10'],
  ['Captain Dutch', 'Dutch'],
  ['The Pale Shape', 'Shape'],
];
const slugOf = (name: string): string => name.toLowerCase().replaceAll(' ', '-');

const STRIKES = [
  (name: string) => `I attack the ${name}`,
  (name: string) => `I draw my sword and attack ${name}`,
  (name: string) => `I swing at ${name.toLowerCase()} with my sword!`,
  (name: string) => `I step back, then I stab the ${name.toUpperCase()}'s chest`,
  (name: string) => `I cast Guiding Bolt at the ${name}`,
  (name: string) => `I cast Magic Missile on ${name}`,
  (name: string) => `I cast Burning Hands at ${name}`,
  (name: string) => `I move to the ${name} and attack ${name}`,
  (name: string) => `I cast Hex on ${name}`,
];
const HEALS = [
  (name: string) => `I cast Cure Wounds on ${name}`,
  (name: string) => `I heal ${name}`,
  (name: string) => `I move to ${name} and cast Healing Word on ${name}`,
];
const MOVES = [
  (name: string) => `I move to the ${name}`,
  (name: string) => `I walk around ${name} and look at the door`,
];

describe('names inside names', () => {
  const boards = PAIRS.flatMap(([long, short]) => [
    { dead: long, living: short },
    { dead: short, living: long },
  ]);
  const cases = boards.flatMap(({ dead, living }) => [
    ...STRIKES.flatMap((say) =>
      (['silent', 'at the bandit'] as const).flatMap((model) => [
        { dead, living, model, words: say(dead), goesTo: null, allies: false },
        { dead, living, model, words: say(living), goesTo: slugOf(living), allies: false },
      ]),
    ),
    ...HEALS.flatMap((say) => [
      { dead, living, model: 'silent' as const, words: say(dead), goesTo: null, allies: true },
      {
        dead,
        living,
        model: 'silent' as const,
        words: say(living),
        goesTo: slugOf(living),
        allies: true,
      },
    ]),
    ...MOVES.flatMap((say) =>
      [dead, living].map((name) => ({
        dead,
        living,
        model: 'silent' as const,
        words: say(name),
        goesTo: null,
        allies: false,
      })),
    ),
  ]);

  test(`${cases.length} messages: none goes to a creature that it does not name`, () => {
    const typed = cases.map((message) => {
      const { dead, living, allies, words, model } = message;
      return {
        ...message,
        hit: type({ dead: [dead], living: [living], allies }, words, model).hit,
      };
    });
    // A cone has a direction and no target: the bandit stands on the same line.
    const wrong = typed.filter(({ hit, goesTo }) =>
      hit.some((slug) => slug !== goesTo && !(goesTo && slug === 'towards 1')),
    );
    expect(wrong).toEqual([]);
    // And the living one is still struck, or healed, when the words declare it.
    const lost = typed.filter(
      ({ words, model, hit, goesTo }) =>
        goesTo && (model === 'at the bandit' || !/ and attack |Hex/.test(words)) && !hit.length,
    );
    expect(lost).toEqual([]);
  }, 30_000);

  test('a strike or a healing spell at the dead one says that he is dead', () => {
    const silent = boards.flatMap(({ dead, living }) => [
      ...STRIKES.map((say) => ({ words: say(dead), dead, living, allies: false })),
      ...HEALS.map((say) => ({ words: say(dead), dead, living, allies: true })),
    ]);
    const unsaid = silent.filter(
      ({ words, dead, living, allies }) =>
        !/\bdead\b/.test(
          type({ dead: [dead], living: [living], allies }, words, 'at the bandit').text ?? '',
        ),
    );
    expect(unsaid).toEqual([]);
  }, 30_000);
});

describe('words for a dead creature with no name', () => {
  const ASKS = [
    'I attack the corpse',
    'I attack the body',
    'I stab the lifeless body',
    'I attack the dead man',
    'I attack the dead',
    'I attack the dead goblins',
    'I attack dead goblins',
    'I attack the goblins corpse',
    'I kick the bodies',
    'I attack the dead bandit',
    'I shoot an arrow into the corpse beside the bandit',
    'I cast Guiding Bolt at the corpse',
    'I draw my sword and attack the corpse',
    'I attack goblin one',
    'I attack goblin number one',
    'I attack goblin #1',
    'I attack the first goblin',
    'I attack the dire wolf beside the bandit',
    'I go for the wolf',
  ];
  test.each(ASKS)('%s', (words) => {
    const board = { dead: ['Goblin', 'Dire Wolf'], living: ['Goblin'] };
    for (const model of ['silent', 'at the bandit'] as const) {
      const { hit, text } = type(board, words, model);
      expect(hit).toEqual([]);
      if (model !== 'silent' || !words.includes('draw')) expect(text).toContain('is already dead');
    }
  });

  test('with several dead ones the answer does not guess a name', () => {
    const { text } = type(
      { dead: ['Goblin', 'Dire Wolf'], living: ['Orc'] },
      'I attack the corpse',
    );
    expect(text).toBe('That creature is already dead. Who do you aim at?');
    expect(type({ dead: ['Dire Wolf'], living: ['Orc'] }, 'I attack the corpse').text).toBe(
      'Dire Wolf is already dead. Who do you aim at?',
    );
  });

  test.each([
    ['I attack the bandit beside the corpse', 'bandit'],
    ['I step over the dead goblin and attack the bandit', 'bandit'],
    ['I step over the corpse. I attack!', 'bandit'],
    ['I loot the body, then I attack the bandit', 'bandit'],
    ['I throw my body at the bandit', 'bandit'],
    ['I attack the bandit until it is dead', 'bandit'],
    ['I attack the goblin one last time', 'goblin-2'],
    ['I attack goblin two', 'goblin-2'],
    ['I attack the second goblin', 'goblin-2'],
    ['I attack from behind the corpse', 'bandit'],
    ['I stab its body', 'bandit'],
  ])('%s', (words, slug) => {
    // "And attack" is no declaration to any reader: there the DM's attack stands.
    const model = words.includes('and attack') ? 'at the bandit' : 'silent';
    expect(type({ dead: ['Goblin'], living: ['Goblin'] }, words, model).hit).toEqual([slug]);
  });

  test('a split spell and a heal by a part of the name say who is dead', () => {
    const board = { dead: ['Dutch Pellam'], living: ['Orc'] };
    expect(type(board, 'I cast Magic Missile at Dutch and the bandit')).toEqual({
      text: 'Dutch Pellam is already dead. Who do you aim at?',
      hit: [],
    });
    expect(type({ ...board, allies: true }, 'I cast Cure Wounds on Dutch')).toEqual({
      text: 'Dutch Pellam is dead, and a healing spell does not bring back the dead. Who do you heal?',
      hit: [],
    });
  });
});

describe('very long messages', () => {
  test.each([
    'I attack, ',
    'the dead goblin ',
    'I attack the dead old ',
    'goblin one ',
    'heal me, I ',
  ])('the route cap of 20,000 characters is read at once: "%s"', (piece) => {
    for (const size of [MAX_TYPED_ACTION_LENGTH, 20_000]) {
      const words = piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
      const started = performance.now();
      const { hit } = type({ dead: ['Goblin'], living: ['Goblin'] }, words);
      expect(performance.now() - started).toBeLessThan(1500);
      if (size > MAX_TYPED_ACTION_LENGTH) expect(hit).toEqual([]);
    }
  });

  test('a story message keeps what the DM wrote, as when no target is found', () => {
    const story = `${'The rain falls. '.repeat(200)}I attack Dutch.`;
    expect(type({ dead: ['Dutch'], living: ['Orc'] }, story, 'at the bandit').hit).toEqual([
      'bandit',
    ]);
  });
});
