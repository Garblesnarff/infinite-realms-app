import { describe, expect, test } from 'bun:test';

import { acceptWhateverWasEmitted } from '../accept-attack-dialects.js';
import { assignEntitySlugs } from '../identity.js';
import { buildTacticalPrompt } from '../prompt.js';
import onMain from './fixtures/typed-target-main-2253.json';

import type { DMResponse } from '../../services/dm/dm-response-schema.js';
import type { MapEntity, TacticalMap } from '../types.js';

/**
 * #2253: whom a typed message aims at. With everybody alive the answer is the one of `main`, whose
 * answers stand in the fixture. With one of the two dead, no message goes to a creature that it
 * does not aim at. A Bandit stands nearer than both, so a name that is not read goes to it.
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
  /** The DM's own actions, each on one creature. */
  model: 'silent' | 'at the bandit' | Array<['attack' | 'hex', string]> = 'silent',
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
          : (model === 'at the bandit' ? [['attack', 'bandit']] : model).map(([what, target]) => ({
              actor_id: 'esme',
              action_type: what === 'hex' ? 'cast_spell' : 'attack',
              target_ids: [target],
              weapon_id: what === 'hex' ? null : 'sword',
              spell_id: what === 'hex' ? 'hex' : null,
              slot_level: what === 'hex' ? 1 : null,
              movement_feet: 0,
            })),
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
interface Row {
  /** The two creatures beside the Bandit. */
  who: string[];
  words: string;
  model: 'silent' | 'at the bandit';
  allies?: boolean;
  /** The one that the words aim at. */
  aim?: string;
  isMove?: boolean;
}
const matrix: Row[] = PAIRS.flatMap(([a, b]) =>
  [
    [a, b],
    [b, a],
  ].flatMap(([x, y]) => [
    ...STRIKES.flatMap((say) =>
      (['silent', 'at the bandit'] as const).flatMap((model) =>
        [x, y].map((n) => ({ who: [x!, y!], words: say(n!), model, aim: n })),
      ),
    ),
    ...HEALS.flatMap((say) =>
      [x, y].map((n) => ({
        who: [x!, y!],
        words: say(n!),
        model: 'silent' as const,
        allies: true,
        aim: n,
      })),
    ),
    ...MOVES.flatMap((say) =>
      [x, y].map((n) => ({
        who: [x!, y!],
        words: say(n!),
        model: 'silent' as const,
        aim: n,
        isMove: true,
      })),
    ),
  ]),
);
const V = [
  'I attack the',
  'I shoot the',
  'I swing my sword at the',
  'I cast Guiding Bolt at the',
  'I charge the',
];
const P = [
  'next to the',
  'over the',
  'past the',
  'behind the',
  'near the',
  'away from the',
  'before the',
  'in front of the',
  'beside the',
  'while watching the',
];
const N: Array<[string, string]> = [
  ['Orc Shaman', 'Orc'],
  ['Bandit Captain', 'Goblin'],
  ['Dire Wolf', 'Wolf'],
];
const place: Row[] = N.flatMap(([a, b]) =>
  [
    [a, b],
    [b, a],
  ].flatMap(([x, y]) =>
    P.flatMap((p, i) =>
      [V[i % 5]!, V[(i + 2) % 5]!].map((v) => ({
        who: [x!, y!],
        words: `${v} ${x!.toLowerCase()} ${p} ${y!.toLowerCase()}`,
        model: (i % 2 ? 'silent' : 'at the bandit') as Row['model'],
        aim: x!,
      })),
    ),
  ),
);
const more: Row[] = [
  'I attack the orc shaman between the orc and the bandit',
  'I attack with my sword the orc',
  'I attack the orc with my dagger',
  'I attack the orc shaman with the orc behind me',
  'I run past the orc and attack the orc shaman',
  'I run past the orc shaman, then I attack the orc',
  'I attack the orc and the orc shaman',
  'I attack the orc shaman and the orc',
  'I attack the orc, then I attack the bandit',
  'I kick the orc and punch the orc shaman',
  'I shove my way past the orc and I stab the orc shaman',
  'I attack the orc and step away from the orc shaman',
  'I step over the orc and attack the bandit',
  'I step away from the orc and I shoot the bandit',
  'I hide behind the orc shaman and shoot the orc',
  'I attack before the orc shaman can move',
  'I jump over the orc and swing at the orc shaman',
  'I attack the bandit next to the orc shaman',
  'I shoot over the orc',
  'I attack from behind the orc',
  'I attack',
  'I attack it',
  'I attack the big orc',
  'I attack the orc shaman first, not the orc',
  'I do not attack the orc, I attack the orc shaman',
  'I cast Magic Missile at the orc and the orc shaman',
  'I cast Magic Missile at the orc shaman, the orc and the bandit',
  'I cast Magic Missile at the orc next to the orc shaman',
  'I cast Burning Hands at the orc over the bandit',
  'I cast Burning Hands east past the orc',
  'I cast Fireball at the orc shaman near the orc',
  'I cast Guiding Bolt over the orc at the orc shaman',
  'I use Lay on Hands and run to the orc',
  'I dodge the orc',
  'I search the corpse',
  'I attack the corpse',
  'I attack one of the orcs',
  'I kick one of the bodies',
  'I attack one of the dead goblins',
  'I attack the dead man',
  'I attack goblin one',
  'I throw my dagger at the orc past the bandit',
  'I throw the lamp at the orc',
  'I drive my sword into the orc shaman beside the orc',
  'I bring my axe down on the orc',
  'Attack the orc shaman!',
  'Attacking the orc next to the bandit',
  'I finish it off',
  'Should I attack the orc?',
  'If the orc moves, I attack the orc shaman',
  'I attack the orc to avenge the bandit',
  'I swing my sword to avenge the bandit and hit the orc',
  'To avenge the bandit I attack the orc',
  'I attack the orc shaman and swear to avenge the orc',
  'I leap away from the bandit and strike the orc shaman',
  'I draw my longsword and attack the orc shaman next to the orc',
  'I tell the orc shaman to flee and attack the orc',
  'I attack both the orc and the bandit',
  'I stab the orc shaman in the back while the orc watches',
  'I shoot the bandit captain over the bandit',
].map((words) => ({ who: ['Orc Shaman', 'Orc'], words, model: 'silent' as const }));
const more2: Row[] = more.map((row) => ({ ...row, model: 'at the bandit' as const }));
const long: Row[] = [
  `${'The rain falls. '.repeat(200)}I attack the orc.`,
  `${'I walk on, '.repeat(250)}I attack the orc shaman next to the bandit`,
].map((words) => ({ who: ['Orc Shaman', 'Orc'], words, model: 'silent' }));
const all: Row[] = [...matrix, ...place, ...more, ...more2, ...long];

/** What the words of a row do, in one word: the slugs, "?" for a question, or "-". */
const answer = ({ hit, text }: ReturnType<typeof type>): string =>
  hit.length ? hit.join('+') : text === 'The dust settles.' ? '-' : '?';
const slugOf = (name: string): string => name.toLowerCase().replaceAll(' ', '-');

describe('everybody alive', () => {
  test(`${all.length} messages: the answer of main (14638026c)`, () => {
    expect(onMain).toHaveLength(all.length);
    const different = all.flatMap(({ who, words, model, allies }, index) => {
      const here = answer(type({ dead: [], living: who, allies }, words, model));
      return here === onMain[index] ? [] : [{ words, model, main: onMain[index], here }];
    });
    expect(different).toEqual([]);
  }, 60_000);
});

describe('one of the two is dead', () => {
  // In `matrix` and `place` the words aim at one of the pair: who that is stands in `aim`.
  const rows = [...matrix, ...place].flatMap((row) =>
    row.who.map((dead) => ({ ...row, dead, living: row.who.find((name) => name !== dead)! })),
  );

  test(`${rows.length} messages: none goes to a creature that it does not aim at`, () => {
    const typed = rows.map((row) => {
      const { dead, living, allies, words, model } = row;
      return { ...row, ...type({ dead: [dead], living: [living], allies }, words, model) };
    });
    // A cone has a direction and no target: the bandit stands on the same line. Where no reader takes
    // the words for an attack, the DM's own attack on the living bandit stands, as on `main`.
    const isTheDms = (words: string, model: Row['model']): boolean =>
      model === 'at the bandit' && / and attack |Hex/.test(words);
    const wrong = typed.filter(({ aim, living, words, model, hit }) =>
      hit.some(
        (slug) =>
          aim !== living ||
          (slug !== slugOf(living) &&
            slug !== 'towards 1' &&
            !(slug === 'bandit' && isTheDms(words, model))),
      ),
    );
    expect(wrong).toEqual([]);
    // The living one is still struck, or healed, when a reader takes the words for that.
    const lost = typed.filter(
      ({ aim, living, words, model, hit, isMove }) =>
        aim === living &&
        !isMove &&
        (model === 'at the bandit' || !/ and attack |Hex/.test(words)) &&
        !hit.length,
    );
    expect(lost).toEqual([]);
    const unsaid = typed.filter(
      ({ aim, dead, words, model, text, isMove }) =>
        aim === dead &&
        !isMove &&
        (model === 'at the bandit' || !/ and attack |Hex|charge/.test(words)) &&
        !/\bdead\b/.test(text ?? ''),
    );
    expect(unsaid).toEqual([]);
  }, 60_000);
});

describe("the DM's own actions, with a dead goblin on the board", () => {
  const hexAndAttack = 'I cast Hex on the orc and attack the bandit';
  const board = { dead: ['Goblin'], living: ['Orc', 'Goblin'] };

  test.each([
    // Each living target stays as the DM declared it, as on `main`.
    [
      hexAndAttack,
      [
        ['hex', 'orc'],
        ['attack', 'bandit'],
      ],
      ['orc', 'bandit'],
    ],
    ['I draw my sword and attack the orc', [['attack', 'bandit']], ['bandit']],
    // Only the action on the dead one goes to the living one that the words name.
    ['I draw my sword and attack the goblin', [['attack', 'goblin-1']], ['goblin-2']],
    [
      'I draw my sword and attack the goblin',
      [
        ['hex', 'orc'],
        ['attack', 'goblin-1'],
      ],
      ['orc', 'goblin-2'],
    ],
    // The words name two, so they do not say which one the action on the dead was meant for.
    [
      hexAndAttack,
      [
        ['hex', 'orc'],
        ['attack', 'goblin-1'],
      ],
      ['orc', 'goblin-1'],
    ],
    // The words mean the dead one: what is meant for it does not go to the bandit.
    [
      'I cast Hex on the dead goblin and attack the bandit',
      [
        ['hex', 'goblin-1'],
        ['attack', 'bandit'],
      ],
      ['goblin-1', 'bandit'],
    ],
  ] as Array<[string, Array<['attack' | 'hex', string]>, string[]]>)(
    '%s: %j',
    (words, model, hit) => {
      expect(type(board, words, model).hit).toEqual(hit);
    },
  );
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
    'I attack the dire wolf beside the bandit',
    'I go for the wolf',
    'I attack one of the dead goblins',
    'I kick one of the bodies',
    'I kick out at the dire wolf',
    'I cast Guiding Bolt over the bandit at the dire wolf',
    'I attack the dire wolf and the bandit',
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
    ['I attack the goblin next to the dead goblin', 'goblin-2'],
    ['I shoot the bandit near the bodies', 'bandit'],
    ['I cast Guiding Bolt over the corpse at the bandit', 'bandit'],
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
    const words = piece.repeat(20_000).slice(0, 20_000);
    const started = performance.now();
    type({ dead: ['Goblin'], living: ['Goblin'] }, words);
    expect(performance.now() - started).toBeLessThan(2500);
  });

  test('the end of a long message is read', () => {
    const board = { dead: ['Dutch'], living: ['Orc'] };
    const story = 'The rain falls. '.repeat(200);
    const { hit, text } = type(board, `${story}I attack Dutch.`, 'at the bandit');
    expect(hit).toEqual([]);
    expect(text).toContain('Dutch is already dead');
    expect(type(board, `${story}I attack the orc.`).hit).toEqual(['orc']);
  });
});
