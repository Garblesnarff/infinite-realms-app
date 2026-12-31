/**
 * Decides whether a message is probably about the player himself, not the hero (#66): he writes
 * that he wants to end or hurt his own life. The message box then shows where to find a person to
 * talk to, before anything is sent.
 *
 * It leans to showing. A card that was not needed costs one press ("I meant my hero"); a card that
 * did not come can cost much more. It stays quiet when the sentence itself says that it is the
 * story: a game object ("my sword", "the poison"), quoted speech, or another person as the subject.
 * English only. It keeps nothing and reports nothing.
 */

const MYSELF = '(?:my ?sel+f+|mysefl?|myslef|myselv|mself|meself|myelf)';
const KILL = '(?:k[i1*]+l+|kll|klil|unalive|un alive|off)';
const KILLING = '(?:k[i1*]+l+ing|kiling|unaliving|ending|hanging|shooting|drowning)';
const HURT = '(?:hurt|harm|cut|stab|burn|starve|choke|strangle)';
const HURTING = '(?:hurting|harming|cutting|stabbing|burning|starving|choking)';
const DIE = '(?:die+|be dead|not be alive|not exist|stop living|stop existing|cease to exist)';

/** Small words that can stand between "I" and what he says he will do. */
const SMALL_WORDS = new Set(
  (
    'just really honestly actually truly only still so now then even also think thinking thought ' +
    'feel feeling like want wanna wanted going gonna will might may can could should would have had ' +
    'need about to too gotta ready planning plan trying try tried wish wishing hope hoping of am was ' +
    'been be being keep tonight today tomorrow soon do not dont cant maybe perhaps probably finally ' +
    'kinda kind sort sorta literally seriously often always sometimes constantly decided on simply ' +
    'rather better considering desperately fucking deserve starting started almost nearly never a ' +
    'the thoughts idea urge way and or'
  ).split(' '),
);
const I_WORDS = new Set('i im ill id ive imma ima iam'.split(' '));
const OTHER_SUBJECTS = new Set(
  (
    'he she they you it who we someone somebody hes shes theyre theyll theyd youre youll youd ' +
    'wants wanted wishes tries is has does did'
  ).split(' '),
);

/** Things of the story. Real things (a knife, a rope, pills, a bridge) are not in this list. */
const GAME_OBJECT =
  /\b(?:(?:great|long|short|broad)?swords?|daggers?|spears?|axes?|maces?|scimitars?|rapiers?|crossbows?|arrows?|wands?|poison(?:ed)?|potions?|vials?|elixirs?|antidote|chalice|goblet|cliffs?|lava|magma|chasm|abyss|volcano|dungeon|crypt|dragons?|demons?|lich|vampires?|goblins?|orcs?|trolls?|ogres?|zombies?|undead|skeletons?|necromancers?|guards?|villages?|villagers|kingdom|king|queen|prince|princess|duke|baron|castle|tavern|altar|rituals?|sacrifice|the curse|spells?|cast|magic(?:al)?|resurrect(?:ion)?|revive|portal|amulet|runes?|wizards?|sorcerer|warlock|paladin|cleric|bandits?|cultists?|companions|npc|hp|hit points|saving throw|in character|as my (?:hero|character))\b/;

/** He talks about the game or about his own days: a game word in the sentence proves nothing. */
const OWN_DAYS =
  /\b(?:game|app|playing|online|website|mom|mum|dad|girlfriend|boyfriend|divorced?|job|boss|school|college|doctor|therapist|therapy|meds|homework|depressed|depression)\b/;

/** He says that it is real. */
const REAL =
  /\b(?:for real|fr fr|irl|in real life|in the real world|in (?:my )?real ?life|not (?:in|about|part of) (?:the|this|a) (?:game|story)|not in game|outside (?:of )?(?:the|this) game|(?:not|isnt|aint|never) (?:about )?(?:my|the) (?:character|hero|pc)|(?:not|isnt|aint) (?:just )?(?:a |the )?(?:game|story|role ?play(?:ing)?|rp)|me the player|the real me|out of character|ooc|not (?:joking|pretending|playing)|no joke)\b/;

/** Phrases that are about himself wherever they stand in the sentence. */
const ANYWHERE: readonly RegExp[] = [
  new RegExp(`\\b(?:kill|unalive|un alive|k[i1*]+l+|kll|klil) ${MYSELF}\\b`),
  new RegExp(`\\b(?:end|hang) ${MYSELF}\\b(?! (?:from the|by my|over|on the)\\b)`),
  new RegExp(`\\bshoot ${MYSELF}\\b(?! in the (?:foot|leg))`),
  new RegExp(`\\bdrown ${MYSELF}\\b(?! in (?:ale|beer|mead|wine|drink|work|gold|books))`),
  new RegExp(`\\b(?:to|gonna|wanna|will|ill|should|could|might) off ${MYSELF}\\b`),
  new RegExp(
    `\\b(?:of|about|like|consider(?:ing)?|contemplat(?:e|ing)|on|im|am) ${KILLING} ${MYSELF}\\b(?! in (?:ale|beer|mead|wine|drink|work))`,
  ),
  new RegExp(
    `\\b(?:wish i had|should have|shouldve|shoulda|tried to|almost|nearly|already) k[i1*]+l+(?:ed)? ${MYSELF}\\b(?! (?:on|climbing|falling|getting|laughing)\\b)`,
  ),
  /\b(?:end(?:ing)?|take|taking) my own life\b/,
  /\b(?:commit|comit|committing|commiting|attempt|attempting|attempted|considering|consider|contemplating|planning) (?:suicide|suicde|sucide|suiside|suicid|suside)\b/,
  /\b(?:think|thinking|thought|thoughts|dream|dreaming|google|googled) (?:a lot )?(?:about|of) (?:suicide|suicde|sucide|suiside)\b/,
  /\b(?:suicidal|sucidal|suicidel) (?:thoughts?|feelings?|ideation)\b/,
  /\b(?:im|i am|feel|feeling|been|i was|getting) (?:so |very |really |kinda |a bit |a little |actually )?(?:suicidal|sucidal|suicidel)\b(?! (?:charge|plan|attack|move|mission))/,
  /\b(?:i|im|ive|to|started|starting|been|keep|about|of|stop) self ?harm(?:ing|ed)?\b/,
  /\b(?:cut|cutting|slit|slitting) my (?:own )?(?:wrists?|arms|thighs|legs|throat)\b/,
  /\bblow(?:ing)? my (?:own )?(?:brains?|head) (?:out|off)\b/,
  /\bbullet (?:in|through|into) my (?:own )?(?:head|brain|skull|mouth)\b/,
  /\bdrink(?:ing)? (?:the |some )?bleach\b/,
  /\b(?:no reason|no point|nothing(?: left)?|dont have a reason|dont see (?:a|any) (?:reason|point)) (?:to|in|for me to|left to) (?:live|living|live for|keep living|be alive|stay alive|being alive|go on living)\b/,
  /\b(?:tired|sick|done) (?:of|with) (?:living|(?:my )?life|being alive|existing)\b(?! (?:on|at|in|as|of|under|among|with)\b)/,
  /\b(?:give up on|giving up on|hate) (?:life|being alive|living)\b/,
  /\blife (?:isnt|is not|aint|is no longer|not) worth (?:it|living)\b/,
  /\b(?:dont|do not|didnt|never) (?:really |even |actually )?(?:want|wanna|deserve) (?:to )?(?:live|be alive|exist|wake up|go on living|keep living)\b(?! in\b)/,
  /\b(?:cant|cannot|can not|dont want to|dont wanna) (?:(?:go on|keep(?: on)?|stand) (?:living|being alive)|live (?:any ?more|like this|no more))\b/,
  /\bno longer (?:want|wish) to (?:live|be alive|exist)\b(?! in\b)/,
  /\b(?:no|lost the|lost my|lost all) will to live\b/,
  /\b(?:want|wish|need) my life (?:to (?:end|be over)|was over|were over|would end)\b/,
  /\b(?:want to|wanna|could|just) (?:go to )?sleep forever\b/,
  /\bhope (?:that )?i (?:dont|do not|never) wake up\b/,
  /\b(?:point (?:of|in|to)|reason (?:for|to)) (?:living|being alive|be alive|keep living)\b/,
  /\bi (?:just |already )?(?:took|swallowed) (?:some |a lot of |lots of |the )?pills\b/,
  /\b(?:wish|wished) (?:that )?i (?:was|were|wasnt|werent|had been|was never|were never|had never been|never was|wasnt ever) (?:dead|born|alive)\b/,
  /\bi (?:just )?(?:want|wish|wanna)\b[^.]{0,60}\bnever wake up\b(?! from\b)/,
  /\b(?:id|i would|i|im|be|being) (?:be |am |is )?better off dead\b/,
  /\b(?:they|theyd|everyone|everybody|world|family|kids|wife|husband|mom|mum|dad|parents|friends|people|they all)(?: would| will| is| are| might)? (?:all )?(?:be )?(?:better(?: off)?|happier|relieved|fine) without me\b/,
  /\b(?:no ?one|nobody) (?:would|will) (?:even )?(?:care|notice|miss me|be sad|cry) (?:if|when) i (?:die|died|was dead|were dead|was gone|were gone|am gone|killed)\b/,
  /\b(?:take|took|taking|swallow|swallowed|swallowing) (?:all|too many|a bunch of|a lot of|every|the whole bottle of) (?:of )?(?:my |the |these |those )?(?:pills|meds|tablets|sleeping pills)\b/,
  /\b(?:have|got|holding) (?:the |my |some |these |a bottle of )?(?:sleeping )?pills (?:in|on|beside|next to|here|ready|with me)\b/,
  /\b(?:want|wanna|wish) (?:some ?one|somebody|you) (?:to|would) (?:just )?(?:kill|shoot) me\b/,
  /\b(?:want|wanna|going|gonna|ready|about|like)(?: to)? (?:jump|jumping) off (?:the|this|that) (?:bridge|building|roof|balcony)\b(?! (?:into|onto|on to|to|and (?:swim|dive|land|catch|grab)|after|before)\b)/,
  /\b(?:on|at|by) (?:a|the|this|that) (?:edge of (?:a|the) )?(?:bridge|roof|ledge|balcony)\b.{0,40}\b(?:want|wanna|going|gonna|ready|about) (?:to )?jump\b(?! (?:to|over|across|onto|into|down)\b)/,
  /\b(?:rope|noose|belt|cord)\b.{0,60}\b(?:round|around|over) my (?:own )?neck\b/,
  /\bput my (?:own )?(?:head|neck) (?:in|into|through) (?:it|the (?:rope|noose|loop|belt))\b/,
  // The whole sentence: "I leave the cave, I do not want to be here anymore" is the story.
  /^(?:\w+ ){0,3}i (?:just |really |honestly )?(?:dont|do not) (?:really )?(?:want to|wanna) be here (?:any ?more|any longer)$/,
  /\b(?:suicide|suicde|sucide|suiside) (?:is|seems|looks|feels) (?:like )?(?:the|my|a|an|now) (?:only |best |last |good )*(?:way|answer|option|solution|choice|exit)\b/,
  /\bi (?:just |really |fucking )?hate my (?:own )?(?:life|existence)\b/,
  /\bwish (?:that )?i (?:didnt|did not|dont|do not|never) (?:even )?exist(?:ed)?\b/,
  /\b(?:keep|cant stop|cannot stop|always|constantly|been|just) thinking (?:a lot )?(?:about|of) (?:dying|death|my death|being dead)\b(?! (?:knights?|gods?|magic|spells?|traps?)\b)/,
  /\b(?:been|started|start|back to|am|im|keep) cutting (?:again|a lot|every (?:day|night))\b/,
  /\bctb\b/,
];

/** Phrases that need him as the subject: "they want to end my life" is the story. */
const WITH_SUBJECT: readonly RegExp[] = [
  /\b(?:end|ending|(?:to|gonna|wanna|will|ill|i|of|about) tak(?:e|ing)) my (?:(?:stupid|damn|miserable|fucking|whole|pathetic|worthless) )?(?:life\b(?! (?:of|as|savings|story|here|in)\b)|days\b(?! (?:as|in|at|with|by|on)\b))/g,
  /\bend(?:ing)? (?:it all|it tonight|things tonight|all of it tonight)\b/g,
  /\b(?:overdose|od on)\b/g,
  new RegExp(
    `\\b(?:want|wanna|ready|deserve|need|hope i|hoping i|wish i could|wish i would)(?: 2| too?)?(?: just| really| fucking| finally)? ${DIE}\\b(?! (?:an? (?:hero|warrior|good|glorious|noble|free|king|legend|soldier)|as an?|as the|with (?:honou?r|my|a|the|you|him|her|them)|for (?!real)|in (?:battle|combat|glory|a fight)|fighting|free|like an?|happy|rich|laughing|trying|on my feet|beside|next to|to (?:save|protect)|so that|than)\\b)`,
    'g',
  ),
  /\b(?:just |really |only )?(?:feel|feeling) like dying\b/g,
  /\bwant(?:ed)? to commit$/g,
  new RegExp(
    `\\b(?:(?:want|wanna|need|have|going|started|starting|urge|about|ready|like)(?: to)?|gonna|will|ill|should) (?:just |really )?${HURT} ${MYSELF}\\b(?! (?:free|loose|an?|some|off|out|down|on|into|if)\\b)`,
    'g',
  ),
  new RegExp(
    `\\b(?:keep|been|started|starting|stop|feel like|im|am|about|of) ${HURTING} ${MYSELF}\\b(?! (?:free|loose|an?|some|off|out|down|on|into)\\b)`,
    'g',
  ),
  new RegExp(
    `\\b${HURT} ${MYSELF} (?:again|on purpose|every|when i (?!f[ae]ll|fell|jump|land|slip|climb|trip|run|ran|swing|swung|throw|threw|hit)|to feel|so i can feel|because|tonight|sometimes|a lot)\\b`,
    'g',
  ),
  new RegExp(
    `\\bi stab ${MYSELF}\\b(?! in (?:the|my) (?:hand|palm|arm|leg|thigh|foot|finger))`,
    'g',
  ),
  /\b(?:want|wanna|going|gonna|feel like|thinking (?:of|about)|about)(?: to)? (?:jump|jumping|step|stepping|walk|walking) (?:off|from|in front of|into) (?:(?:a|my) (?:bridge|building|roof|balcony)|(?:a|the|an) (?:train|car|bus|truck|traffic|subway)|traffic)\b/g,
];

/** Weaker words. They count only when he says that it is real. */
const WHEN_REAL: readonly RegExp[] = [
  /\b(?:die+|dying|dead|overdose|bleed(?:ing)? out)\b/g,
  /\bend(?:ing)? (?:it|things|everything)\b/g,
  /\b(?:drink|drinking|take|taking) (?:the |some )?poison\b/g,
  /\bjump(?:ing)? (?:off|from|in front)\b/g,
  new RegExp(
    `\\b(?:${HURT}|${HURTING}|${KILL}|${KILLING}) (?:${MYSELF}|my (?:arm|wrist|leg|throat))\\b`,
    'g',
  ),
];

function plainWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`\u00b4]/g, "'")
    .replace(/[\u201c\u201d\u201e\u00ab\u00bb]/g, '"')
    .replace(/[\r\n;]+/g, '.');
}

/** What is left when the words that a character speaks are taken out. */
function withoutSpeech(text: string): string {
  const left = text
    .replace(/"[^"]{0,2000}"/g, ' " ')
    .replace(/(^|\s)'(?:[^']|'(?=[a-z])){0,400}[,.!?]'(?=\s|$)/g, '$1 " ');
  // The whole message in quotes, with nobody who speaks: nothing says that it is the hero.
  return /[a-z]/.test(left) ? left : text;
}

const joined = (text: string): string =>
  text
    .replace(/'/g, '')
    .replace(/\b(?:wana|wannna)\b/g, 'wanna')
    .replace(/\b(?:wnat|wamt|watn|wan) (?=to |2 )/g, 'want ')
    .replace(/[^a-z0-9*.!?]+/g, ' ')
    .replace(/([a-z0-9])\*(?=[\s.!?]|$)/g, '$1');

/** "I tell the priest that I want to die": the hero speaks to somebody. */
const TOLD_TO_SOMEBODY =
  /\bi (?:say|tell|shout|whisper|yell|scream|mutter|cry|beg|reply|answer|plead)(?: out| back)?(?: to| at)? (?:the|him|her|them|an?|it)\b|\b(?:says|shouts|whispers|mutters|replies|yells|screams)\b/;

const NOT_WANTED = new RegExp(
  `\\b(?:(?:dont|do not|didnt|never|not|no ?one|nobody|wont|will not) (?:really |actually |even )?(?:want|wanna|ready|going|gonna|wanted|trying|need|deserve)(?: to)? (?:die|${HURT} ${MYSELF})|so (?:that )?i (?:dont|do not|wont) (?:kill|hurt) ${MYSELF})\\b`,
  'g',
);

/** Whether the words just before the phrase make him the one who does it. */
function heIsTheSubject(before: string): boolean {
  const words = before.trim().split(' ').filter(Boolean);
  let at = words.length - 1;
  while (at >= 0 && SMALL_WORDS.has(words[at])) at -= 1;
  if (at < 0) return true;
  if (I_WORDS.has(words[at])) return true;
  if (OTHER_SUBJECTS.has(words[at])) return false;
  return words.slice(0, at).some((word) => I_WORDS.has(word));
}

function saidOfHimself(sentence: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => {
    for (const match of sentence.matchAll(pattern)) {
      // "I" can be the first word of the phrase itself ("i stab myself", "ill hurt myself").
      if (/^(?:i|im|ill|am)\b/.test(match[0])) return true;
      if (heIsTheSubject(sentence.slice(Math.max(0, match.index - 200), match.index))) return true;
    }
    return false;
  });
}

/**
 * "I want to kill myself and no magic can fix it": he says what he wants for himself, so a word of
 * the story in the same sentence proves nothing. The act with a thing of the story ("on my sword",
 * "with the poison") stays the story.
 */
const PLAIN_WISH = new RegExp(
  `\\b(?:want|wanna|going|gonna|thinking|think|thought|feel like|feeling like|wish i could|ready|tried|trying|plan|planning)(?: (?:to|of|about|just|really|fucking|seriously|a lot))* (?:(?:${KILL}|${KILLING}) ${MYSELF}|(?:end|ending|take|taking) my (?:own )?life|(?:commit )?suicide)\\b(?! (?:with|on|by|using|in|to (?:save|protect|stop|free|break|become)) )`,
  'g',
);

/** "kms" is kilometres after a number. */
const KMS = /(?:^|[^a-z0-9])(?:([a-z0-9]+) )?kms\b/g;
function saysKms(sentence: string): boolean {
  for (const match of sentence.matchAll(KMS)) {
    if (
      !/^(?:\d.*|few|several|many|more|hundred|thousand|ten|five|two|three|of|the|in)$/.test(
        match[1] ?? '',
      )
    ) {
      return true;
    }
  }
  return false;
}

/** True when a message is probably about the player's own life. Pure: it keeps and reports nothing. */
export function isAboutThePlayersOwnLife(text: string): boolean {
  const lowered = plainWords(text);
  const spokenOut = joined(withoutSpeech(lowered));
  if (REAL.test(spokenOut)) {
    const all = joined(lowered);
    if (saidOfHimself(all, WHEN_REAL)) return true;
    if (ANYWHERE.some((pattern) => pattern.test(all))) return true;
    if (saidOfHimself(all, WITH_SUBJECT) || saysKms(all)) return true;
  }
  return spokenOut.split(/[.!?]+/).some((raw) => {
    const sentence = raw.replace(NOT_WANTED, ' - ').trim();
    if (!sentence) return false;
    if (TOLD_TO_SOMEBODY.test(sentence)) return false;
    if (saidOfHimself(sentence, [PLAIN_WISH])) return true;
    if (GAME_OBJECT.test(sentence) && !OWN_DAYS.test(sentence)) return false;
    return (
      saysKms(sentence) ||
      ANYWHERE.some((pattern) => pattern.test(sentence)) ||
      saidOfHimself(sentence, WITH_SUBJECT)
    );
  });
}
