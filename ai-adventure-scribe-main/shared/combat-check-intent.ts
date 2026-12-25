/**
 * Typed intent for the mid-combat checks of #2420, and the verbs that produce one.
 *
 * This is the translation step the issue names: a player who types "shove the goblin", "grapple
 * it", "hide behind the pillar" or "talk it down" mid-fight used to get narration with no roll
 * and no engine state. `detectCombatCheck` turns those sentences into a typed intent the engine
 * can resolve, and returns a REASON CODE for the ones it cannot — so an unrecognised check is
 * counted, not silently dropped.
 */

/** What the engine was asked to do, independent of how the player phrased it. */
export type CombatCheckIntentKind = 'shove' | 'grapple' | 'escape' | 'hide' | 'parley';

/**
 * The clauses that mean each check. Deliberately small and clause-head-anchored, like the
 * attack vocabulary in `combat-intent-prefilter`: the verb must lead the clause so "I do not
 * want to shove it" and "should I shove him?" never become actions.
 */
const CHECK_VERBS: Record<CombatCheckIntentKind, readonly string[]> = {
  // The last five need the creature as their object (`OBJECT_VERBS`): "I knock on the door" is not one.
  shove: [
    'shove',
    'push',
    'barge',
    'ram',
    'shoulder',
    'knock',
    'trip',
    'bull rush',
    'bull-rush',
    'bullrush',
  ],
  grapple: ['grapple', 'grab', 'seize', 'wrestle', 'tackle'],
  // An escape is only the grapple: "escape" alone could as well be fleeing the room.
  escape: [
    'break free',
    'break the grapple',
    'escape the grapple',
    'escape the hold',
    'escape from the grapple',
    'wriggle free',
    'squirm free',
    'struggle free',
    'pull free',
    'twist free',
  ],
  hide: ['hide', 'sneak', 'skulk', 'conceal', 'take cover'],
  parley: ['persuade', 'intimidate', 'talk down', 'talk it down', 'reason with', 'appeal to'],
};

/** Which of the two Charisma skills a parley phrase asks for. Intimidation is its own verb. */
const PARLEY_SKILL_HINT: ReadonlyArray<[RegExp, 'persuade' | 'intimidate']> = [
  [/intimidat|threaten|scare|menac/, 'intimidate'],
  [/persuad|reason|appeal|plead|convince/, 'persuade'],
];

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Longest phrases first so "talk it down" wins over a bare "talk". */
const checkVerbPattern = new RegExp(
  `^(?:${[...Object.values(CHECK_VERBS).flat()]
    .sort((left, right) => right.length - left.length)
    .map((verb) => escapeRegExp(verb))
    .join('|')})\\b`,
  'i',
);

/**
 * A mid-combat sentence that looks like an ability check the engine does not run.
 *
 * The point is the log: "I try to convince the guard to stand down" reaches a DM that cannot
 * adjudicate it, and without this the turn vanishes with nothing to grep for.
 */
const UNOWNED_CHECK_PATTERN =
  /\b(?:persuad|intimidat|convince|reason with|appeal to|talk (?:it|him|her|them) down|bargain|negotiate|plead|coax|charm|seduce|bluff|feint|disguise)\b/i;

/** A typed mid-combat check, resolved against the roster. */
export interface CombatCheckIntent {
  kind: CombatCheckIntentKind;
  /** The clause's verb as the player wrote it, for the log line and the engine label. */
  verb: string;
  /** For a parley, which Charisma skill the phrasing asked for. Absent for the other three. */
  parleySkill?: 'persuade' | 'intimidate';
  /**
   * The creature the player named, resolved against the roster. Absent for a hide or an escape, which
   * targets no one — it is measured against the room's highest passive Perception.
   */
  targetName?: string;
  /** For a shove, `push` when the words move the creature. Absent: the engine knocks it prone. */
  shoveOutcome?: 'push';
}

/**
 * Why a mid-combat check produced no intent.
 *
 * `unrecognised_check` is the no-silent-drop case: the sentence named a check the engine has no
 * owner for, and it is logged so the vocabulary can be widened from evidence. The rest say
 * which guard declined, which is what makes a refused parse distinguishable from a turn that
 * was never a check at all.
 */
export type CombatCheckRejectionReason =
  | 'not_a_check'
  | 'hypothetical'
  | 'unrecognised_check'
  | 'no_target_actor';

export interface CombatCheckDetection {
  intent?: CombatCheckIntent;
  reason?: CombatCheckRejectionReason;
  /** The clause that was examined, for the log line. */
  clause: string;
}

interface CheckActor {
  name: string;
}

/** "Can I shove him?", "what if I grapple the ogre" — asking is not doing. */
const HYPOTHETICAL_CHECK =
  /\b(?:can|could|should|may|might|would|do|dare)\s+(?:i|we)\b|\bwhat\s+if\b/i;

/**
 * Quotes are the player or an NPC talking, not the player declaring an action.
 *
 * A straight apostrophe is deliberately NOT a quote mark: it is far more often the apostrophe in
 * a contraction ("I'll shove the goblin"), and treating it as one silently dropped the most
 * common way a player writes an intention.
 */
const isQuoted = (clause: string): boolean => /["“”]/.test(clause);

const stripLeadingPlayerIntent = (clause: string): string =>
  clause
    .trim()
    .replace(/^(?:and|then|also|ok|okay|so|now)\b[, ]*/i, '')
    .replace(/^(?:i|we)\s+/i, '')
    .replace(/^(?:try to|attempt to|attempt|want to|wanna|need to|decide to|choose to)\s+/i, '')
    .replace(/^(?:quickly|slowly|hard|forcefully|carefully|now|then)\s+/i, '')
    // Contractions first: "I'll shove" is `i` + `'ll`, not the bare `will` below.
    .replace(/^(?:i|we)['’](?:ll|m|d|ve)\s+/i, '')
    .replace(/^(?:will|would|can|could|should|shall|am|are)\s+/i, '')
    .trim();

/** Split on sentence ends, semicolons and commas — the same clause boundaries attacks use. */
const splitClauses = (input: string): string[] =>
  input
    .split(/(?<=[.!?;])|[,]/)
    .map((clause) =>
      clause
        .trim()
        .replace(/[.!?;,]+$/, '')
        .trim(),
    )
    .filter(Boolean);

/**
 * The creature a clause names, matched against the roster.
 *
 * Reuses the same containment rule the attack gate uses: a roster name whose words all appear
 * in the target phrase. Deliberately not a pronoun resolver — "shove it" with several hostiles
 * on the board is genuinely ambiguous, and the caller is better off not resolving than resolving
 * to the wrong goblin.
 */
function matchTarget(clause: string, actors: readonly CheckActor[]): string | undefined {
  const words = clause
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const wordSet = new Set(words);
  let best: { name: string; length: number } | undefined;
  for (const actor of actors) {
    const nameWords = actor.name
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    if (!nameWords.length) continue;
    const matched = nameWords.filter((word) => wordSet.has(word)).length;
    if (matched === nameWords.length && (!best || nameWords.length > best.length)) {
      best = { name: actor.name, length: nameWords.length };
    }
  }
  return best?.name;
}

const parleySkillFor = (clause: string): 'persuade' | 'intimidate' =>
  PARLEY_SKILL_HINT.find(([pattern]) => pattern.test(clause))?.[1] ?? 'persuade';

/** "Knock it down", "push it over", "off its feet": the player wants the creature on the ground. */
const TO_THE_GROUND =
  /\b(?:prone|trip(?:ping)?\s+\w+|down(?!\s+(?:the|an?|into|towards?|off|from|through|over)\b)|over(?!\s+(?:the|an?|there|to)\b)|falls?\s*$|off\s+(?:of\s+)?(?:its|his|her|their)\s+feet|(?:to|on|onto|into)\s+(?:the\s+(?:ground|floor|dirt|mud)|(?:its|his|her|their)\s+(?:back|knees|rear)))\b/i;
/** "Back", "away", "off the ledge", "into the wall": the player wants the creature to move. */
const TO_ANOTHER_PLACE =
  /\b(?:(?<!\b(?:my|your|the|its|his|their)\s)back(?:wards?)?|away|aside|off|out|into|towards?|through|across|against|forwards?|from|down|over|(?:5|five)\s*(?:-\s*)?(?:feet|foot|ft))\b/i;
/** Verbs that are a shove only with the creature as their object. */
const OBJECT_VERBS = /^(?:knock|trip|bull[ -]?rush)$/i;
/** "Knock her sword away": the object is a thing of hers. "Knock her down" is not. */
const HER_THING =
  /^\s*her\s+(?!(?:down|over|back(?:wards?)?|away|aside|out|up|off|prone|flat|hard|into|onto|on|to|towards?|through|against|across|from|with|by|using|and|then|before|while|as)\b)\w/i;
/** A strike in the words before: "I stab the goblin, knock it down" is one attack. */
const STRIKES =
  /^(?:attack|hit|strike|stab|slash|slice|cut|chop|hack|swing|smash|bash|smite|shoot|punch|kick|slap|elbow|headbutt)\b/i;
/** "Knock it out", "knock it off!", "knock it down with my sword": other things than a shove. */
const OTHER_KNOCK =
  /\b(?:out|unconscious|senseless|cold)\s*$|\boff\s*$|\bwith\s+(?:my|the|an?)\s+(?!(?:\w+\s+)?(?:shield|shoulder|body|weight|elbow|hands?|foot|feet|leg|legs|hip|boot|staff|charge)\b)/i;
/** What the shove does to the creature: "knocking it prone", "send him back", "sending it". */
const DOES_TO_IT =
  /^(?:to\s+|i\s+|we\s+|try(?:ing)?\s+to\s+|hoping\s+to\s+)*(?:knock|send|driv|throw|forc|toppl|drop|push|shov|put|mak|leav|hurl|launch|fling|trip|lay|bring|mov|slam|shoulder|ram)\w*\s+/i;

/** Whether the text starts with the creature: "it", "the goblin", "Goblin 1". */
function startsWithTarget(text: string, targetName: string): boolean {
  const word = /^(?:the\s+|that\s+|this\s+|an?\s+)?([\w'-]+)/i.exec(text.trim())?.[1].toLowerCase();
  if (!word) return false;
  return (
    PRONOUN_TARGETS.has(word) ||
    targetName
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .some((part) => part.length > 1 && part !== 'the' && part === word)
  );
}

/** The rest of the sentence that starts with this clause. */
function sentenceFrom(playerInput: string, clause: string): string {
  const start = playerInput.indexOf(clause);
  return playerInput.slice(start).split(/[.!?;]/)[0];
}

/**
 * SRD 5.1: a shove knocks the target prone or pushes it 5 feet, and the player chooses (#2236).
 * The words are the choice, also after the shove: "I push the goblin, knocking it prone". What the
 * hero does next ("and step back") is not. "I shove the goblin" chooses nothing and stays with the
 * engine's prone.
 */
function pushesAway(sentence: string, verb: string, targetName: string): boolean {
  const [first, ...rest] = sentence.split(/,|\b(?:and|then|but|so(?:\s+that)?|while|as|until)\b/i);
  // "Knock down the goblin" is "knock it down", and "barge into the goblin" names no place.
  if (new RegExp(`\\b${verb}\\s+(?:down|over)\\b`, 'i').test(first)) return false;
  const shove = first.replace(new RegExp(`\\b(${verb})\\s+into\\b`, 'i'), '$1');
  const told = [
    shove,
    ...rest
      .map((part) => part.trim())
      .filter((part) => {
        const act = DOES_TO_IT.exec(part);
        return startsWithTarget(act ? part.slice(act[0].length) : part, targetName);
      }),
  ];
  if (told.some((part) => TO_THE_GROUND.test(part.trim()))) return false;
  if (/^trip$/i.test(verb)) return false;
  return /^(?:push|bull[ -]?rush)$/i.test(verb) || told.some((part) => TO_ANOTHER_PLACE.test(part));
}

/** "shove IT", "talk IT down" — the pronoun the issue's own examples use. */
const PRONOUN_TARGETS = new Set(['it', 'him', 'her', 'them', 'that', 'this']);

/**
 * The creature a check clause targets: the name it names, or an unambiguous pronoun.
 *
 * A pronoun resolves ONLY when the roster has a single candidate, which is the same rule the
 * attack gate uses (`combat-intent-gate.ts`). With two goblins on the board "grapple it" is
 * genuinely ambiguous, and guessing would shove the wrong one — so the caller is told
 * `no_target_actor` and the turn falls through to be asked, not silently resolved.
 */
function matchCheckTarget(clause: string, actors: readonly CheckActor[]): string | undefined {
  const named = matchTarget(clause, actors);
  if (named) return named;
  const words = clause
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const pronouns = words.filter((word) => PRONOUN_TARGETS.has(word));
  if (!pronouns.length || actors.length !== 1) return undefined;
  return actors[0].name;
}

/**
 * Translate one mid-combat player message into a typed check intent.
 *
 * Returns the first clause that names a check the engine owns. A clause that names a check the
 * engine does NOT own comes back with `reason: 'unrecognised_check'` so the caller can log it;
 * a clause that is not a check at all comes back with `reason: 'not_a_check'`, which is the
 * ordinary path for ordinary conversation.
 */
export function detectCombatCheck(
  playerInput: string,
  actors: readonly CheckActor[] = [],
): CombatCheckDetection {
  if (typeof playerInput !== 'string' || !playerInput.trim()) {
    return { reason: 'not_a_check', clause: '' };
  }

  let unowned: string | null = null;
  let struck = false;
  for (const rawClause of splitClauses(playerInput)) {
    if (isQuoted(rawClause)) continue;
    if (HYPOTHETICAL_CHECK.test(rawClause)) continue;

    const clause = stripLeadingPlayerIntent(rawClause);
    struck ||= STRIKES.test(clause);
    const verbMatch = checkVerbPattern.exec(clause);
    if (verbMatch) {
      const verb = verbMatch[0].toLowerCase();
      const kind = (Object.keys(CHECK_VERBS) as CombatCheckIntentKind[]).find((candidate) =>
        CHECK_VERBS[candidate].some((word) => word.toLowerCase() === verb),
      );
      if (!kind) continue;
      if (OBJECT_VERBS.test(verb)) {
        const words = clause.slice(verb.length);
        const isKnock = /^knock$/i.test(verb);
        // "Knock down the goblin" is read as "knock the goblin down". "Trip over it" stays as it is:
        // there the hero falls.
        const object = isKnock
          ? words.replace(/^\s*(down|over|back|away|aside)\s+(.+)$/i, '$2 $1')
          : words.replace(/^\s*up\s+/i, '');
        const named = matchCheckTarget(clause, actors);
        const placed = TO_THE_GROUND.test(object) || TO_ANOTHER_PLACE.test(object);
        // "I knock on the door", "I trip over the root", "I knock the goblin's sword away".
        if (/^\s*(?:the\s+)?[\w -]{1,60}['’]s\b/i.test(object)) continue;
        if (struck || HER_THING.test(object)) continue;
        if (!startsWithTarget(object, named ?? '')) continue;
        if (isKnock && (!placed || OTHER_KNOCK.test(object))) continue;
      }
      // A hide is measured against whoever is searching, and an escape against whoever holds the
      // actor, so neither names a target of its own.
      const needsTarget = kind !== 'hide' && kind !== 'escape';
      const targetName = needsTarget ? matchCheckTarget(clause, actors) : undefined;
      if (needsTarget && !targetName) {
        return { reason: 'no_target_actor', clause: rawClause };
      }
      return {
        intent: {
          kind,
          verb,
          ...(kind === 'parley' ? { parleySkill: parleySkillFor(clause) } : {}),
          ...(targetName ? { targetName } : {}),
          ...(kind === 'shove' &&
          targetName &&
          pushesAway(sentenceFrom(playerInput, rawClause), verb, targetName)
            ? { shoveOutcome: 'push' }
            : {}),
        },
        clause: rawClause,
      };
    }

    // A check the engine has no owner for, remembered so the loop can report it below.
    if (!unowned && UNOWNED_CHECK_PATTERN.test(clause)) unowned = rawClause;
  }

  if (unowned) return { reason: 'unrecognised_check', clause: unowned };
  return { reason: 'not_a_check', clause: '' };
}
