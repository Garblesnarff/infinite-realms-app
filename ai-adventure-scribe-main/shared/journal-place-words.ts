/** Word lists for the Journal's Places rule in journal-fact-group.ts (#2079). */

/**
 * Nouns that name a kind of place. A Places line must be about a place: the noun phrase it
 * leads with ends on one of these ("The old iron works", "Town Hall cellar"), or it is a
 * capitalised name ("Pine Barrens"). Generic furniture and scenery words are left out on
 * purpose: "patch", "ferns", "barrel", "tile" and "door" are things seen in a place.
 */
export const PLACE_NOUNS = new Set(
  `village town city hamlet settlement port harbor harbour camp outpost fort fortress castle keep
  tower citadel palace manor mansion estate hall house cottage cabin hut shack lodge farm
  farmstead homestead barn stable stables mill ironworks works foundry forge smithy bakery
  brewery shop store market bazaar inn tavern pub alehouse church chapel cathedral temple shrine
  abbey monastery convent cemetery graveyard crypt tomb vault mausoleum cellar cellars basement
  attic loft dungeon prison jail gaol pen cave cavern grotto mine quarry tunnel passage
  catacombs sewer sewers forest woods woodland wood grove thicket jungle swamp marsh bog fen
  moor heath meadow field fields pasture orchard garden clearing hollow glade valley vale dale
  canyon gorge ravine cliff cliffs ridge hill hills mountain mountains peak plateau plain plains
  desert dunes barrens wasteland badlands coast coastline beach shore bay cove inlet lake pond
  pool river stream creek brook waterfall marshland island isle isles archipelago
  peninsula cape reef road street lane alley avenue boulevard path trail trailhead highway
  crossroads bridge ford ferry gate gates square plaza courtyard yard quarter district ward
  borough realm kingdom province region territory domain country countryside county parish lair
  den nest burrow warren ruins ruin sanctum chamber library archive academy school college
  hospital infirmary office headquarters station depot warehouse wharf dock docks pier quay
  lighthouse observatory arena theater theatre circus stadium monument memorial place pit mound
  barrow henge cannery workshop cairn maw landing tree well stones`.split(/\s+/),
);

/**
 * Words that end a noun phrase: a preposition, a copula, a relative, a conjunction or an
 * adverb of direction. "Wet ferns brush at your boots" and "Orville Bracken sets down the rag"
 * end their opening noun phrase here, or on a verb the lists cannot know, and no place noun
 * stands last before it.
 */
export const NOUN_PHRASE_BOUNDARY = new Set(
  `of in on at by with from to into onto near beside besides behind beneath under over above
  beyond through across along around between among within without upon toward towards down up
  out off past inside outside is was are were be been being has have had who whom whose which
  that where when while as and or but then if because until after before so than against`.split(
    /\s+/,
  ),
);

/**
 * The words of NOUN_PHRASE_BOUNDARY that open a statement about the noun phrase, not a place
 * description after it: "The cellar is damp", "The barn, which…". A preposition is not one.
 */
export const CLAUSE_WORDS = new Set(
  `is was are were be been being has have had who whom whose which that where when while as and
  or but then if because until after before so than`.split(/\s+/),
);

/** A line that opens with one of these is about a speaker or the player, not a place. */
export const NOT_A_PLACE_LEAD = new Set(
  `i you he she they we it me my your his her their its our us him them this these those
  there here what who whom whose which let don't didn't doesn't won't can't cannot i'm you're
  he's she's they're we're it's i'll you'll i've you've`.split(/\s+/),
);

/** "The woods north of town": a direction followed by "of" ends the noun phrase. */
export const DIRECTION_WORDS = new Set(
  `north south east west northeast northwest southeast southwest`.split(/\s+/),
);

/**
 * After "is" or "are", these start a statement of where a place lies ("is three miles north of
 * the road", "is near the creek"), not of what it is like ("is dark", "are cold and wet").
 */
export const LOCATION_STATEMENT_START = new Set(
  `in on at by near beside behind beneath under above beyond across along around between within
  toward towards just only about roughly some one two three four five six seven eight nine ten
  several few half`.split(/\s+/),
);

/**
 * Verbs a place does, said of a name with no article: "Old Leeds Manor stands…", "Hollow Keep
 * lies…". A person's verb ("waves", "nods") is not one: "Mira Hall waves" is a person.
 */
export const PLACE_STATEMENT_VERBS = new Set(
  `stands stand stood lies lie lay sits sit sat rises rise rose looms loom loomed burned burns
  burnt remains remain remained overlooks overlooked borders bordered`.split(/\s+/),
);
