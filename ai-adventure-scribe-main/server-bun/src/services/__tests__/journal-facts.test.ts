import { describe, expect, it } from 'bun:test';

import { plantedMemoryWireBodies } from '../../../../shared/test-fixtures/planted-fact-memories.js';
import { MAX_JOURNAL_FACTS, toJournalFacts } from '../journal-facts.js';

const row = (
  id: string,
  type: string | null,
  content: string,
  createdAt: string,
  metadata: unknown = {},
) => ({ id, type, content, createdAt: new Date(createdAt), metadata });

describe('toJournalFacts (#318)', () => {
  it('keeps the planted fixture rows, drops opening-scene and non-journal rows, newest first', () => {
    const [npc, quest] = plantedMemoryWireBodies('s1') as Array<{
      type: string;
      content: string;
      metadata: unknown;
    }>;
    const facts = toJournalFacts([
      row('a', npc.type, npc.content, '2026-12-01T10:00:00Z', npc.metadata),
      row('b', 'atmosphere', 'Rain on the roof.', '2026-12-01T10:05:00Z'),
      row('c', quest.type, quest.content, '2026-12-01T10:10:00Z', quest.metadata),
      row('d', 'location', 'Opening Scene: the loft.', '2026-12-01T09:00:00Z', {
        is_initial_memory: true,
      }),
      row('e', null, 'untyped', '2026-12-01T10:20:00Z'),
      row('f', 'item', 'A brass thimble etched with a heron.', '2026-12-01T10:15:00Z', null),
    ]);
    expect(facts.map((fact) => fact.id)).toEqual(['f', 'c', 'a']);
    expect(facts.map((fact) => fact.type)).toEqual(['item', 'quest', 'npc']);
  });

  it('files the screen-walk action under Plot and keeps the named cook under People (#1974)', () => {
    const facts = toJournalFacts([
      row('cook', 'npc', 'Quillon Varr-Hesk, a cook.', '2026-12-01T10:00:00Z'),
      row('shot', 'npc', 'Fire at the gaunt figure, loose a bolt…', '2026-12-01T10:01:00Z'),
    ]);
    expect(facts.find((fact) => fact.id === 'cook')?.type).toBe('npc');
    expect(facts.find((fact) => fact.id === 'shot')?.type).toBe('plot_point');
  });

  it('does not list narration or dialogue typed as a place, and lists a named person (#2079)', () => {
    const facts = toJournalFacts([
      row('manor', 'location', 'Old Leeds Manor', '2026-12-01T10:00:00Z'),
      row(
        'ferns',
        'location',
        'Wet ferns brush at your boots, and the ruts are deep.',
        '2026-12-01T10:01:00Z',
      ),
      row('speech', 'location', '"God forgive us," she whispers.', '2026-12-01T10:02:00Z'),
      row('cora', 'npc', 'Cora Vance, editor of the Leeds Point Ledger', '2026-12-01T10:03:00Z'),
    ]);
    expect(facts.map((fact) => [fact.id, fact.type])).toEqual([
      ['cora', 'npc'],
      ['manor', 'location'],
    ]);
  });

  it('returns at most the newest MAX_JOURNAL_FACTS entries', () => {
    const rows = Array.from({ length: MAX_JOURNAL_FACTS + 5 }, (_, i) =>
      row(`m${i}`, 'npc', `NPC ${i}`, new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString()),
    );
    const facts = toJournalFacts(rows);
    expect(facts).toHaveLength(MAX_JOURNAL_FACTS);
    expect(facts[0].id).toBe(`m${MAX_JOURNAL_FACTS + 4}`);
  });
});
