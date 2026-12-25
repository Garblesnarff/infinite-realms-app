/** #2236: the rules engine goes out of a fight reply; a real engine stays. */
import { describe, expect, test } from 'bun:test';

import { REAL_ENGINES, RULES_SENTENCES } from './engine-word-corpus.js';
import { removeRulesEngine, withoutRulesEngine } from '../engine-word-filter.js';

const AFTER = ' The goblin reels back.';

describe('the rules engine in the story (#2236)', () => {
  test.each(RULES_SENTENCES.map(([written, read]) => [written, read] as const))(
    '%s',
    (written, read) => {
      const told = (text: string): string => withoutRulesEngine(text)?.text ?? text;
      expect(told(written + AFTER)).toBe(((read ?? '') + AFTER).trim());
      expect(told(`Rain falls. ${written}`)).toBe(`Rain falls. ${read ?? ''}`.trim());
      expect(withoutRulesEngine(written + AFTER)?.dropped ?? 0).toBe(read === null ? 1 : 0);
    },
  );

  test.each(REAL_ENGINES.map((text) => [text]))('a real engine: %s', (text) => {
    for (const story of [text, text + AFTER, `Rain falls. ${text}`]) {
      expect(withoutRulesEngine(story)).toBeNull();
    }
  });

  test('the corpus is as large as the review asks', () => {
    expect(RULES_SENTENCES.length).toBeGreaterThanOrEqual(60);
    expect(REAL_ENGINES.length).toBeGreaterThanOrEqual(30);
  });

  test('the other sentences keep their bytes, their speech and their lines', () => {
    const text =
      '⚙️ Engine: Marta rolled 15 — HIT.\n\nRain  falls. The engine decides you hit. "The engine says no!" he yells.\n\nMarta, what do you do?';
    expect(withoutRulesEngine(text)?.text).toBe(
      '⚙️ Engine: Marta rolled 15 — HIT.\n\nRain  falls. You hit. "The engine says no!" he yells.\n\nMarta, what do you do?',
    );
  });

  test.each([
    'The siege engine creaks and rolls forward.',
    'The siege engine confirms your fear: it is loaded.',
    "The ship's engine reports a fault with a long whine.",
    'The great brass engine of the mill rules this hall.',
    'The engine roars to life.',
    'You crouch by the engine as the ogre hits the wall.',
    'The siege engine turns. The engine decides nothing by itself; its crew does.',
    'You bow, and the Engine says that you may pass.',
    'The gnomish engineer says that you hit.',
    'The engine-room reports a leak.',
    '"The engine says that you hit," Marta jokes.',
    'Two engines of war stand on the hill. The engine says that you lose.',
    '⚙️ Engine: Marta rolled 15 — HIT.',
    'The engine decides',
    '',
    `The engine says that you hit. ${'x '.repeat(6_100)}`,
  ])('is not touched: %s', (text) => {
    if (text === 'The engine decides') expect(withoutRulesEngine(text)).toBeNull();
    expect(withoutRulesEngine(text)).toBeNull();
  });

  test('a story of one sentence about the engine stays', () => {
    expect(withoutRulesEngine('The engine has resolved your attack.')).toBeNull();
  });

  const prompt = (state: object, extra = ''): string =>
    `<immutable_game_state>${JSON.stringify(state)}</immutable_game_state>\n${extra}`;
  const reply = (): Record<string, unknown> => ({
    text: `The engine decides you hit.${AFTER}`,
    narration_segments: [
      { type: 'dm', text: 'The engine decides you hit.' },
      { type: 'dm', text: 'The engine has resolved your attack.' },
      { type: 'dm', text: 'The engine wants a roll.' },
      { type: 'dm', text: AFTER.trim() },
    ],
  });

  test('a fight reply and its voice segments change, in the declaration and in the telling', () => {
    for (const state of [{ isInCombat: true }, { isInCombat: false, resolutionOnly: true }]) {
      const envelope = reply();
      const notes = '<player_input>{"note":"what the engine resolved"}</player_input>';
      expect(
        removeRulesEngine(envelope, prompt(state, 'resolutionOnly' in state ? notes : ''), 's'),
      ).toBe(true);
      expect(envelope.text).toBe('You hit. The goblin reels back.');
      expect(envelope.narration_segments).toEqual([
        { type: 'dm', text: 'You hit.' },
        { type: 'dm', text: 'The engine wants a roll.' },
        { type: 'dm', text: 'The goblin reels back.' },
      ]);
    }
  });

  test.each([
    ['outside a fight', prompt({ isInCombat: false })],
    ['no game state', 'The fight goes on.'],
    [
      'the player speaks of an engine',
      prompt({ isInCombat: true }, '<player_input>I climb the siege engine</player_input>'),
    ],
    [
      'a creature with that name',
      prompt({ isInCombat: true }, '  2. the-engine | The Engine | 30/30 HP | action:available'),
    ],
    [
      'an engine in the scene',
      prompt({ isInCombat: true }, '<current_scene>A steam engine fills the hall.</current_scene>'),
    ],
    [
      'a ship in the scene',
      prompt({ isInCombat: true }, '<current_scene>The deck of a ship at night.</current_scene>'),
    ],
    [
      'a car in the story so far',
      prompt(
        { isInCombat: true },
        '<conversation_history>\nDM: The car skids to a stop.\n</conversation_history>',
      ),
    ],
    [
      "the player's words in the telling's history",
      prompt(
        { resolutionOnly: true },
        '<conversation_history>\nPlayer: I climb on the siege engine.\n</conversation_history>',
      ),
    ],
  ])('nothing changes: %s', (_name, request) => {
    const envelope = reply();
    expect(removeRulesEngine(envelope, request, 's')).toBe(false);
    expect(envelope).toEqual(reply());
  });

  test('nothing changes when the campaign has machines', () => {
    const envelope = reply();
    const system =
      'Rules: the engine resolves it.\n<campaign_details>\nCAMPAIGN: "Rail"\nDESCRIPTION: A train heist.\n</campaign_details>';
    expect(removeRulesEngine(envelope, prompt({ isInCombat: true }), 's', system)).toBe(false);
    expect(envelope).toEqual(reply());
  });

  test('the engine lines of the history do not stop it', () => {
    const history =
      '<conversation_history>\nSystem: ⚙️ Engine: Marta rolled 15 — HIT.\n</conversation_history>';
    expect(removeRulesEngine(reply(), prompt({ isInCombat: true }, history), 's')).toBe(true);
  });

  test('hostile texts are quick', () => {
    for (const text of [
      'the engine says '.repeat(700),
      `The engine confirms ${'your very '.repeat(1_000)}`,
      `${' '.repeat(11_900)}the engine says no`,
      'by the engine, '.repeat(700),
      `The engine confirms your ${'a '.repeat(5_000)}.`,
      'The engine decides you hit. '.repeat(420),
      `The engine says ${'the big '.repeat(120)}no.`,
      `${'You run, '.repeat(100)}and the engine rules it`,
      `The engine confirms Goblin ${"x' ".repeat(320)}`,
      `The engine rules the ${'a hit '.repeat(150)}`,
    ]) {
      const start = performance.now();
      withoutRulesEngine(text);
      expect(performance.now() - start).toBeLessThan(100);
    }
  });
});
