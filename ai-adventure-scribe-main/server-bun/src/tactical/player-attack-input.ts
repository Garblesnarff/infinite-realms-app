import { findPlayerCombatSpellInText } from '../data/spellData.js';

/**
 * Reads what the PLAYER said they will do this turn (#2641).
 *
 * The prose floor used to read the DM's narration, and the narration of the monsters' turn is full
 * of attack language that is not the player's: run D9 got an attack prompt, for a weapon the
 * player never named, on "I hold my position". With player input present the floor reads only the
 * input, and this is the reader: it cuts out what the player refused, and says whether what is left
 * is a swing or a cast by the player. The text it returns for target, weapon and spell is the
 * declaring clauses only, so a refused creature, weapon or spell is never read.
 */

/**
 * Weapons a player names, shared with the narration reader. The names written as two words come
 * first, so "light crossbow" is not read as "crossbow" (#2236).
 */
export const WEAPON_NOUN =
  '(?:long|short|great)[ -]sword|(?:long|short)[ -]bow|(?:battle|great|hand)[ -]axe|war[ -]hammer|quarter[ -]staff|(?:light|heavy|hand)[ -]crossbow|war[ -]pick|morning[ -]star|great[ -]club|' +
  'battleaxe|greatclub|morningstar|trident|sickle|blade|sword|longsword|shortsword|greatsword|rapier|scimitar|dagger|axe|greataxe|handaxe|mace|hammer|warhammer|maul|spear|glaive|halberd|pike|quarterstaff|staff|club|flail|whip|bow|longbow|shortbow|crossbow|sling|javelin|dart|bolt|arrow|fangs?|talons?|claws?|mandibles?|pincers?|stinger|weapon';

/**
 * A strike with the body, shared with the narration reader and the roll-request reader. "Elbow" and
 * "knee" count as verbs only: "I stab its knee with my dagger" is a dagger.
 */
export const UNARMED_INTENT =
  /\b(?:punch(?:es|ing|ed)?|kick(?:s|ing|ed)?|fists?|head-?butt(?:s|ing|ed)?|elbow(?:ing|ed)|knee(?:ing|d)|i\s+(?:\w+ly\s+)?(?:elbow|knee)|unarmed(?:\s+strike)?)\b/i;

/** The readers go through the text many times, so they get the end of a very long message (#2253). */
const MAX_TYPED_LENGTH = 2000;
export function endOfMessage(playerInput: string): string {
  if (playerInput.length <= MAX_TYPED_LENGTH) return playerInput;
  const end = playerInput.slice(-MAX_TYPED_LENGTH);
  // From the start of a sentence, or else of a word.
  return end.replace(/^[^.!?\n]*[.!?\n]+\s*(?=\S)|^\S*\s+/, '');
}

/** Where one thing the player says ends and the next begins (a refusal's span ends here too). */
const HARD_BREAK = String.raw`[,.;!?|]`;
const SPAN_END = String.raw`(?=${HARD_BREAK}|\s+(?:but|then|and)\b|$)`;
const REST_OF_CLAUSE = String.raw`[^,.;!?|]*?`;

/**
 * What the player will NOT do, or only might do, or is stopping: the marker and the rest of its
 * clause. A refusal removes its own words and nothing else, so "I attack the zombie without
 * mercy", "the zombie that isn't moving" and "no fear" keep their attack, and a name with "and" in
 * it is not cut.
 */
const REFUSED_SPAN = new RegExp(
  [
    String.raw`\b(?:do(?:es)?\s+not|don't|won't|will\s+not|can't|cannot|can\s+not|couldn't|shouldn't|wouldn't|never|refus\w+\s+to|declin\w+\s+to|rather\s+not|(?:decid\w+|choos\w+|chose|try\w*|tried)\s+not\s+to|not\s+(?:to|going\s+to)|decid\w+\s+against|refrain\w*|stop(?:s|ped|ping)?|hold(?:s|ing)?\s+off|hesitat\w+|afraid|keep(?:s|ing)?\s+from|avoid\w*|unable|might|could|should|may|ready\s+an?)\b${REST_OF_CLAUSE}${SPAN_END}`,
    String.raw`\bnot\s+(?:attack|strik|fight|swing|shoot|hit|cast)\w*${REST_OF_CLAUSE}${SPAN_END}`,
    String.raw`\bnot\s+(?:the|a|an|that|this|those|these|him|her|it|them)\b${REST_OF_CLAUSE}${SPAN_END}`,
    String.raw`\bno\s+(?:\w+\s+)?(?:attack|strike|offensive|combat|violence|fight)\w*`,
    String.raw`\b(?:attack|strike|hit|fight)\w*\s+(?:nobody|no\s+one|nothing)\b`,
    String.raw`\bwithout\s+\w+`,
  ].join('|'),
  'gi',
);

/** An "if" is a plan for later, not this turn's swing. */
const CONDITIONAL = /\b(?:if|unless)\b/i;

/** Verbs that mean "strike" whatever else is in the clause. Base and inflected forms. */
const STRONG_VERB = String.raw`(?:attack(?:s|ed|ing)?|strik(?:e|es|ing)|struck|stab(?:s|bed|bing)?|slash(?:es|ed|ing)?|swing(?:s|ing)?|swung|smit(?:e|es|ing)|smote|slay(?:s|ing)?|kill(?:s|ed|ing)?|cleav(?:e|es|ing)|hack(?:s|ed|ing)?|bash(?:es|ed|ing)?|slic(?:e|es|ing)|maul(?:s|ed|ing)?|pounc(?:e|es|ing)|punch(?:es|ed|ing)?|kick(?:s|ed|ing)?|head-?butt(?:s|ed|ing)?|impal(?:e|es|ed|ing)|skewer(?:s|ed|ing)?|jab(?:s|bed|bing)?|(?:elbow|knee)(?:s|ed|d|ing)?\s+(?:it|him|her|them)|thrust(?:s|ing)?|hit(?:s|ting)?|smash(?:es|ed|ing)?|bit(?:e|es|ing)|lash(?:es|ed|ing)?\s+out|slam(?:s|med|ming)?\s+into|go(?:es)?\s+for|finish(?:es|ing)?\s+(?:it|him|her|them)(?:\s+off)?|(?:driv(?:e|es|ing)|plung(?:e|es|ing)|sink(?:s|ing)|bring(?:s|ing)?)\s+(?:\S+\s+){0,3}(?:into|down)|us(?:e|es|ing)\s+(?:my|the|a)\s+(?:\S+\s+){0,2}?(?:${WEAPON_NOUN})\s+(?:on|against|at))`;

/**
 * Verbs that are a strike only when they have an object that can be struck. Melee-ish ones need a
 * creature or a weapon ("I charge the roach", not "I charge toward the stairs"); ranged-ish ones
 * need a weapon or a thing that is not a glance or a rope.
 */
const MELEE_CONTEXTUAL = String.raw`(?:charg(?:e|es|ing)|rush(?:es|ing)?|lung(?:e|es|ing)|shov(?:e|es|ing)|tackl(?:e|es|ing)|grappl(?:e|es|ing)|fight(?:s|ing)?|elbow(?:s|ed|ing)?|knee(?:s|d|ing)?|slap(?:s|ped|ping)?)`;
const RANGED_CONTEXTUAL = String.raw`(?:throw(?:s|ing)?|threw|hurl(?:s|ing)?|fir(?:e|es|ing)|shoot(?:s|ing)?|shot|launch(?:es|ing)?|loos(?:e|es|ing)|blast(?:s|ing)?|zap(?:s|ped|ping)?)`;

/** The player is the subject, or the clause is an order: "I quickly swing", "Attacking the roach". */
const lead = (verb: string): RegExp =>
  new RegExp(
    String.raw`^(?:(${verb})|(?:\w+\s+){0,2}?(?:i(?:'?(?:m|ll|d|ve))?|we|let'?s)\s+(?!(?:watch|let|help|see|hear|tell|ask|order|command|notice|wait|hope)\b)(?:\S+\s+){0,3}?(${verb}))\b`,
    'i',
  );

const STRONG = lead(STRONG_VERB);
const MELEE = lead(MELEE_CONTEXTUAL);
const RANGED = lead(RANGED_CONTEXTUAL);

/** Whether a clause starts with the player's strike: "attack the wolf", "I shoot it" (#2271). */
export const startsStrike = (clause: string): boolean => wordsAfterStrike(clause) !== null;

/** What stands after the verb of the player's strike, or null when the clause is none (#2253). */
export function wordsAfterStrike(clause: string): string | null {
  const verb = STRONG.exec(clause) ?? MELEE.exec(clause) ?? RANGED.exec(clause);
  return verb ? clause.slice(verb[0].length) : null;
}

/** Dodging, blocking or bracing against an attack is not making one. */
const DEFENSIVE =
  /\b(?:dodg\w*|block\w*|parr\w*|avoid\w*|evad\w*|deflect\w*|brac\w*|duck\w*|flinch\w*|withstand|endure)\b/i;

/** Something is being done TO the player: "I get hit". */
const PASSIVE =
  /\b(?:get|gets|got|getting|am|is|are|was|were|been|being)\s+(?:\w+\s+)?(?:hit|struck|attacked|stabbed|slashed|killed)\b/i;

/** "their attack", "the hit": a noun for what someone else does, not the player's verb. */
const SOMEONE_ELSES =
  /\b(?:their|its|his|her|the|that|this|those|these|incoming)\s+(?:attacks?|strikes?|hits?|blows?)\b/i;

/** "strike a match", "hit the road", "swing the door open": the verb, but not a fight. */
const NOT_A_FIGHT =
  /\b(?:strik\w*|struck|hit\w*|swing\w*|swung|kick\w*|smash\w*|bash\w*)\s+(?:(?:down|open|in)\s+)?(?:a\s+|the\s+|my\s+)?(?:match|pose|deal|bargain|light|chord|road|dirt|deck|brakes|books|hay|sack|ground|door|gate|rope|vine|chandelier|ledge|wall|bell|gong|flint|spark)\b|\b(?:strik\w*|swing\w*|swung|kick\w*)\s+(?:open|across|over|on|from)\b/i;

/** What a ranged verb is thrown or shot that is no attack. */
const NOT_A_PROJECTILE =
  /\b(?:throw\w*|threw|hurl\w*|shoot\w*|shot|fir\w*|launch\w*|loos\w*)\s+(?:a\s+|the\s+|my\s+)?(?:glance|look|stare|smile|wink|coin|rope|kiss|question|torch|flare|signal|up)\b/i;

export interface AttackObjects {
  /** Whether the text names a creature that is hostile to the player on this board. */
  namesHostile: (text: string) => boolean;
  /** Whether the text names a weapon the player holds or an unarmed strike. */
  namesWeapon: (text: string) => boolean;
  /** The fight spells on the hero's sheet, for a spell whose name is an ordinary word (#2271). */
  heldSpells?: readonly string[];
}

export interface PlayerAttackRead {
  /** Whether the player's words declare a swing or a cast. */
  declared: boolean;
  /** The declaring clauses, for reading target, weapon and spell. Empty when nothing declared. */
  source: string;
}

const NOT_DECLARED: PlayerAttackRead = { declared: false, source: '' };

/** Pieces of the input, each with whether it ended in a question mark. */
function clausesOf(input: string): Array<{ text: string; question: boolean }> {
  // "but" and "then" end a clause; "and" does only before a new subject, so names and weapons
  // that contain it ("Sword and Shield Guard") stay whole.
  const marked = input.replace(
    /\s+(?:but|then)\b|\s+and(?=\s+(?:i|we|i'?m|i'?ll|let'?s)\b)/gi,
    ' |',
  );
  const parts = marked.split(/([,.;!?|]+)/);
  const pieces: Array<{ text: string; question: boolean }> = [];
  for (let index = 0; index < parts.length; index += 2) {
    const text = parts[index]
      .trim()
      .replace(/^(?:and|then|but|so|now|just|also|yes|okay|ok)\b[,\s]*/i, '')
      .trim();
    if (text) pieces.push({ text, question: Boolean(parts[index + 1]?.includes('?')) });
  }
  return pieces;
}

function clauseDeclares(clause: string, objects: AttackObjects): boolean {
  if (findPlayerCombatSpellInText(clause, objects.heldSpells)) return true;
  if (DEFENSIVE.test(clause) || PASSIVE.test(clause)) return false;
  if (STRONG.test(clause) && !SOMEONE_ELSES.test(clause) && !NOT_A_FIGHT.test(clause)) return true;
  if (MELEE.test(clause) && (objects.namesHostile(clause) || objects.namesWeapon(clause))) {
    return !NOT_A_FIGHT.test(clause);
  }
  return (
    RANGED.test(clause) &&
    !NOT_A_PROJECTILE.test(clause) &&
    (objects.namesHostile(clause) || objects.namesWeapon(clause))
  );
}

/**
 * Whether the player's words declare a swing or a cast, and the clauses that do. A combat spell
 * they name; a strike verb with the player as its subject; or a contextual verb with a creature
 * or weapon for an object. A refusal is cut out first, so "I attack the zombie, not the monk" is an
 * attack on the zombie, and "I don't cast Sacred Flame, I swing my sword" is a sword swing.
 * Defensive, movement, passive, conditional and question phrasing ("I dodge their attack", "I
 * throw the rope", "Should I attack?", "If it moves, I attack") is not one.
 */
/** The player's words with a refusal cut out, the same cut `readPlayerAttack` uses. */
export function playerAffirmedText(playerInput: string): string {
  const input = playerInput.replace(/[’‘]/g, "'");
  if (CONDITIONAL.test(input)) return '';
  return input.replace(REFUSED_SPAN, ' | ');
}

/** A weapon the player puts out of their hand is not the one they strike with. */
const PUT_AWAY = new RegExp(
  String.raw`\b(?:drop\w*|sheath\w*|stow\w*|holster\w*|discard\w*|lower\w*|put(?:s|ting)?\s+(?:away|down)|toss\w*\s+aside)\s+my\s+(?:\w+\s+)?(?:${WEAPON_NOUN})\b`,
  'gi',
);

/**
 * The player's own weapon in words that `readPlayerAttack` does not take for a declaration, as in
 * "I draw my longsword and attack the goblin" (#2236). Only "my <weapon>" counts, so a creature's
 * weapon is never read. Two different weapons give null, unless one of them is "with my <weapon>".
 */
export function playerOwnWeapon(playerInput: string): string | null {
  const text = playerAffirmedText(playerInput).replace(PUT_AWAY, ' | ');
  const named = (lead: string): string[] => [
    ...new Set(
      [...text.matchAll(new RegExp(`\\b${lead}my\\s+(?:\\w+\\s+)??(${WEAPON_NOUN})\\b`, 'gi'))]
        .map((match) => match[1].toLowerCase())
        .filter((noun) => noun !== 'weapon'),
    ),
  ];
  const [struckWith, ...others] = named('with\\s+');
  if (struckWith && !others.length) return struckWith;
  const all = named('');
  return all.length === 1 ? all[0] : null;
}

export function readPlayerAttack(playerInput: string, objects: AttackObjects): PlayerAttackRead {
  const affirmed = playerAffirmedText(playerInput);
  if (!affirmed.trim()) return NOT_DECLARED;
  const declaring = clausesOf(affirmed)
    .filter((clause) => !clause.question)
    .map((clause) => clause.text)
    .filter((clause) => clauseDeclares(clause, objects));
  return declaring.length ? { declared: true, source: declaring.join(', ') } : NOT_DECLARED;
}

export const BODY_PART =
  '(?:head|face|eyes?|nose|jaw|mouth|teeth|ears?|skull|neck|throat|shoulders?|arms?|elbows?|hands?|wrists?|fingers?|chest|heart|ribs?|side|flank|back|spine|belly|stomach|gut|guts|groin|hips?|legs?|thighs?|knees?|shins?|ankles?|foot|feet|paws?|wings?|tail|horns?|hide|scales|body|torso|armou?r|helm|helmet|shield)';
const MY_WEAPON = new RegExp(String.raw`\b(?:my|the|an?)\s+(?:\w+\s+)??(?:${WEAPON_NOUN})\b`, 'gi');
const ITS_BODY = new RegExp(
  String.raw`\b(?:its|his|her|their)\s+(?:(?!in\b|on\b|at\b)\w+\s+)?${BODY_PART}\b`,
  'gi',
);
const LINK =
  '(?:at|into|on|in|through|across|down|out|for|from|against|straight|right|back|up|with|and|towards?|again|once|twice|more|hard|\\w+ly)';
/** A strike whose object is the pronoun itself, once the weapon is out of the sentence. */
const STRIKES_PRONOUN = new RegExp(
  String.raw`\b(?:attack|strik|struck|stab|slash|swing|swung|smit|smote|slay|kill|cleav|hack|bash|slic|maul|pounc|punch|kick|head-?butt|impal|skewer|jab|thrust|hit|smash|bit|lash|slam|go|finish|driv|plung|sink|bring|us|charg|rush|lung|shov|tackl|grappl|fight|elbow|knee|slap|throw|threw|hurl|fir|shoot|shot|launch|loos|blast|zap)\w*\s+(?:${LINK}\s+)*(?<!\bwith\s)(?:it|him|her|them)\b`,
  'i',
);
/** Somebody or something else in the sentence, which may be what the pronoun means. */
const SOMETHING_ELSE = [
  new RegExp(
    String.raw`\b(?:the|an?|that|this|these|those|another|my)\s+(?!${BODY_PART}\b)\w+`,
    'i',
  ),
  /\b(?:its|his|their)\b/i,
  // "her" with a noun after it ("her brother"), not the object of the strike.
  new RegExp(
    String.raw`\bher\s+(?!${LINK}\b|then\b|but\b|before\b|while\b|as\b|to\b|over\b)\w+`,
    'i',
  ),
  // A proper name inside a sentence, or one that does something: "Mira screams."
  /[^\s.!?]\s+[A-Z][a-z]+/,
  /(?:^|[.!?]\s+)(?!It\b|He\b|She\b|They\b)[A-Z][a-z]+\s+\w+(?:s|ed)\b/,
];

/**
 * Whether the player strikes a creature they point at without its name, and names nobody else
 * (#2236): "I hit it with my longsword", "I drive my sword into its chest". "I punch Mira in her
 * face" and "I attack the dragon and its rider" are not, also when neither of them is on the board.
 * In doubt it is false, and the player is asked.
 */
export function strikesOnlyAPronoun(playerInput: string): boolean {
  const text = playerInput
    .replace(/[’‘]/g, "'")
    .replace(MY_WEAPON, ' ')
    .replace(ITS_BODY, 'it')
    .replace(/\s+/g, ' ');
  return STRIKES_PRONOUN.test(text) && !SOMETHING_ELSE.some((pattern) => pattern.test(text));
}
