import { describe, expect, it } from 'vitest';

import {
  COMBAT_ENTRY_DECLINED_CONTEXT,
  combatEntryDeclinedLine,
} from '../../../../shared/combat-entry-declined-line';
import {
  COMBAT_INTENT_NO_EVENT_CONTEXT,
  COMBAT_INTENT_NO_EVENT_LINE,
} from '../../../../shared/combat-intent-no-event-line';
import { STORY_CAST_LINE_CONTEXT } from '../../../../shared/story-cast-line';
import { conversationHistoryFrom } from '../conversation-history';

import type { ChatMessage } from '@/types/game';

import { declinedRollMessage } from '@/utils/dm-roll-recovery';

describe('conversationHistoryFrom narration segments (#458)', () => {
  it('passes dm/character/transition segments through untouched', () => {
    const segments: ChatMessage['narrationSegments'] = [
      { type: 'dm', text: 'The hall is silent.', voice_category: 'narrator' },
      {
        type: 'character',
        text: 'Who goes there?',
        character: 'Guard',
        voice_category: 'guard',
      },
      { type: 'transition', text: 'Combat begins.' },
    ];
    const history = conversationHistoryFrom([
      { id: 'd1', sender: 'dm', text: 'The hall is silent.', narrationSegments: segments },
    ]);

    expect(history[0].narrationSegments).toEqual(segments);
  });

  it('maps legacy game segment kinds onto the service vocabulary', () => {
    const history = conversationHistoryFrom([
      {
        id: 'd1',
        sender: 'dm',
        text: 'Mixed legacy kinds.',
        narrationSegments: [
          { type: 'narration', text: 'Prose.' },
          { type: 'dialogue', text: 'Speech.', character: 'Guard' },
          { type: 'action', text: 'She draws her sword.' },
          { type: 'thought', text: 'He wonders why.' },
        ],
      },
    ]);

    expect(history[0].narrationSegments).toEqual([
      { type: 'dm', text: 'Prose.' },
      { type: 'character', text: 'Speech.', character: 'Guard' },
      { type: 'dm', text: 'She draws her sword.' },
      { type: 'dm', text: 'He wonders why.' },
    ]);
  });

  it('leaves messages without segments without them', () => {
    const history = conversationHistoryFrom([
      { id: 'p1', sender: 'player', text: 'I listen at the door.' },
    ]);

    expect(history[0].narrationSegments).toBeUndefined();
  });
});

describe('conversationHistoryFrom story cast lines (#1872)', () => {
  it('keeps a story cast slot line out of the DM history, and keeps other system lines', () => {
    const history = conversationHistoryFrom([
      { id: 'p1', sender: 'player', text: 'I cast Burning Hands at the cobwebs.' },
      { id: 'd1', sender: 'dm', text: 'Fire fans from your fingers.' },
      {
        id: 's1',
        sender: 'system',
        text: 'Burning Hands: 1st-level slot spent, 1 of 2 left.',
        // The context the server writes on the row (story-spell-slots.ts postStoryCastLines).
        context: { ...STORY_CAST_LINE_CONTEXT },
      },
      { ...declinedRollMessage('Perception check'), id: 's2' },
    ]);

    expect(history.map((entry) => [entry.speakerType, entry.content])).toEqual([
      ['player', 'I cast Burning Hands at the cobwebs.'],
      ['dm', 'Fire fans from your fingers.'],
      ['system', 'You chose not to roll: Perception check.'],
    ]);
  });

  it('sends the same history with or without the slot line', () => {
    const turn: ChatMessage[] = [
      {
        id: 'p1',
        sender: 'player',
        text: 'I cast Burning Hands.',
        timestamp: '2026-12-01T02:30:00Z',
      },
      { id: 'd1', sender: 'dm', text: 'Fire fans out.', timestamp: '2026-12-01T02:30:05Z' },
    ];
    const strip = (
      entries: ReturnType<typeof conversationHistoryFrom>,
    ): Array<Omit<(typeof entries)[number], 'id'>> => entries.map(({ id: _id, ...rest }) => rest);
    const withLine = conversationHistoryFrom([
      ...turn,
      {
        id: 's1',
        sender: 'system',
        text: 'Burning Hands: 1st-level slot spent, 1 of 2 left.',
        timestamp: '2026-12-01T02:30:06Z',
        context: { ...STORY_CAST_LINE_CONTEXT },
      },
    ]);

    expect(strip(withLine)).toEqual(strip(conversationHistoryFrom(turn)));
  });
});

it('keeps the no-event notice out of DM history without removing the original reply', () => {
  const reply: ChatMessage = { id: 'd1', sender: 'dm', text: 'The blade bites through.' };
  const notice: ChatMessage = {
    id: 's1',
    sender: 'system',
    text: COMBAT_INTENT_NO_EVENT_LINE,
    context: COMBAT_INTENT_NO_EVENT_CONTEXT,
  };

  expect(conversationHistoryFrom([reply, notice]).map((entry) => entry.content)).toEqual([
    reply.text,
  ]);
});

it('keeps the declined-fight line out of DM history (#1595)', () => {
  const reply: ChatMessage = { id: 'd1', sender: 'dm', text: 'Pellam raises his fists.' };
  const line: ChatMessage = {
    id: 's1',
    sender: 'system',
    text: combatEntryDeclinedLine('Dutch Pellam'),
    context: { ...COMBAT_ENTRY_DECLINED_CONTEXT },
  };

  expect(conversationHistoryFrom([reply, line]).map((entry) => entry.content)).toEqual([
    reply.text,
  ]);
});

it('gives DM history the same fact for the line posted at the "no" (#2179)', () => {
  const line: ChatMessage = {
    id: 's1',
    sender: 'system',
    text: combatEntryDeclinedLine('Dutch Pellam'),
    context: { ...COMBAT_ENTRY_DECLINED_CONTEXT, atDecline: true },
  };

  expect(conversationHistoryFrom([line]).map((entry) => entry.content)).toEqual([
    'No encounter was seated; the hostile is still in the scene.',
  ]);
});
