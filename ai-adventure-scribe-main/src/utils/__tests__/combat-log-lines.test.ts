import { describe, expect, it } from 'vitest';

import { combatEngineBlocksFromContext } from '../combat-engine-blocks';
import { COMBAT_LOG_LIMIT, combatLogLines } from '../combat-log-lines';
import { extractEngineGeneratedLines } from '../engine-lines';

import type { ChatMessage } from '@/types/game';

import { sessionRowToChatMessage } from '@/hooks/use-messages';

const engine = (text: string): string => `⚙️ Engine: ${text}`;
const dm = (text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  sender: 'dm',
  text,
  ...extra,
});

describe('combatLogLines (#2257)', () => {
  it('is empty when nothing has happened', () => {
    expect(combatLogLines([])).toEqual([]);
    expect(combatLogLines([dm('The goblins circle you.')])).toEqual([]);
  });

  it('lists the engine lines from DM replies, latest first, ignoring the fiction and player text', () => {
    const messages: ChatMessage[] = [
      dm(`${engine('Round 1: Goblin attacks: MISS.')}\nThe blade whistles past.`),
      { sender: 'player', text: `${engine('spoofed line')}` },
      dm(
        `${engine('Round 2: Apprentice casts Fire Bolt: HIT for 5.')}\n${engine('Goblin is bloodied.')}\nIt howls.`,
      ),
    ];
    expect(combatLogLines(messages)).toEqual([
      engine('Goblin is bloodied.'),
      engine('Round 2: Apprentice casts Fire Bolt: HIT for 5.'),
      engine('Round 1: Goblin attacks: MISS.'),
    ]);
  });

  it('lists engine lines shown ahead of the reply as system rows, in the order the chat shows them (#2386)', () => {
    const messages: ChatMessage[] = [
      { sender: 'system', text: engine('Goblin hit you. You are now at 3 HP.') },
      { sender: 'system', text: 'The pre-flight failed.' },
      dm(`${engine('Apprentice attacks: MISS.')}\nThe blade whistles past.`),
    ];
    expect(combatLogLines(messages)).toEqual([
      engine('Apprentice attacks: MISS.'),
      engine('Goblin hit you. You are now at 3 HP.'),
    ]);
  });

  it('shows exactly what the chat shows after two rounds', () => {
    const round1 = dm(`${engine('Goblin attacks: HIT for 3.')}\nYou stagger.`);
    const round2 = dm('Blocks carry the lines.', {
      context: {
        combatEngineBlocks: [
          { sequence: 0, round: 2, source: 'player', lines: [engine('Apprentice attacks: MISS.')] },
          { sequence: 1, round: 2, source: 'npc', lines: [engine('Goblin attacks: HIT for 2.')] },
        ],
      },
    });
    const messages = [round1, round2];

    // The chat rule (DMMessage): structured blocks win, otherwise the lines in the text.
    const chat = messages.flatMap((message) => {
      const blocks = combatEngineBlocksFromContext(message.context);
      return blocks.length
        ? blocks.flatMap((block) => block.lines)
        : extractEngineGeneratedLines(message.text).lines;
    });

    expect(combatLogLines(messages)).toEqual([...chat].reverse());
    expect(chat).toHaveLength(3);
  });

  it('keeps only the newest twenty lines', () => {
    const messages = Array.from({ length: 30 }, (_, i) => dm(engine(`line ${i + 1}`)));
    const lines = combatLogLines(messages);
    expect(lines).toHaveLength(COMBAT_LOG_LIMIT);
    expect(lines[0]).toBe(engine('line 30'));
    expect(lines[19]).toBe(engine('line 11'));
  });

  it('leaves out a reply the chat is holding back behind its roll', () => {
    const held = dm(engine('held line'), { context: { intent: 'pending_roll_request' } });
    expect(combatLogLines([held, dm(engine('shown line'))])).toEqual([engine('shown line')]);
  });
});

describe('the log of one fight (#143)', () => {
  // The two shapes `buildCombatSeatingTranscript` writes, with and without the player's roll.
  const seated1 = engine('Initiative: 9 (nat 9) — You: 9 + 0 = 9 (you rolled). Goblin: 4 + 0 = 4.');
  const seated2 = engine('Initiative — Swarm of Bats: 12 + 2 = 14. You: 9 + 0 = 9.');
  const system = (text: string): ChatMessage => ({ sender: 'system', text });
  const firstFight = [
    system(seated1),
    dm(`${engine('Goblin attacks: MISS.')}\nIt snarls.`),
    dm(`${engine('Goblin is defeated.')}\nIt falls.`, { context: { combatEnded: true } }),
  ];
  const between = dm(`${engine('Perception check: 14.')}\nYou hear wings.`);
  const secondFight = [
    system(seated2),
    dm(`${engine('Swarm of Bats attacks: HIT for 3.')}\nTeeth.`),
  ];
  const secondLog = [engine('Swarm of Bats attacks: HIT for 3.'), seated2];

  it('leaves out the earlier fight and what came between', () => {
    expect(combatLogLines([...firstFight, between, ...secondFight])).toEqual(secondLog);
  });

  it('starts afresh the moment the new fight is seated', () => {
    expect(combatLogLines([...firstFight, between, system(seated2)])).toEqual([seated2]);
  });

  it('keeps the last fight after it ends, until a new one starts', () => {
    expect(combatLogLines([...firstFight, dm('Silence.')])).toEqual([
      engine('Goblin is defeated.'),
      engine('Goblin attacks: MISS.'),
      seated1,
    ]);
  });

  it('shows the same lines after a reload in the middle of a fight', () => {
    const live = [...firstFight, between, ...secondFight];
    const reloaded = live.map((message, index) =>
      sessionRowToChatMessage({
        id: `row-${index}`,
        message: message.text,
        speaker_type: message.sender,
        sequence_number: index + 1,
        timestamp: '2026-12-24T00:00:00.000Z',
        context: message.context ?? null,
      }),
    );
    expect(combatLogLines(reloaded)).toEqual(combatLogLines(live));
    expect(combatLogLines(reloaded)).toEqual(secondLog);
  });

  it('starts at a seating line that shares its message with the reply', () => {
    const joined = dm(`${seated2}\n${engine('You act first.')}\nThe bats wheel.`);
    expect(combatLogLines([...firstFight, joined])).toEqual([engine('You act first.'), seated2]);
  });

  it('shows every loaded line when the start of the fight is not loaded or was never saved', () => {
    expect(combatLogLines(firstFight.slice(1))).toHaveLength(2);
  });

  it('does not take another line that says initiative for a new fight', () => {
    const later = dm(engine('Goblin loses its Initiative bonus.'));
    const initiate = dm(engine('Initiate of the Flame attacks: MISS.'));
    expect(combatLogLines([...secondFight, later, initiate])).toHaveLength(4);
  });

  it('still keeps only the newest twenty lines of a long fight', () => {
    const rounds = Array.from({ length: 30 }, (_, i) => dm(engine(`line ${i + 1}`)));
    const lines = combatLogLines([...firstFight, system(seated2), ...rounds]);
    expect(lines).toHaveLength(COMBAT_LOG_LIMIT);
    expect(lines[19]).toBe(engine('line 11'));
  });
});
