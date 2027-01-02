import { withoutSpellCastTag } from './spell-cast-tag.js';
import { findCatalogWeapon, isUnarmedAttackVerb, isUnarmedWeaponClaim } from './weapon-catalog.js';
import {
  COMBAT_INTENT_VERBS,
  looksLikeCombatIntent,
} from '../../../../shared/combat-intent-prefilter';
import { FLEE_DECLARATION_SOURCE } from '../../../../shared/player-exit-wording';
import { readTypedAttackRider } from '../../../../shared/typed-attack-rider';
import {
  getSpellByName,
  isPlayerCombatCurseSpell,
  isPlayerCombatSpell,
} from '../../data/spellData.js';
import { logger } from '../../lib/logger.js';

/** The actor identity the intent gate is allowed to resolve against. */
export interface CombatIntentActor {
  name: string;
  actorSlug?: string;
  /** `slug` is accepted for callers that use the tactical-map field name. */
  slug?: string;
  monsterId?: string;
  /**
   * Where the roster learned this actor: this session's ledger, this session's map, or only the
   * campaign's authored cast. A `campaign` actor can be named, but nothing says the player has
   * met it (#2415, #2445). The first source to report an actor wins.
   */
  source?: 'ledger' | 'map' | 'campaign';
}

export interface DeclaredAttack {
  verb: string;
  actorName: string;
  actorSlug?: string;
  monsterId?: string;
  attackSource?: 'unarmed' | 'weapon' | 'spell';
  weaponName?: string;
  /**
   * True only when the player named the weapon (e.g. "with the dagger").
   * A missing weapon on "I attack" uses the default equipped weapon.
   */
  weaponStated?: boolean;
  smite?: { slotLevel?: number; highest?: boolean };
  spellId?: string;
  spellName?: string;
}

export { COMBAT_INTENT_VERBS, looksLikeCombatIntent };

const IGNORABLE_ACTOR_WORDS = new Set(['a', 'an', 'at', 'in', 'on', 'the', 'to']);

const DIRECT_ATTACK_VERBS = [
  'smite',
  'grab',
  'smash',
  'crack',
  'punch',
  'hit',
  'strike',
  'stab',
  'slash',
  'shoot',
  'attack',
  'kick',
  'headbutt',
  'tackle',
  'grapple',
  'shove',
  'slap',
  'elbow',
] as const;

const VERB_TOKEN_PATTERN =
  /(?:grab|smash|crack|draw|punch|hit|strike|stab|slash|shoot|attack|kick|headbutt|tackle|grapple|shove|slap|elbow|fire|swing|throw|hurl|fling|launch|loose|blast|zap|cast)(?:es|s)?\b/gi;

const DECLARATION_BLOCK_PATTERN =
  /\b(?:don't|do not|won't|never|not going to|should\s+i|can\s+i|could\s+i|what\s+if|if\s+i)\b/i;

const DEESCALATION_SPEECH_PATTERN =
  /\bput\b[\s\S]{0,40}\bdown\b|\bdon'?t want to hurt\b|\bwe can end this\b|\bsurrender\b|\bwithout anyone getting hurt\b|\bstop (?:this|fighting|attacking)\b/i;

export function isCombatDeescalationSpeech(text: string): boolean {
  return DEESCALATION_SPEECH_PATTERN.test(text.replace(/[’‘]/g, "'"));
}

/**
 * A player declaring a defensive combat action in plain text ("I dodge", "dodge",
 * "I yield"). The DM's inline options send the option text as chat, and without this
 * the engine never sees the intent: the DM narrates "X dodged" but no Dodge condition
 * is applied and the turn does not end (#262).
 *
 * Deliberately strict: the whole input must be the declaration (after the option-text
 * cleanup the client does), so "I dodge behind the pillar and attack" still goes to the
 * attack parser. Returns the intent type, or null.
 */
export type DefensiveDeclaration = 'dodge' | 'disengage' | 'dash' | 'yield' | 'flee';

const DEFENSIVE_DECLARATION_PATTERNS: Array<{ type: DefensiveDeclaration; pattern: RegExp }> = [
  { type: 'dodge', pattern: /^(?:i\s+)?dodge[sd]?\s*[.!]?$/i },
  { type: 'disengage', pattern: /^(?:i\s+)?disengage[sd]?\s*[.!]?$/i },
  // #613: "I dash forward" is the typed dash. A following direction is still the
  // declaration. "I dash and attack" is not, and stays with the attack parser.
  {
    type: 'dash',
    pattern: /^(?:i\s+)?dash(?:e[sd])?(?:\s+(?:forward|ahead|onward|back|away))?\s*[.!]?$/i,
  },
  // #262: "I surrender" is the natural typed phrasing of a yield; without it the
  // declaration falls through to the DM as free text and the end guard and the
  // DM prompt disagree about what ends the fight.
  { type: 'yield', pattern: /^(?:i\s+)?(?:yield[sd]?|surrender[sd]?)\s*[.!]?$/i },
  // #1199: "I flee from the fight" / "I run from the fight" are the same declaration
  // as "I flee" — the fight being left may be named. The tail is one optional phrase, so a
  // compound ("I flee from the fight and attack") still falls through to the attack parser.
  // #1208: the verbs are the shared flee vocabulary the #749 wording gate also reads, so a
  // typed flee this accepts is never refused there. The input is whitespace-normalized
  // before matching, so the vocabulary's single spaces match as \s+ did.
  {
    type: 'flee',
    pattern: new RegExp(
      `^(?:i\\s+)?(?:${FLEE_DECLARATION_SOURCE})(?:\\s+from\\s+the\\s+fight)?\\s*[.!]?$`,
      'i',
    ),
  },
];

export function detectDeclaredDefense(playerInput: string): DefensiveDeclaration | null {
  if (typeof playerInput !== 'string' || !playerInput.trim()) return null;
  const input = playerInput.trim().replace(/\s+/g, ' ');
  for (const { type, pattern } of DEFENSIVE_DECLARATION_PATTERNS) {
    if (pattern.test(input)) return type;
  }
  return null;
}

const normalize = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[“”‘’]/g, "'")
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim();

const words = (value: string): string[] => normalize(value).split(/\s+/).filter(Boolean);

const actorWords = (value: string): string[] =>
  words(value).filter((word) => !IGNORABLE_ACTOR_WORDS.has(word));

const stripTrailingPunctuation = (value: string): string => value.replace(/[.!?,;:]+$/, '').trim();

const matchActor = (
  targetText: string,
  actors: readonly CombatIntentActor[],
): CombatIntentActor | null => {
  const targetWords = new Set(actorWords(targetText));
  if (!targetWords.size) return null;

  const candidates = actors
    .filter((actor) => typeof actor.name === 'string' && actor.name.trim())
    .map((actor, index) => {
      const nameWords = actorWords(actor.name);
      const matched = nameWords.filter((word) => targetWords.has(word));
      const complete = nameWords.length > 0 && matched.length === nameWords.length;
      return {
        actor,
        index,
        complete,
        matchedCount: matched.length,
        nameWordCount: nameWords.length,
      };
    })
    .filter((candidate) => candidate.matchedCount > 0)
    .sort((left, right) => {
      if (left.complete !== right.complete) return left.complete ? -1 : 1;
      if (left.matchedCount !== right.matchedCount) {
        return right.matchedCount - left.matchedCount;
      }
      if (left.nameWordCount !== right.nameWordCount) {
        return right.nameWordCount - left.nameWordCount;
      }
      return left.index - right.index;
    });

  return candidates[0]?.actor ?? null;
};

/**
 * The attack verb governs the actor only when the actor heads the target phrase: "strike Valerius"
 * and "strike the professor" do, "strike a bargain with Valerius" does not, though it shares a
 * word with the roster (#2341). The name has to be one of the first two words of the target.
 */
const governsActor = (targetText: string, actor: CombatIntentActor): boolean => {
  const nameWords = new Set(actorWords(actor.name));
  const firstNameWord = actorWords(targetText).findIndex((word) => nameWords.has(word));
  return firstNameWord >= 0 && firstNameWord <= 1;
};

const matchGoverningActor = (
  targetText: string,
  actors: readonly CombatIntentActor[],
): CombatIntentActor | null => {
  const actor = matchActor(targetText, actors);
  return actor && governsActor(targetText, actor) ? actor : null;
};

const PRONOUN_TARGETS = new Set(['him', 'her', 'them', 'it']);

const HONORIFICS = [
  'professor',
  'captain',
  'doctor',
  'lord',
  'lady',
  'sir',
  'dame',
  'mother',
  'father',
  'brother',
  'sister',
  'master',
  'elder',
  'sergeant',
  'lieutenant',
  'commander',
  'general',
];
const HONORIFIC_WORDS = new Set(HONORIFICS);
const TITLE_WORDS = new Set(['the', ...HONORIFICS]);

/** A trailing place ("him off the ledge") is not part of who the verb governs. */
const PLACE_TAIL =
  /^(.+?)\s+(?:off|into|onto|down|over|from|toward|towards|to|against|out|away|back|through)\b/i;

const targetHead = (targetText: string): string => {
  const trimmed = stripTrailingPunctuation(targetText.trim());
  const place = PLACE_TAIL.exec(trimmed);
  return place?.[1]?.trim() ? place[1].trim() : trimmed;
};

/** "the Professor" when no roster name contains that title. */
const soleUnmatchedHonorific = (
  head: string,
  actors: readonly CombatIntentActor[],
): string | null => {
  const significant = actorWords(head);
  const word = significant[0];
  if (significant.length !== 1 || !word || !HONORIFIC_WORDS.has(word)) return null;
  const named = actors.some((actor) => actorWords(actor.name).includes(word));
  return named ? null : word;
};

interface ActorResolution {
  actor: CombatIntentActor;
  pronoun?: string;
  honorific?: string;
}

interface AttackTargetOptions {
  previousApproachTarget?: CombatIntentActor | null;
  antecedent?: CombatIntentActor | null;
  /** The caller chose an antecedent, including "there isn't one". */
  antecedentGiven?: boolean;
}

const unambiguousCreature = (
  actors: readonly CombatIntentActor[],
  options: AttackTargetOptions,
): CombatIntentActor | null => {
  if (options.antecedentGiven) return options.antecedent ?? null;
  return actors.length === 1 ? (actors[0] ?? null) : null;
};

const matchActorOrUnambiguousPronoun = (
  targetText: string,
  actors: readonly CombatIntentActor[],
  options: AttackTargetOptions = {},
): ActorResolution | null => {
  // A place word can be part of the name ("Valerius the Upside Down", "General Out").
  // Match the words the player wrote before cutting a trailing place off.
  const named = matchGoverningActor(targetText, actors);
  if (named) return { actor: named };
  const head = targetHead(targetText);
  const actor = head === targetText.trim() ? null : matchGoverningActor(head, actors);
  if (actor) return { actor };

  const pronoun = normalize(head);
  if (PRONOUN_TARGETS.has(pronoun)) {
    if (options.previousApproachTarget) return { actor: options.previousApproachTarget, pronoun };
    const creature = unambiguousCreature(actors, options);
    return creature ? { actor: creature, pronoun } : null;
  }

  const honorific = soleUnmatchedHonorific(head, actors);
  if (!honorific) return null;
  const creature = unambiguousCreature(actors, options);
  return creature ? { actor: creature, honorific } : null;
};

const toDeclaredAttack = (verb: string, actor: CombatIntentActor): DeclaredAttack => {
  const actorSlug = actor.actorSlug ?? actor.slug;
  return {
    verb,
    actorName: actor.name.trim(),
    ...(actorSlug?.trim() ? { actorSlug: actorSlug.trim() } : {}),
    ...(actor.monsterId?.trim() ? { monsterId: actor.monsterId.trim() } : {}),
  };
};

/** "Dr. Darkwater" is one name, not two sentences. */
const TITLE_ABBREVIATION = /(?:^|\s)(?:mr|mrs|ms|dr|st|prof|capt|sgt|lt|col|gen)$/i;

/** Verbs a player uses to send a spell at something. */
const SPELL_VERBS = 'cast|throw|hurl|fling|launch|loose|fire|blast|zap|unleash';

/** "a fireball", "my Fire Bolt": the spell without its article (#2271). */
const spokenSpell = (name: string): ReturnType<typeof getSpellByName> =>
  getSpellByName(name.replace(/^(?:an?|my|the|another)\s+/i, ''));

const isFightCast = (spell: ReturnType<typeof getSpellByName>): boolean =>
  // #754: Hex deals no damage of its own but is a targeted combat cast all the same.
  Boolean((spell?.damage && isPlayerCombatSpell(spell)) || isPlayerCombatCurseSpell(spell));

export const declareSpellAttackOn = (
  spell: { id: string; name: string },
  actor: CombatIntentActor,
): DeclaredAttack => ({
  ...toDeclaredAttack(`cast ${spell.name}`, actor),
  attackSource: 'spell',
  // The legacy declaration shape calls this field `weaponName`; keep the explicit
  // spell namespace so downstream grounding can never mistake a spell for a weapon.
  weaponName: `spell:${spell.name}`,
  spellId: spell.id,
  spellName: spell.name,
});

const splitIntoClauses = (input: string): string[] => {
  const clauses: string[] = [];
  let clauseStart = 0;
  let quote: 'straight' | 'curly' | null = null;

  const pushClause = (end: number): void => {
    const clause = input.slice(clauseStart, end).trim();
    if (clause) clauses.push(clause);
  };

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (character === '“') {
      quote = 'curly';
      continue;
    }
    if (character === '”') {
      quote = null;
      continue;
    }
    if (character === '"' && input[index - 1] !== '\\') {
      quote = quote === 'straight' ? null : 'straight';
      continue;
    }
    if (quote) continue;

    if (character === ',' || character === ';') {
      pushClause(index);
      clauseStart = index + 1;
      continue;
    }

    // A sentence end starts a new clause (#2341). Without it "I do not trust him. I cast Chill
    // Touch at Valerius." is one clause that does not begin with the verb, and the declared
    // attack in its second sentence is never seen.
    if (
      /[.!?]/.test(character) &&
      /\s/.test(input[index + 1] ?? '') &&
      !(character === '.' && TITLE_ABBREVIATION.test(input.slice(clauseStart, index)))
    ) {
      pushClause(index);
      clauseStart = index + 1;
      continue;
    }

    const delimiter = /^(?:and|then|but)(?=\s|$)/i.exec(input.slice(index));
    const before = input[index - 1];
    const after = input[index + (delimiter?.[0].length ?? 0)];
    if (
      delimiter &&
      (index === 0 || /\s/.test(before ?? '')) &&
      (index + delimiter[0].length === input.length || /\s/.test(after ?? ''))
    ) {
      pushClause(index);
      clauseStart = index + delimiter[0].length;
      index += delimiter[0].length - 1;
    }
  }

  pushClause(input.length);
  return clauses;
};

const stripLeadingPlayerIntent = (value: string): string =>
  value
    .replace(/^(?:but|however|yet|so)\s+/i, '')
    .replace(
      /^(?:(?:i|i'll|we|we'll)\s+)?(?:(?:try|attempt)\s+to\s+|want\s+to\s+|(?:i'm|i am)\s+going\s+to\s+|let\s+me\s+)?/i,
      '',
    )
    .trim();

/** Keep the target from an approach clause so a following "attack it" remains one intent. */
const resolveApproachTarget = (
  rawClause: string,
  actors: readonly CombatIntentActor[],
): CombatIntentActor | null => {
  const clause = stripLeadingPlayerIntent(stripTrailingPunctuation(rawClause.trim()));
  const match = /^(?:move|walk|run|advance|approach|close)\s+(?:toward|towards|to)\s+(.+)$/i.exec(
    clause,
  );
  return match ? matchActor(match[1], actors) : null;
};

const isInsideQuote = (value: string, index: number): boolean => {
  let quote: 'straight' | 'curly' | null = null;
  for (let cursor = 0; cursor < value.length; cursor += 1) {
    const character = value[cursor];
    if (character === '“') quote = 'curly';
    else if (character === '”') quote = null;
    else if (character === '"' && value[cursor - 1] !== '\\') {
      quote = quote === 'straight' ? null : 'straight';
    }
    if (cursor === index) return quote !== null;
  }
  return false;
};

/**
 * A roster actor at the start of a clause is the speaker of that clause, not its player. This
 * guard is checked before player-prefix stripping so "the professor punches the air" cannot be
 * mistaken for a player declaration when the target words happen to overlap the roster.
 */
const hasRosterActorSubject = (clause: string, actors: readonly CombatIntentActor[]): boolean => {
  VERB_TOKEN_PATTERN.lastIndex = 0;
  for (const match of clause.matchAll(VERB_TOKEN_PATTERN)) {
    const index = match.index ?? -1;
    if (index < 0 || isInsideQuote(clause, index)) continue;
    if (matchActor(clause.slice(0, index), actors)) return true;
  }
  return false;
};

const singularVerb = (verb: string): string => verb.toLowerCase().replace(/(?:es|s)$/i, '');

interface ClauseAttackMatch {
  verb: string;
  targetText: string;
  spellName?: string;
  weaponName?: string;
}

const matchClauseHead = (clause: string): ClauseAttackMatch | null => {
  // Drawing a weapon alone is preparation; aiming it on a creature is a threat.
  const drawnWeapon = /^draw\s+(?:my|the|a)\s+(.+?)\s+(?:on|at)\s+(.+)$/i.exec(clause);
  if (drawnWeapon && (findCatalogWeapon(drawnWeapon[1]) || /^sword$/i.test(drawnWeapon[1]))) {
    return { verb: 'draw', weaponName: drawnWeapon[1], targetText: drawnWeapon[2] };
  }
  const spellVerbMatch = new RegExp(`^(${SPELL_VERBS})\\s+(.+?)\\s+(?:at|on)\\s+(.+)$`, 'i').exec(
    clause,
  );
  if (spellVerbMatch) {
    // "cast Hex as a bonus action on X" (#754): the action-economy phrase is not the spell name.
    const spellName = stripTrailingPunctuation(spellVerbMatch[2]).replace(
      /\s+as\s+(?:a|my)\s+bonus\s+action$/i,
      '',
    );
    const verb = spellVerbMatch[1].toLowerCase();
    // "cast" always names a spell; "hurl Acid Splash" and "throw a fireball" do. "Hurl a rock" and
    // "throw my shield" are a thrown weapon, although Shield is also a spell.
    const isThrow = verb === 'throw' || verb === 'fling';
    if (
      verb === 'cast' ||
      isFightCast(spokenSpell(spellName)) ||
      (!isThrow && getSpellByName(spellName))
    ) {
      return { verb, spellName, targetText: spellVerbMatch[3] };
    }
  }

  const blowMatch =
    /^(?:throw|land|deliver)\s+(?:(?:a|an|my|the)\s+)?(punch|kick|headbutt|fists?|unarmed (?:blow|strike))\s+(?:at|on|to)\s+(.+)$/i.exec(
      clause,
    );
  if (blowMatch) {
    return { verb: 'strike', weaponName: blowMatch[1], targetText: blowMatch[2] };
  }

  const throwMatch =
    /^(?:throw|hurl|launch|loose)\s+(?:(?:a|an|my|the)\s+)?(.+?)\s+at\s+(.+)$/i.exec(clause);
  if (throwMatch) {
    return {
      verb: 'throw',
      ...(findCatalogWeapon(throwMatch[1]) ? { weaponName: throwMatch[1] } : {}),
      targetText: throwMatch[2],
    };
  }

  const takeSwingMatch = /^take\s+a\s+swing\s+(?:at|on)\s+(.+)$/i.exec(clause);
  if (takeSwingMatch) return { verb: 'swing', targetText: takeSwingMatch[1] };

  const swingMatch = /^swing(?:\s+(?:my|the)\s+(.+?))?\s+(?:at|on)\s+(.+)$/i.exec(clause);
  if (swingMatch) {
    return {
      verb: 'swing',
      ...(swingMatch[1] ? { weaponName: stripTrailingPunctuation(swingMatch[1]) } : {}),
      targetText: swingMatch[2],
    };
  }

  const fireMatch = /^fire(?:\s+.+?)?\s+(?:at|on)\s+(.+)$/i.exec(clause);
  if (fireMatch) return { verb: 'fire at', targetText: fireMatch[1] };

  const goForMatch = /^go\s+for\s+(.+)$/i.exec(clause);
  if (goForMatch) {
    const weaponMatch = /^(.+?)\s+with\s+(?:my|the|a|his|her)\s+(.+)$/i.exec(goForMatch[1]);
    return {
      verb: 'go for',
      targetText: weaponMatch ? weaponMatch[1] : goForMatch[1],
      ...(weaponMatch ? { weaponName: stripTrailingPunctuation(weaponMatch[2]) } : {}),
    };
  }

  const directVerbPattern = new RegExp(
    `^(${DIRECT_ATTACK_VERBS.join('|')})(?:es|s)?\\b(?:\\s+(?:at|on))?\\s+(.+)$`,
    'i',
  );
  const directVerbMatch = directVerbPattern.exec(clause);
  if (!directVerbMatch) return null;
  const weaponMatch = /^(.+?)\s+with\s+(?:(my|the|an?|his|her)\s+)?(.+)$/i.exec(directVerbMatch[2]);
  const claim = weaponMatch && stripTrailingPunctuation(weaponMatch[3]);
  const hasWeaponClaim =
    weaponMatch &&
    claim &&
    (weaponMatch[2] || findCatalogWeapon(claim) || isUnarmedWeaponClaim(claim));
  return {
    verb: singularVerb(directVerbMatch[1]),
    targetText: hasWeaponClaim ? stripTrailingPunctuation(weaponMatch[1]) : directVerbMatch[2],
    ...(hasWeaponClaim ? { weaponName: claim } : {}),
  };
};

/** A purpose of help cancels the hostile reading (#1046). */
const HELPING_PURPOSE =
  /\b(?:to\s+(?:stop|save|help|catch)|pull\s+(?:him|her|them|it|[a-z][\w'-]*)\s+up|onto\s+safety)\b/i;

const isHelpingPurpose = (clause: string): boolean =>
  HELPING_PURPOSE.test(clause.replace(/[’‘]/g, "'"));

/** Things an idiom "shoots", "kicks" or "hits with" (#39). A smile is only ever shot or thrown. */
const LOOK = '(?:look|glance|glare|stare|smile|grin|smirk|wink|scowl|frown|sneer)s?';
const IDEA = '(?:argument|theory|reasoning|logic|claim|idea|excuse|alibi)s?';
const WORDS = '(?:questions?|compliments?|riddles?|facts?|truth|news|accusations?)';
/** Words between the article and the idiom's noun; "the mace of truth" is an object, not an idiom. */
const FILLER = '(?:(?!(?:of|called|named|and|with|in|from|for)\\b)[\\w-]+\\s+){0,2}';
const SEEMING =
  '(?:odd|strange|weird|suspicious|honest|dishonest|trustworthy|rude|friendly|dangerous|harmless|foolish|familiar)';

/**
 * The known idioms in which an attack verb hurts no one (#39). `actor` has to be the creature the
 * clause resolved to and nothing more, so "shoot the guard giving me a dirty look" stays an attack.
 * The list is short on purpose: a phrase that is not on it is still an attack.
 */
const FIGURATIVE_PATTERNS: readonly RegExp[] = [
  // "shoot the professor a dirty look"
  new RegExp(`^shoot\\s+(?<actor>.+?)\\s+(?:a|an|another)\\s+${FILLER}${LOOK}\\b`, 'i'),
  // "shoot a glance at the professor", "fire a question at him"
  new RegExp(
    `^(?:shoot|throw|fire|hurl|launch)\\s+(?:a|an|another)\\s+${FILLER}(?:${LOOK}|${WORDS})\\s+at\\s`,
    'i',
  ),
  // "kick the professor's argument apart"
  new RegExp(
    `^[a-z]+\\s+(?<actor>.+?)(?:'s|(?<=s)')\\s+${IDEA}(?:\\s+(?:apart|down|to\\s+(?:pieces|shreds|bits)))?$`,
    'i',
  ),
  // "hit the professor with a question"
  new RegExp(
    `^(?:hit|strike|attack)\\s+(?<actor>.+?)\\s+with\\s+(?:a|an|another|some|the)\\s+${FILLER}${WORDS}(?=\\s+about\\s|\\s*[:"“]|$)`,
    'i',
  ),
  // "strike the professor as odd"
  new RegExp(
    `^strike\\s+(?<actor>.+?)\\s+as\\s+(?:(?:very|rather|quite|too)\\s+)?${SEEMING}$`,
    'i',
  ),
];

/** The phrase is the resolved creature itself: its name, a pronoun or a title, one adjective at most. */
const namesOnly = (phrase: string, actorName: string): boolean => {
  const phraseWords = actorWords(phrase);
  if (
    phraseWords.length === 1 &&
    (PRONOUN_TARGETS.has(phraseWords[0]) || HONORIFIC_WORDS.has(phraseWords[0]))
  )
    return true;
  const nameWords = new Set(actorWords(actorName));
  return (
    nameWords.has(phraseWords[phraseWords.length - 1]) &&
    phraseWords.slice(1).every((word) => nameWords.has(word))
  );
};

const WEAPON_NOUN =
  /\b(?:\w*sword|\w*blade|knife|knives|dagger|\w*bow|arrow|bolt|\w*axe|mace|\w*hammer|spear|\w*staff|club|whip|flail|halberd|glaive|lance|pike|trident|rapier|scimitar|javelin|dart|sling|morningstar|sickle|gun|pistol|rifle|fist|weapon)s?\b/i;

/** Wider than the declaration verbs: it only decides that an idiom may not hide the message (#39). */
const ATTACK_WORD = new RegExp(
  [
    '\\b(?:attack|assault|ambush|backstab|bash|batter|beat|behead|blast|bludgeon|burn|cast|chop|claw|club|crush|curse|cut|destroy|elbow|fight|fireball|grab|gut|hack|headbutt|hex|hit|hurl|hurt|jab|kick|kill|knee|launch|maim|maul|murder|poison|pummel|punch|ram|scratch|shank|shoot|skewer|slam|slap|slash|slay|slit|smack|smash|spear|stab|stomp|swing|thrash|throw|thrust|thump|trip|whack|whip|wound|zap)(?:[bgmptk]?(?:ed|ing)|e?s)?\\b',
    '\\b(?:charg|chok|cleav|decapitat|fir|goug|grappl|impal|incinerat|injur|knif|loos|lung|pierc|pounc|shov|slic|smit|strangl|strik|swip|tackl|throttl|wrestl)(?:es?|ed|ing)\\b',
    '\\b(?:bit(?:e|es|ing)|shot|struck|swung|threw|let\\s+fly)\\b',
    '\\b(?:break|crack|drop|end|finish|go\\s+for|jump|pin|push|rip|rush|snap|tear|twist|wring)\\s+(?:him|her|his|them|their|its?)\\b',
    '\\btake\\s+(?:him|her|them|it)\\s+(?:down|out)\\b',
  ].join('|'),
  'i',
);

const hasAttackSign = (text: string): boolean => {
  const unquoted = text.replace(/"[^"]*"|“[^”]*”/g, ' ');
  return WEAPON_NOUN.test(unquoted) || ATTACK_WORD.test(unquoted);
};

const CREATURE_PRONOUN = /\b(?:him|her|his|hers|them|their|it|its)\b/i;
const PEACEFUL_WORD =
  /\b(?:ask|tell|say|speak|talk|whisper|shout|repl(?:y|ies)|answer|explain|greet|thank|apologi[sz]e|smil(?:e|ing)|grin|nod|wink|laugh|sigh|shrug|wav(?:e|ing)|point|walk|step|turn|follow|leav(?:e|ing)|pass|approach|return|sit|stand|wait|watch|look|listen|study|inspect|examin(?:e|ing)|read|offer|help|ignor(?:e|ing)|warn|question)(?:s|ed|ing)?\b/i;

/**
 * Whether text beside an idiom can be an attack. A verb list is never complete ("gore him"), so
 * anything done to a creature counts unless a peaceful word says what it is. In doubt, an attack.
 */
const mayBeAttack = (text: string, actors: readonly CombatIntentActor[]): boolean =>
  hasAttackSign(text) ||
  ((CREATURE_PRONOUN.test(text) || matchActor(text, actors) !== null) && !PEACEFUL_WORD.test(text));

/** What the clause says beside the idiom, or null when the clause is no idiom. */
const textBesideIdiom = (rawClause: string, attack: DeclaredAttack): string | null => {
  const clause = stripLeadingPlayerIntent(
    stripTrailingPunctuation(rawClause.trim().replace(/[’‘]/g, "'")),
  );
  for (const pattern of FIGURATIVE_PATTERNS) {
    const match = pattern.exec(clause);
    if (!match || WEAPON_NOUN.test(match[0])) continue;
    const actor = match.groups?.actor;
    if (actor === undefined || namesOnly(actor, attack.actorName))
      return clause.slice(match[0].length);
  }
  return null;
};

const resolveClauseAttack = (
  rawClause: string,
  actors: readonly CombatIntentActor[],
  targetOptions: AttackTargetOptions = {},
): DeclaredAttack | null => {
  const clause = stripTrailingPunctuation(rawClause.trim());
  if (!clause || DECLARATION_BLOCK_PATTERN.test(clause.replace(/[’‘]/g, "'"))) return null;
  if (hasRosterActorSubject(clause, actors)) return null;

  const strippedClause = stripLeadingPlayerIntent(clause);
  if (!strippedClause || isInsideQuote(strippedClause, 0)) return null;

  const match = matchClauseHead(strippedClause);
  if (!match) return null;
  // A creature's possession is an object target, even though its owner is in the roster.
  if (['grab', 'smash', 'crack', 'draw'].includes(match.verb) && /['’]s\b/.test(match.targetText))
    return null;

  const verb = match.verb === 'fire at' ? 'fire' : match.verb;
  const verbOffset = strippedClause.search(new RegExp(`\\b${verb.split('\\s+')[0]}\\b`, 'i'));
  if (verbOffset >= 0 && isInsideQuote(strippedClause, verbOffset)) return null;

  if (match.spellName) {
    const spell = spokenSpell(match.spellName);
    if (!spell || !isFightCast(spell)) return null;
    const actor = matchGoverningActor(match.targetText, actors);
    return actor ? declareSpellAttackOn(spell, actor) : null;
  }

  const resolution = matchActorOrUnambiguousPronoun(match.targetText, actors, targetOptions);
  if (!resolution) return null;
  const { actor } = resolution;
  if (resolution.pronoun) {
    logger.info({
      msg: 'COMBAT_INTENT_PRONOUN_RESOLVED',
      verb: match.verb,
      pronoun: resolution.pronoun,
      actorName: actor.name.trim(),
    });
  }
  if (resolution.honorific) {
    logger.info({
      msg: 'COMBAT_INTENT_HONORIFIC_RESOLVED',
      verb: match.verb,
      honorific: resolution.honorific,
      actorName: actor.name.trim(),
    });
  }
  const namedWeapon = Boolean(match.weaponName && !isUnarmedWeaponClaim(match.weaponName));
  // A bare "attack" names no weapon and no unarmed body part: it is the generic attack
  // declaration, resolved against the default equipped weapon downstream (#569) — the same
  // rule the in-combat proposal applies when nothing was claimed. Only an explicit unarmed
  // verb (punch, kick, …) or an unarmed weapon word ("with my fists") is an unarmed strike
  // (#1807).
  const unarmedVerb = match.verb === 'grab' || isUnarmedAttackVerb(match.verb);
  const unarmedWeaponWord = Boolean(match.weaponName && isUnarmedWeaponClaim(match.weaponName));
  return {
    ...toDeclaredAttack(match.verb, actor),
    attackSource: namedWeapon || (!unarmedVerb && !unarmedWeaponWord) ? 'weapon' : 'unarmed',
    weaponStated: namedWeapon,
    ...(namedWeapon ? { weaponName: match.weaponName } : {}),
  };
};

/**
 * Resolve a player-declared attack using only the supplied roster.
 *
 * The function is intentionally pure: no session lookup, database access, prompt mutation, or
 * LLM call belongs here. A non-attack clause such as "I ask Darkwater why he lied" returns null
 * before actor matching, even when Darkwater is present in the roster.
 */
export function detectDeclaredAttack(
  playerInput: string,
  actors: readonly CombatIntentActor[],
  options?: { antecedent?: CombatIntentActor | null },
): DeclaredAttack | null {
  if (typeof playerInput !== 'string' || !playerInput.trim()) return null;
  // "and" splits "I grab him and pull him up" into a bare grab, so the purpose
  // is read on the whole message. It drops grab and shove only (#1046).
  const helpingGrab = isHelpingPurpose(playerInput);
  const antecedentGiven = options != null && Object.hasOwn(options, 'antecedent');

  const clauses = splitIntoClauses(withoutSpellCastTag(playerInput).trim().replace(/\s+/g, ' '));
  let declaredAttack: DeclaredAttack | null = null;
  let previousApproachTarget: CombatIntentActor | null = null;
  let idiom: DeclaredAttack | null = null;
  const besideIdiom: string[] = [];
  let idiomTail = '';
  let moreObjects = false;
  for (const clause of clauses) {
    if (isCombatDeescalationSpeech(clause)) {
      besideIdiom.push(clause);
      continue;
    }
    previousApproachTarget = resolveApproachTarget(clause, actors) ?? previousApproachTarget;
    const match = resolveClauseAttack(clause, actors, {
      previousApproachTarget,
      antecedent: options?.antecedent ?? null,
      antecedentGiven,
    });
    if (match && helpingGrab && (match.verb === 'grab' || match.verb === 'shove')) continue;
    const beside = match ? textBesideIdiom(clause, match) : null;
    if (beside === null) besideIdiom.push(clause);
    else {
      // "a look at the guard before stabbing him": the guard belongs to the idiom, the rest does not.
      const [tail, ...rest] = beside.split(/\b(?:before|after|while|as|when|until)\b/i);
      idiomTail += ` ${tail}`;
      besideIdiom.push(...rest);
    }
    // "hit the guard with a question and a chair": the split leaves "a chair" on its own.
    if (idiom && beside === null && /^(?:my|an?|the|his|her|their|some|both)\s/i.test(clause))
      moreObjects ||= ['hit', 'strike', 'attack'].includes(idiom.verb);
    if (match && beside !== null) {
      idiom = match;
      // "I shoot the guard a look and shoot him": "him" is the guard.
      previousApproachTarget =
        actors.find((actor) => actor.name.trim() === match.actorName) ?? previousApproachTarget;
      continue;
    }
    if (match) {
      // A later attack can replace this one. Never carry a Smite to a different foe.
      if (match.attackSource === 'weapon' && /\bsmite\b/i.test(clause)) {
        const rider = readTypedAttackRider(clause);
        if (
          rider?.kind === 'divine_smite' &&
          readTypedAttackRider(playerInput)?.kind === 'divine_smite'
        ) {
          match.smite = { slotLevel: rider.slotLevel, highest: rider.highest };
        }
      }
      declaredAttack = match;
    }
  }
  if (!declaredAttack && idiom) {
    // The idiom is dropped only when nothing else in the message can be an attack (#39).
    if (
      moreObjects ||
      hasAttackSign(idiomTail) ||
      besideIdiom.some((text) => mayBeAttack(text, actors))
    )
      return idiom;
    logger.info({
      msg: 'COMBAT_INTENT_NO_DECLARATION',
      reason: 'figurative',
      verb: idiom.verb,
    });
  }
  return declaredAttack;
}

export interface UntargetedAttackSpell {
  id: string;
  name: string;
  /** "him", "it"... when the player wrote one; absent when the spell named no target at all. */
  pronoun?: string;
}

const UNTARGETED_SPELL_PATTERN = new RegExp(
  `^(?:${SPELL_VERBS})\\s+(.+?)(?:\\s+(?:at|on|toward|towards)\\s+(.+))?$`,
  'i',
);

/**
 * A known attack spell or cantrip cast at "him", "it" or nothing at all ("I cast Fire Bolt at
 * him"). The roster cannot say who, so `detectDeclaredAttack` returns null, and the DM would
 * answer first (#2341). The popup asks which creature instead. A named target that is not on the
 * roster ("at the lantern") is not this: that is not an attack on a creature.
 */
export function detectUntargetedAttackSpell(playerInput: string): UntargetedAttackSpell | null {
  if (typeof playerInput !== 'string' || !playerInput.trim()) return null;
  const input = withoutSpellCastTag(playerInput).trim().replace(/\s+/g, ' ');
  for (const rawClause of splitIntoClauses(input)) {
    if (isCombatDeescalationSpeech(rawClause)) continue;
    const clause = stripLeadingPlayerIntent(stripTrailingPunctuation(rawClause.trim()));
    if (!clause || isInsideQuote(clause, 0)) continue;
    if (DECLARATION_BLOCK_PATTERN.test(clause.replace(/[’‘]/g, "'"))) continue;
    const match = UNTARGETED_SPELL_PATTERN.exec(clause);
    if (!match) continue;
    const spell = spokenSpell(stripTrailingPunctuation(match[1]));
    if (!spell?.damage || !isPlayerCombatSpell(spell)) continue;
    const target = match[2];
    // Produce Flame with no target is a light in the hand, not an attack (#2271).
    if (!target && /^self\b/i.test(spell.range.trim()) && !spell.areaOfEffect) continue;
    const pronoun = target ? actorWords(target)[0] : undefined;
    if (target && !PRONOUN_TARGETS.has(pronoun ?? '')) continue;
    return { id: spell.id, name: spell.name, ...(pronoun ? { pronoun } : {}) };
  }
  return null;
}

/**
 * Roster actors the narration names: by full name, by title + surname ("Captain Reeves"), or
 * by one distinctive word of a name that has a given name as well as a surname. A name that is
 * only a title and one word ("Mother Basalt") is named in full or not at all: "basalt" in a
 * cave and "mother of pearl" name no one (#2458). A campaign NPC the player may not have met
 * is named only in full. Used to offer the popup the creatures "him" can mean.
 */
export function actorsMentionedIn(
  text: string,
  actors: readonly CombatIntentActor[],
): CombatIntentActor[] {
  const haystack = ` ${normalize(text)} `;
  return actors.filter((actor) => {
    const name = normalize(actor.name);
    if (!name) return false;
    if (haystack.includes(` ${name} `)) return true;
    if (actor.source === 'campaign') return false;
    const nameWords = words(actor.name);
    const honorific = HONORIFIC_WORDS.has(nameWords[0] ?? '') ? nameWords[0] : undefined;
    const surname = nameWords[nameWords.length - 1];
    if (honorific && surname && haystack.includes(` ${honorific} ${surname} `)) return true;
    // A quoted nickname ("Iron" Jawn) is not a name on its own: "iron" in the narration is a
    // rail, not the man (#2445). The full name above still matches it.
    const nicknameWords = new Set(
      [...actor.name.matchAll(/["“]([^"”]+)["”]/g)].flatMap((quoted) => words(quoted[1])),
    );
    // Title and one more word, no nickname: nothing but the whole name names them.
    if (honorific && nameWords.length === 2 && nicknameWords.size === 0) return false;
    const distinctive = [
      nameWords.find((word) => !TITLE_WORDS.has(word) && !nicknameWords.has(word)),
      nameWords.length <= 3 ? nameWords[nameWords.length - 1] : undefined,
    ].filter((word) => word && !nicknameWords.has(word));
    return distinctive.some((word) => word && word.length >= 4 && haystack.includes(` ${word} `));
  });
}

/**
 * A player declaring Lay on Hands in plain text (#712): "I call on my Lay on
 * Hands, laying my hand on myself", "I use Lay on Hands on Mira for 5".
 *
 * Unlike the defensive declarations this is not whole-input strict: the QA case
 * combined it with an attack ("...Then I take the Attack action..."), so the
 * clause carrying the phrase is parsed on its own. Returns the declaration, or
 * null when the input never names the feature.
 */
export interface DeclaredLayOnHands {
  /** The target phrase as typed, or 'self' when the paladin names themself or no one. */
  target: string;
  targetIsSelf: boolean;
  /** HP to draw from the pool, when the player stated a number. */
  amount: number | null;
  /** Cure a disease / neutralize a poison instead of healing. */
  cure: 'disease' | 'poison' | null;
}

const LAY_ON_HANDS_PHRASE = /\blay\s+on\s+hands\b/i;
const SELF_TARGET = /^(?:myself|me|themselves)\b/i;

/** The sentence carrying the phrase, so a number in a later attack clause is not read as HP. */
const sentenceWith = (text: string, index: number): string => {
  const before = text.slice(0, index);
  const after = text.slice(index);
  const start = Math.max(
    before.lastIndexOf('.'),
    before.lastIndexOf('!'),
    before.lastIndexOf('?'),
    before.lastIndexOf(';'),
  );
  const endMatch = /[.!?;]/.exec(after);
  const end = endMatch ? index + (endMatch.index ?? after.length) : text.length;
  return text.slice(start + 1, end);
};

export function detectDeclaredLayOnHands(playerInput: string): DeclaredLayOnHands | null {
  if (typeof playerInput !== 'string' || !playerInput.trim()) return null;
  const phrase = LAY_ON_HANDS_PHRASE.exec(playerInput);
  if (!phrase) return null;
  const clause = sentenceWith(playerInput, phrase.index ?? 0);

  const cure = /\bcure\b[\s\S]{0,40}\bdisease\b/i.test(clause)
    ? 'disease'
    : /\bcure\b[\s\S]{0,40}\bpoison\b/i.test(clause) ||
        /\bneutraliz\w*\b[\s\S]{0,40}\bpoison\b/i.test(clause)
      ? 'poison'
      : null;

  const amountMatch =
    /(\d+)\s*(?:hit points|hp)\b/i.exec(clause) ?? /\bfor\s+(\d+)\b/i.exec(clause);
  const amount = amountMatch ? Math.max(0, Math.trunc(Number(amountMatch[1]))) : null;

  const targetMatch =
    /\b(?:on|to|upon)\s+(myself|me|themselves)\b/i.exec(clause) ??
    // A named target: not a determiner, not the feature's own name ("Lay on Hands"),
    // not the cure/heal verbs ("to cure the poison"), and not running into a
    // preposition ("on Mira for 5" targets Mira, not "Mira for").
    new RegExp(
      '\\b(?:on|to|upon)\\s+(?!my\\b|the\\b|a\\b|an\\b|hands?\\b|cure\\b|heal\\b)' +
        "([A-Za-z][\\w'-]*(?:\\s+(?!for\\b|to\\b|with\\b|and\\b|then\\b|as\\b|of\\b|at\\b)[A-Za-z][\\w'-]*){0,2})",
      'i',
    ).exec(clause);
  const targetText = targetMatch ? targetMatch[1].trim() : '';
  const targetIsSelf = !targetText || SELF_TARGET.test(targetText);

  return {
    target: targetIsSelf ? 'self' : targetText,
    targetIsSelf,
    amount,
    cure,
  };
}

/**
 * A player declaring Second Wind in plain text (#975): "I use Second Wind",
 * or the bare "Second Wind" the combat tray's inline option sends as chat.
 *
 * Unlike Lay on Hands — a name with no other English reading — "second wind"
 * is an ordinary idiom ("I catch my second wind and swing again"), so naming
 * the feature is NOT the declaration. A clause declares it only when the
 * player spends it: a first-person use ("I use Second Wind", "we use second
 * wind"), an imperative ("Use Second Wind"), or the bare tray label as the
 * whole input — and never from a blocked clause (negation, question,
 * hypothetical: the same DECLARATION_BLOCK_PATTERN the attack and spell
 * detectors consult). Whether the use lands (a use remains, the fighter is
 * hurt, the bonus action is free) is the combat intent's call; this only
 * answers "did the player declare it?".
 */
const SECOND_WIND_PHRASE = /\bsecond\s+wind\b/i;
const SECOND_WIND_LABEL = /^second\s+wind[.!]?$/i;
const SECOND_WIND_USE =
  /\b(?:i|we)(?:'ll|\s+will|\s+want\s+to|\s+try\s+to|\s+am\s+going\s+to|\s*'m\s+going\s+to)?\s*use\s+(?:my\s+)?second\s+wind\b/i;
// prettier-ignore
const SECOND_WIND_USING =
  /\b(?:i|we)(?:\s+am|'m)\s+using\s+(?:my\s+)?second\s+wind\b/i;
const SECOND_WIND_LET_ME = /\blet\s+me\s+use\s+(?:my\s+)?second\s+wind\b/i;
const SECOND_WIND_USE_IMPERATIVE = /^\s*(?:use|using)\s+(?:my\s+)?second\s+wind\b/i;

export function detectDeclaredSecondWind(playerInput: string): boolean {
  if (typeof playerInput !== 'string' || !playerInput.trim()) return false;
  const input = playerInput.replace(/[’‘]/g, "'");
  if (SECOND_WIND_LABEL.test(input.trim())) return true;
  // Sentence-wise, terminators kept: a question sentence declares nothing,
  // whatever auxiliary it uses ("Did I use Second Wind already?" is a state
  // check, not a spend). The clause splitter drops mid-text '?', so the
  // question test must happen here, before clauses.
  const sentences = input.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
  for (const sentence of sentences) {
    if (sentence.trimEnd().endsWith('?')) continue;
    for (const rawClause of splitIntoClauses(sentence)) {
      const clause = rawClause.trim();
      if (!SECOND_WIND_PHRASE.test(clause)) continue;
      if (DECLARATION_BLOCK_PATTERN.test(clause)) continue;
      if (
        SECOND_WIND_USE.test(clause) ||
        SECOND_WIND_USING.test(clause) ||
        SECOND_WIND_LET_ME.test(clause) ||
        SECOND_WIND_USE_IMPERATIVE.test(clause)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * A player declaring they equip (draw) a weapon in plain text (#1059):
 * "I draw my shortbow", "I equip the shortbow". Naming the weapon is not
 * enough — "I attack the goblin with my shortbow" declares an attack, and
 * the #260 refusal owns it when the weapon is not equipped — so a clause
 * declares an equip only when it carries an equip verb governed by the
 * player (below) AND names a candidate weapon as that verb's object in
 * the same clause, and never from a blocked clause (negation, question,
 * hypothetical: the same DECLARATION_BLOCK_PATTERN the other detectors
 * consult, and question sentences are skipped whole).
 *
 * Candidates are the weapons the resolver can act on: the ones the
 * character carries first, then catalog weapons they do not (a named
 * catalog weapon the character lacks still declares — the resolver hands
 * the DM the "not carrying it" truth instead of letting the DM narrate a
 * draw that never happened). Matching is by word overlap on the name, so
 * "light crossbow" and "my crossbow" both find the row named
 * "Crossbow, light"; the name's longest word (its head noun) must appear,
 * and the candidate matching the most words wins.
 */
export interface EquipCandidate {
  name: string;
  carried: boolean;
}

export interface DeclaredEquip {
  /** The candidate's own spelling of the weapon name. */
  name: string;
  carried: boolean;
}

const EQUIP_VERB =
  '(?:equip|equips|equipped|equipping|draw|draws|drew|drawing|wield|wields|wielding|brandish|brandishes|brandishing|unsheathe|unsheathes|unsheathing|unsling|unslings|take\\s+out|takes\\s+out|pull\\s+out|pulls\\s+out|get\\s+out|gets\\s+out|ready|readies|readying)';
// The verb must be the PLAYER's own act, or another creature's draw would
// equip the player's same-named weapon ("the goblin draws his dagger",
// "I watch the goblin draw his dagger"): the verb is governed by a
// first-person subject, a "let me", or the clause's imperative opening —
// the shapes detectDeclaredSecondWind accepts, contractions included
// ("I'll draw…") — or by the character themself as the verb's subject
// (third-person self-play: "Sera draws her shortbow" — the name must sit
// immediately before the verb, not merely occur in the clause, or "Sera
// watches the goblin draw his dagger" would equip hers). "ready" rides
// along in the governed set only, so the state description "my shortbow
// is ready" declares nothing.
const FIRST_PERSON_EQUIP_PATTERN = new RegExp(
  `\\b(?:i|we)(?:'ll|'d|'m|\\s+will|\\s+would|\\s+am|\\s+are|\\s+going\\s+to|\\s+want\\s+to)?\\s*${EQUIP_VERB}\\b`,
  'i',
);
const LET_ME_EQUIP_PATTERN = new RegExp(`\\blet\\s+me\\s+${EQUIP_VERB}\\b`, 'i');
const IMPERATIVE_EQUIP_PATTERN = new RegExp(`^\\s*${EQUIP_VERB}\\b`, 'i');
const ANY_EQUIP_VERB_PATTERN = new RegExp(`\\b${EQUIP_VERB}\\b`, 'i');

const wordStem = (word: string): string =>
  word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word;

interface ClauseToken {
  raw: string;
  stem: string;
  start: number;
}

const tokenizeClause = (clause: string): ClauseToken[] => {
  const tokens: ClauseToken[] = [];
  for (const match of clause.toLowerCase().matchAll(/[a-z0-9']+/g)) {
    tokens.push({ raw: match[0], stem: wordStem(match[0]), start: match.index });
  }
  return tokens;
};

/**
 * The last token index of the governed equip verb, or -1 when no equip
 * verb in the clause is the player's own act. The verb span comes from
 * the governance match itself, so the object gate below measures from
 * the verb that actually governs.
 */
const governedVerbEndToken = (
  clause: string,
  tokens: readonly ClauseToken[],
  actorWords: ReadonlySet<string>,
): number => {
  const endTokenOf = (match: RegExpExecArray): number => {
    const endChar = match.index + match[0].length;
    let last = -1;
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].start < endChar) last = i;
    }
    return last;
  };
  const firstPerson = FIRST_PERSON_EQUIP_PATTERN.exec(clause);
  if (firstPerson) return endTokenOf(firstPerson);
  const letMe = LET_ME_EQUIP_PATTERN.exec(clause);
  if (letMe) return endTokenOf(letMe);
  const imperative = IMPERATIVE_EQUIP_PATTERN.exec(clause);
  if (imperative) return endTokenOf(imperative);
  const anyVerb = ANY_EQUIP_VERB_PATTERN.exec(clause);
  if (!anyVerb) return -1;
  const verbToken = tokens.findIndex((token) => token.start >= anyVerb.index);
  if (verbToken < 1) return -1;
  // The character's name governs only as the verb's immediate subject
  // (one adverb may intervene: "Sera quickly draws…").
  if (actorWords.has(tokens[verbToken - 1].stem)) return endTokenOf(anyVerb);
  if (
    verbToken >= 2 &&
    tokens[verbToken - 1].raw.endsWith('ly') &&
    actorWords.has(tokens[verbToken - 2].stem)
  ) {
    return endTokenOf(anyVerb);
  }
  return -1;
};

export function detectDeclaredEquip(
  playerInput: string,
  candidates: readonly EquipCandidate[],
  actorNames: readonly string[] = [],
): DeclaredEquip | null {
  if (typeof playerInput !== 'string' || !playerInput.trim() || candidates.length === 0) {
    return null;
  }
  const input = playerInput.replace(/[’‘]/g, "'");
  const actorWords = new Set(actorNames.flatMap((name) => words(name).map(wordStem)));
  const prepared = candidates.map((candidate) => {
    const nameWords = words(candidate.name).map(wordStem);
    return {
      candidate,
      nameWords,
      headWord: nameWords.reduce((a, b) => (b.length > a.length ? b : a), ''),
    };
  });
  const headWords = new Set(prepared.map(({ headWord }) => headWord).filter(Boolean));
  // Sentence-wise, terminators kept, like detectDeclaredSecondWind: a
  // question sentence declares nothing.
  const sentences = input.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
  for (const sentence of sentences) {
    if (sentence.trimEnd().endsWith('?')) continue;
    for (const rawClause of splitIntoClauses(sentence)) {
      const clause = rawClause.trim();
      if (!clause) continue;
      if (DECLARATION_BLOCK_PATTERN.test(clause)) continue;
      const tokens = tokenizeClause(clause);
      const verbEnd = governedVerbEndToken(clause, tokens, actorWords);
      if (verbEnd < 0) continue;
      const clauseStems = new Set(tokens.map((token) => token.stem));
      let best: DeclaredEquip | null = null;
      let bestScore = 0;
      for (const { candidate, nameWords, headWord } of prepared) {
        if (!headWord) continue;
        // The weapon must be the verb's OBJECT, not scenery or the
        // instrument of another act: its head word is the first one
        // after the verb, within a few words, with no "with" (the
        // instrument marker) and no other weapon's head in between —
        // "I take out the goblin with my shortbow" and "I draw a map …
        // with my shortbow beside me" declare no equip.
        const headIdx = tokens.findIndex((token, idx) => idx > verbEnd && token.stem === headWord);
        if (headIdx < 0) continue;
        const gap = tokens.slice(verbEnd + 1, headIdx);
        if (gap.length > 4) continue;
        if (gap.some((token) => token.raw === 'with')) continue;
        if (gap.some((token) => token.stem !== headWord && headWords.has(token.stem))) {
          continue;
        }
        const score = nameWords.filter((word) => clauseStems.has(word)).length;
        if (score > bestScore) {
          bestScore = score;
          best = { name: candidate.name, carried: candidate.carried };
        }
      }
      if (best) return best;
    }
  }
  return null;
}
