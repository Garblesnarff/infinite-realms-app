/**
 * The body of GET /v1/memories/journal with named people and places (#2079). The server real-DB
 * test asserts the real route answers exactly this; the client test renders it. The names are
 * The Gardener's Heir's; the DM reply has the stored `narration_segments` shape.
 */
const ARCHIVE = { key: 'the-hanging-archive', name: 'The Hanging Archive' };
const POOL = { key: 'the-weeping-pool', name: 'The Weeping Pool' };
const INES = { key: 'inescalado', name: 'Ines Calado' };
const FIG = { key: 'littlefig', name: 'Little Fig' };
const BREAKS = { key: 'breaksbranches', name: 'Breaks-Branches' };

/** The DM reply the people below are read from, newer than every row. */
export const JOURNAL_PEOPLE_DM_REPLY = {
  message:
    'At the foot of the ladder Ines Calado folds her arms. "Climb," she says. Breaks Branches grunts.',
  context: {
    narration_segments: [
      { type: 'dm', text: 'At the foot of the ladder Ines Calado folds her arms.' },
      { type: 'character', character: 'Ines Calado', text: 'Climb,' },
      { type: 'character', character: 'Unknown NPC', text: 'Not yet.' },
    ],
  },
  createdAt: '2026-12-23T03:00:00.000Z',
};

/** Cast entries of the starter campaign. Ombu is never named, so is not listed. */
export const JOURNAL_PEOPLE_CAST = ['Ines Calado', 'Little Fig', 'Breaks-Branches', 'Ombu'];

export const JOURNAL_PEOPLE_WIRE = {
  facts: [
    {
      id: '20790000-0000-4000-8000-000000000014',
      type: 'npc' as const,
      content: 'Little Fig, a young chimp, hides in the leaves.',
      createdAt: '2026-12-23T02:40:00.000Z',
      entry: FIG,
    },
    {
      id: '20790000-0000-4000-8000-000000000013',
      type: 'npc' as const,
      content: 'Breaks Branches fears the heir.',
      createdAt: '2026-12-23T02:30:00.000Z',
      entry: BREAKS,
    },
    {
      id: '20790000-0000-4000-8000-000000000012',
      type: 'location' as const,
      content: 'The Weeping Pool chamber',
      createdAt: '2026-12-23T02:20:00.000Z',
      entry: POOL,
    },
    {
      id: '20790000-0000-4000-8000-000000000011',
      type: 'location' as const,
      content: 'Hanging Archive, a lattice of roots and jars.',
      createdAt: '2026-12-23T02:10:00.000Z',
      entry: ARCHIVE,
    },
  ],
  places: [{ ...ARCHIVE, visitedAt: '2026-12-23T02:00:00.000Z' }],
  // Most recently named first: the two in the DM reply (in cast order), then the row.
  people: [BREAKS, INES, FIG],
};
