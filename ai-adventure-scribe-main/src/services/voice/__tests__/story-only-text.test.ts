/**
 * #63: a voice says the story only. Each reply goes through the real steps between the DM and
 * the voice: the server's clean-up and segment split, then the client's VoiceDirector.
 */
import { describe, expect, it, vi } from 'vitest';

import { deriveNarrationSegments } from '../../../../server-bun/src/services/dm/narration-segment-derivation';
import { normalizeReplyNarration } from '../../../../server-bun/src/services/dm/narration-text';
import { DM_OPTIONS_RELOAD } from '../../../../shared/test-fixtures/dm-options-reload';
import { HANDOUT_JOURNAL_WIRE } from '../../../../shared/test-fixtures/handout-journal-entries';
import { ONESHOT_ENDING_ENVELOPE } from '../../../../shared/test-fixtures/oneshot-ending-reply';

import type { NarrationSegment } from '@/hooks/use-ai-response';

import { convertNarrationToAISegments } from '@/features/game-session/components/audio/voice-utils';
import { VoiceDirector } from '@/services/voice-director';
import { extractNarrativeContent } from '@/utils/parseMessageOptions';

vi.mock('@/lib/logger', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { default: logger, logger };
});

const spoken = (segments: NarrationSegment[]): string[] =>
  VoiceDirector.processAISegments(
    VoiceDirector.validateAISegments(convertNarrationToAISegments(segments)),
  ).map((segment) => segment.text);

/** A reply that has just arrived, with its segments. */
function live(raw: string): string {
  const envelope: Record<string, unknown> = { text: raw, options: [] };
  normalizeReplyNarration(envelope);
  return spoken(
    deriveNarrationSegments(envelope.text as string) as unknown as NarrationSegment[],
  ).join(' ');
}
/** A saved reply with no segments: Listen reads its text. */
const saved = (raw: string): string =>
  spoken([{ type: 'dm', text: extractNarrativeContent(raw) } as NarrationSegment]).join(' ');

const CHOICES = DM_OPTIONS_RELOAD.context.actionOptions.join('\n');
const HANDOUT = HANDOUT_JOURNAL_WIRE[1]!.body;

describe('a voice leaves the rules out', () => {
  it.each([
    [
      'engine line',
      '⚙️ Engine: The Apprentice rolled 7 + 1 = 8 vs AC 14 — MISS\n\nYour fist glances off brass.',
      'Your fist glances off brass.',
    ],
    ['choices', `${DM_OPTIONS_RELOAD.message}\n\n${CHOICES}`, DM_OPTIONS_RELOAD.message],
    [
      'choices with a bold letter',
      'The hall is still.\n\n**A.** **Search the hall**, slowly.\n**B.** **Go up**, now.',
      'The hall is still.',
    ],
    [
      'choices with a quote in them',
      'The guard bars the way.\n\nA. **Bluff**, and say "I am expected."\nB. **Draw your blade**. Rush him.',
      'The guard bars the way.',
    ],
    [
      'numbered choices',
      'The road forks.\n\n1. **Take the left path**, into the pines.\n2. **Take the right path**, along the river.',
      'The road forks.',
    ],
    [
      'choices inside a paragraph',
      'You weigh your options: A. Race for the hollow. B. Hide among the roots. Then you decide.',
      'You weigh your options. Then you decide.',
    ],
    [
      'a bare options label',
      'The prince studies you. options: A. Give the password. B. Refuse and run.',
      'The prince studies you.',
    ],
    [
      'roll request block',
      'The lock clicks.\n```ROLL_REQUESTS_V1\n{"rolls":[{"type":"check","formula":"1d20+4","dc":14}]}\n```',
      'The lock clicks.',
    ],
    [
      'check with a DC',
      'Dust lies thick on the desk. Make an Investigation check (1d20+4, DC 14).',
      'Dust lies thick on the desk.',
    ],
    [
      'ability roll',
      'The contender rushes you across the sawdust floor. Roll Strength to hold your ground.',
      'The contender rushes you across the sawdust floor.',
    ],
    ['initiative', 'The goblins fan out. Roll for initiative.', 'The goblins fan out.'],
    [
      'verdict that the server wrote',
      'The Stealth check to climb the shaft unheard failed (7 vs DC 14). The guards look up.',
      'The guards look up.',
    ],
    [
      'check result',
      'Persuasion: 21 (nat 20+1) vs. DC 15 — success. The goblin lowers its spear.',
      'The goblin lowers its spear.',
    ],
    [
      'dice result with story after it',
      'You rolled a 17 on the d20 and your blade bites deep.',
      'Your blade bites deep.',
    ],
    [
      'HP and AC in brackets',
      'The guard squares up (AC 16, HP 11). His spear dips.',
      'The guard squares up. His spear dips.',
    ],
    ['hit points', 'The goblin is at 3 hit points. It snarls.', 'It snarls.'],
    ['HP after story', 'The brute grins, and he is at 3 HP.', 'The brute grins.'],
    [
      'damage amount',
      'Loose stones clatter down the shaft, and you take 2 damage from the fall.',
      'Loose stones clatter down the shaft, and you take damage from the fall.',
    ],
    ['image prompt', 'The gate opens.\nVISUAL PROMPT: a gate, oil painting', 'The gate opens.'],
    [
      'rule text',
      'You steady your breath. You can use a bonus action to regain hit points equal to 1d10 + your fighter level.',
      'You steady your breath.',
    ],
    ['condition', 'The ledge is wet. If you fail the DC 15 save, you fall.', 'The ledge is wet.'],
  ])('%s', (_name, raw, story) => {
    expect(live(raw)).toBe(story);
    expect(saved(raw)).toBe(story);
  });

  it('drops the tracker line of an old saved reply', () => {
    expect(saved('The sun breaks over the wall. [HP 18/?] [Clock 0/6] [Scene: The Garden]')).toBe(
      'The sun breaks over the wall.',
    );
  });
});

describe('a voice keeps the story', () => {
  it.each([
    'Three goblins crouch ten feet down. The sign reads 6" tall. It is 7 leagues to Bree.',
    'You have 2 torches with 30 feet of rope. At 3 the bell rings. Water damage stains 3 walls.',
    'Make camp here. Roll the barrel aside. Give me an hour. Make a check of the stores.',
    'Give me strength! You roll history back. Roll with the blow! Cell D4 stands open.',
    'The page is signed A. Vane and B. Harrow. You settle on Plan A. Then you go.',
    'J. Harrow waits by the door (old, 7 feet tall).',
    '"I rolled a 17 on the d20," says the gambler. "Pay 12 gold."',
    `The Floor Steward hands you a slip: "${HANDOUT}"`,
    ONESHOT_ENDING_ENVELOPE.text,
  ])('%s', (text) => {
    expect(live(text)).toBe(text);
    expect(saved(text)).toBe(text);
  });

  it('a list that belongs to the story', () => {
    const rules =
      'The notice lists the rules of the house:\n1. No blades past the bar.\n2. Pay before you drink.';
    const ledger = 'The ledger holds two names:\n- Osric Vane\n- Mara Vell';
    expect(live(rules)).toBe(rules.replace(/\n/g, ' '));
    expect(live(ledger)).toBe(ledger.replace(/\n/g, ' '));
  });

  it("a character's own words, with the character's voice", () => {
    expect(
      spoken([
        { type: 'dm', text: 'The gambler grins. Roll for initiative. ' },
        { type: 'character', character: 'Remy', text: '"I rolled a 17 on the d20."' },
      ] as NarrationSegment[]),
    ).toEqual(['The gambler grins.', '"I rolled a 17 on the d20."']);
  });
});

describe('a reply with no story in it', () => {
  it.each([
    ['Roll 1d20 for Investigation.', 'Roll for Investigation.'],
    [
      'The Stealth check to climb the shaft unheard failed (7 vs DC 14).',
      'The Stealth check to climb the shaft unheard failed.',
    ],
  ])('is spoken without its numbers: %s', (raw, words) => {
    expect(live(raw)).toBe(words);
  });
});
