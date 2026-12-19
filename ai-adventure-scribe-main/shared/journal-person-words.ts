/** Word lists for the Journal's People rule in journal-fact-group.ts (#1974). */

/** First words that start an action or an event, not a person's name. */
export const LEADING_NOT_A_NAME = new Set([
  'a',
  'an',
  'the',
  'he',
  'she',
  'they',
  'we',
  'i',
  'it',
  'you',
  'his',
  'her',
  'their',
  'its',
  'our',
  'fire',
  'attack',
  'loose',
  'cast',
  'strike',
  'shoot',
  'charge',
  'dodge',
  'hide',
  'sneak',
  'open',
  'search',
  'look',
  'take',
  'give',
  'ask',
  'tell',
  'run',
  'go',
  'walk',
  'move',
  'talk',
  'speak',
  'use',
  'drink',
  'draw',
  'aim',
  'throw',
  'push',
  'pull',
  'climb',
  'jump',
  'wait',
  'flee',
  'help',
  'check',
  'grab',
  'read',
  'light',
  'drop',
  'rest',
  'knock',
  'pick',
  'unlock',
  'call',
  'shout',
  'ready',
  'equip',
  'try',
  'swing',
  'stab',
  'slash',
  'hit',
  'kill',
  'roll',
  'turn',
  'enter',
  'leave',
  'follow',
  'chase',
  'escape',
  'break',
  'kick',
  'barge',
  'force',
]);

/**
 * Titles and role nouns. With "the" or "a" in front ("the Harbormaster", "The
 * cook here is Quillon.") the subject is a person; at the very start of a line
 * without one ("Sergeant Vance", "sister Vola") a name must follow, so an order
 * such as "Guard the door." is not a person.
 */
export const PERSON_ROLES = new Set(
  `sergeant captain lieutenant commander general marshal admiral corporal lord lady sir dame
  king queen prince princess duke duchess baron baroness earl countess emperor empress regent
  chancellor mayor magistrate judge sheriff constable warden steward herald ambassador envoy
  mother father sister brother uncle aunt grandmother grandfather granny master mistress elder
  abbot abbess bishop priest priestess cleric acolyte oracle seer prophet sage druid paladin monk
  knight squire harbormaster innkeeper innkeep barkeep bartender tavernkeeper shopkeeper merchant
  trader peddler smith blacksmith cook baker butcher brewer farmer fisherman ferryman boatman
  hunter huntsman trapper miner healer apothecary alchemist scholar librarian scribe bard
  minstrel wizard witch warlock sorcerer sorceress mage archmage necromancer hermit chief
  chieftain jarl thane guard guardsman soldier sentry watchman mercenary thief rogue assassin
  cultist bandit pirate smuggler stranger traveler traveller man woman boy girl child lad lass
  widow widower matron maid servant butler stablehand nurse midwife physician tailor carpenter
  mason jeweler cartographer ranger scout spy noble nobleman noblewoman courtier keeper
  gatekeeper jailer jailor executioner reeve bailiff crone editor publisher journalist reporter
  printer clerk doctor teacher deacon pastor minister reverend foreman owner proprietor landlord
  landlady undertaker sexton coroner deputy`.split(/\s+/),
);

/** Creatures count only with a proper name: "The dragon Vorlath", "Grimtooth, a goblin". */
export const CREATURES = new Set(
  `dragon wyrm drake goblin hobgoblin bugbear orc ogre troll giant kobold gnoll lich vampire
  werewolf demon devil fiend imp hag beholder wolf bear owlbear golem ghost spirit wraith specter
  spectre skeleton zombie elemental sphinx griffon griffin wyvern hydra basilisk naga dryad nymph
  satyr centaur minotaur harpy beast creature monster spider serpent raven owl`.split(/\s+/),
);

/** Verbs a named person does. "Vola leads the choir." is a person; "Dawn breaks…" is not. */
export const PERSON_VERBS = new Set(
  `leads led guards guarded carves carved says said sells sold owns owned runs ran keeps kept
  tends tended warns warned offers offered asks asked tells told wants wanted knows knew owes
  owed hates hated loves loved fears feared serves served rules ruled works worked lives lived
  claims claimed promises promised refuses refused agrees agreed hires hired betrays betrayed
  gives gave sends sent meets met joins joined seeks sought hunts hunted trades traded brews
  brewed forges forged smiles smiled laughs laughed nods nodded speaks spoke sings sang prays
  prayed teaches taught heals healed swears swore mentions mentioned reveals revealed insists
  insisted demands demanded pays paid buys bought steals stole watches watched remembers
  remembered trusts trusted distrusts follows followed guides guided commands commanded oversees
  oversaw manages managed cooks cooked wears wore carries carried holds held greets greeted
  welcomes welcomed sleeps slept waits waited thanks thanked begs begged hides hid`.split(/\s+/),
);

/** Words that open a line about the time or the weather, not a person. */
export const NOT_A_PERSON_SUBJECT = new Set(
  `dawn dusk night day morning evening noon midnight twilight rain snow fog mist wind storm
  thunder lightning smoke fire frost ice darkness silence light sun moon sunlight moonlight
  water river sea tide time winter summer spring autumn`.split(/\s+/),
);
