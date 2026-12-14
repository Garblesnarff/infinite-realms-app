/**
 * Hark's Retest X (QA log tab 'Retest 12-13', step 5, build 72f42cbd, Curse of the Jersey Devil):
 * the Journal's People list, newest first, as the six bullets read on screen (#1974).
 *
 * The sheet records each bullet as Hark wrote it, ending in "…". The words after each cut are not
 * in the sheet; the endings below are stand-ins so the facts are long enough to be cut again.
 * Five of the six lines are longer than the Journal's 80-character cut, and no code writes
 * " (NPC)" into a memory, so the stored rows may read differently (for example without the
 * "Name (NPC) — " prefix); the grouping also reads the name when the line starts "Name is…".
 */
export const RETEST_X_PEOPLE_SHOWN = [
  'Emma Leeds (NPC) — A heavily pregnant woman in Leeds Point, cautious about',
  'Agatha Winter (NPC) — An elderly woman in Leeds Point who seems to know something about the',
  'Emma Leeds (NPC) — Emma Leeds is a heavily pregnant woman who is fearful and protective',
  'Agatha Winter (NPC) — Agatha Winter is an elderly woman in Leeds Point who serves as a guide the',
  'Emma Leeds (NPC) — Emma Leeds is a young woman in Leeds Point who is nine months pregnant',
  'Ezra Leeds (NPC) — A young boy in Leeds Point who counts fence posts and seems to know',
] as const;

const ENDINGS = [
  ' strangers who ask after the family papers.',
  ' Leeds curse.',
  ' of her unborn child.',
  ' party follows to the Leeds farm.',
  ' with her thirteenth child.',
  ' more than he says.',
];

export const RETEST_X_PEOPLE = RETEST_X_PEOPLE_SHOWN.map((shown, index) => shown + ENDINGS[index]);

/**
 * The first 'What the story knows' bullet of the same run reads "The Jersey Devil — A winged creature…"
 * in the sheet; everything after "A winged creature" is a stand-in.
 */
export const RETEST_X_STORY_FACT =
  'The Jersey Devil — A winged creature with the head of a horse and leathery wings that hunts the Pine Barrens.';

/** The campaign description, the Journal's Objective (content repo, curse-of-the-jersey-devil.md). */
export const JERSEY_DEVIL_OBJECTIVE =
  "In the desolate Pine Barrens, locals whisper of the Leeds Devil—a winged demon born from a curse nearly 300 years ago. When Mother Leeds gave birth to her cursed thirteenth child, it transformed into a monster that has haunted the region ever since. The players are drawn into the mystery when a series of brutal attacks begins, and they discover that the Leeds family curse is spreading—any descendant of the family who bears a thirteenth child risks birthing a new devil. The players must uncover the origin of the curse, find the surviving Leeds descendants before it's too late, and confront the original Jersey Devil in its lair deep within the haunted pines.";
