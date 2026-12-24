/**
 * The Journal's "what the story knows" list (#318): the facts and items the DM memory holds for
 * a playthrough, read from the same rows the DM recalls, so the player sees what the DM sees.
 */

import { journalFactGroup } from '../../../shared/journal-fact-group';

import type { JournalNames } from './journal-names';

/** The memory types a player reads as journal entries, in the order the panel groups them. */
export const JOURNAL_FACT_TYPES = ['npc', 'item', 'quest', 'location', 'plot_point'] as const;

export type JournalFactType = (typeof JOURNAL_FACT_TYPES)[number];

export type JournalFact = {
  id: string;
  type: JournalFactType;
  content: string;
  createdAt: string;
  /** The person or place this row goes under (#2079). */
  entry?: { key: string; name: string };
};

type MemoryRowLike = {
  id: string;
  type: string | null;
  content: string;
  createdAt: Date | string | null;
  metadata?: unknown;
};

/** At most this many entries are returned: the newest ones. */
export const MAX_JOURNAL_FACTS = 100;

function isOpeningMemory(metadata: unknown): boolean {
  return (
    Boolean(metadata) &&
    typeof metadata === 'object' &&
    (metadata as { is_initial_memory?: unknown }).is_initial_memory === true
  );
}

/**
 * Keeps journal types only, drops the opening-scene set and every row the Journal does not
 * list (#2079: narration or dialogue typed as a place), newest first. A row that leads with a
 * known name (`entries`) is listed under it, whatever group its words alone would give.
 */
export function toJournalFacts(
  rows: MemoryRowLike[],
  entries: JournalNames['entries'] = new Map(),
): JournalFact[] {
  const types = new Set<string>(JOURNAL_FACT_TYPES);
  const facts: JournalFact[] = [];
  for (const row of rows) {
    if (row.type === null || !types.has(row.type) || isOpeningMemory(row.metadata)) continue;
    const entry = entries.get(row.id);
    const group = entry?.type ?? journalFactGroup(row.type, row.content);
    if (group === null) continue;
    facts.push({
      id: row.id,
      type: group as JournalFactType,
      content: row.content,
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date(0).toISOString(),
      ...(entry ? { entry: { key: entry.key, name: entry.name } } : {}),
    });
  }
  return facts.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_JOURNAL_FACTS);
}
