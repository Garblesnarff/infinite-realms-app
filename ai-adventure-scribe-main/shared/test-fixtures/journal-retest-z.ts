/**
 * Hark's retest of 12-17 (build aeec4305, Curse of the Jersey Devil) as the saved game stores it
 * (#2079). Hetzner read the game's `memories` rows on #2079: the Journal showed 9 Places and 6
 * People rows, from two producers.
 *
 * Every line below is exact where the read gave the whole line (up to 60 characters were
 * posted). Where a row was longer, the first 60 characters are the posted ones and the ending is
 * a stand-in, so the line has the row's recorded length; that is marked in the comment.
 */

/** Server extractor rows, `metadata.source = llm_extraction`, typed `location` by the model. */
export const RETEST_Z_EXTRACTOR_PLACES = {
  /** Real places the model named. Lines 1-4 are whole; the farms line is cut at 60 characters. */
  named: [
    'Old Leeds Manor',
    'The old iron works',
    'The old ironworks',
    'The cold pen',
    'The Josiah Kettle place, the Leeds farm on the Sconce road, and the Hobart farm.',
  ],
  /** Scenery typed as a place. Both are cut at 60 characters, with a stand-in ending. */
  scenery: [
    'A bare patch of earth on a hummock of pitch pine, where the grass will not grow.',
    "The Leeds farm's split-rail fence rising out of the mist",
  ],
} as const;

/** Server extractor rows typed `npc`: two named people the grouping sent to Plot. */
export const RETEST_Z_EXTRACTOR_PEOPLE = [
  'Cora Vance, editor of the Leeds Point Ledger',
  "Orville Bracken, who seems to have information he's waiting to share.",
] as const;

/**
 * Server extractor rows typed `npc` that lead with a full name and say little or something
 * else: the strategist review of #2093 asked that they be People too. STAND-IN text: "Josiah
 * Leeds" is the review's example of a bare name (Hetzner found no row for him in the game),
 * and the second line is Hark's "sets down rag / nods" written as a person row.
 */
export const RETEST_Z_EXTRACTOR_PEOPLE_BY_NAME = [
  'Josiah Leeds',
  'Orville Bracken sets down the rag and nods.',
] as const;

/** Server extractor rows typed `npc` that name no one: they belong in Plot, not People. */
export const RETEST_Z_EXTRACTOR_NOT_NAMED = [
  'The creature has been hurt by the men who took the girl.',
  'The lean one',
] as const;

/**
 * DM narration of the same game, the text the browser classifier cuts into segments. The first
 * 60 characters of the dialogue line and of the "wet ferns" line are the posted ones; the rest is
 * a stand-in. The "Orville Bracken" sentence is the shape Hark read as "sets down rag / nods".
 */
export const RETEST_Z_NARRATION =
  `"You'll have to go out there and find it yourself." Across the yard, the old man points a ` +
  `crooked finger at the pines. The road bends west into the Barrens. Wet ferns brush at your ` +
  `boots, and the ruts beneath them are deep with black water from the night's rain. Orville ` +
  `Bracken sets down the rag and nods toward the cellar door.`;

/**
 * What the browser classifier makes of RETEST_Z_NARRATION: `processContent` cuts the narration
 * and types each piece by keyword, and `useMemoryCreation` POSTs the pieces it keeps. A client
 * test (src/utils/memory/__tests__/retest-z-classifier-rows.test.ts) asserts these are exactly
 * the classifier's output, so this list cannot drift from the producer. The server test cannot
 * import the classifier (the server typecheck does not resolve the client `@/` alias).
 */
export const RETEST_Z_CLASSIFIER_ROWS = [
  {
    type: 'dialogue_gem',
    importance: 5,
    content:
      '"You\'ll have to go out there and find it yourself." Across the yard, the old man points a crooked finger at the pines.',
  },
  { type: 'location', importance: 7, content: 'The road bends west into the Barrens.' },
  {
    type: 'general',
    importance: 3,
    content:
      "Wet ferns brush at your boots, and the ruts beneath them are deep with black water from the night's rain.",
  },
  {
    type: 'location',
    importance: 7,
    content: 'Orville Bracken sets down the rag and nods toward the cellar door.',
  },
] as const;

/**
 * The body the browser POSTs to /v1/memories for RETEST_Z_NARRATION now (#2079), without
 * `session_id`: `useMemoryCreation.extractMemories` keeps the one most important piece of the
 * message that is 50 characters or longer (the Orville sentence), and types it to fit the text.
 * Before the write fix the body was the same with `type: 'location'`. A client test
 * (src/hooks/memory/__tests__/useMemoryCreation.write-type.test.tsx) asserts the hook sends
 * exactly this body, and the server test posts it through the real route.
 */
export const RETEST_Z_BROWSER_POST_BODY = {
  type: 'atmosphere',
  content: 'Orville Bracken sets down the rag and nods toward the cellar door.',
  importance: 7,
  metadata: {},
} as const;
