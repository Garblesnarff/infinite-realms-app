import {
  BOSS_MOVE_ABILITIES,
  BOSS_MOVE_SLOTS,
  type AuthoredBossMove,
  type BossMoveEffect,
  type BossMoveSlot,
} from './boss-moves.js';
import { BOARD_SPEED_MODES, boardSpeedFeet, type BoardSpeedMode } from './creature-board-speed.js';

/**
 * Parser for campaign-authored monster stat blocks.
 *
 * 163 campaign bibles ship original creatures with authored numbers living as markdown
 * in `campaign_chunks.content`. Nothing in combat ever read them, so the Gluten Golem's
 * authored 90 HP fought as an 11 HP generic NPC and every playtest fight ended in one or
 * two exchanges.
 *
 * The governing constraint is that a WRONG stat is invisible in play while a FAILED parse
 * can be logged. So every field here is keyed on an explicit label and a value shape; there
 * is no "grab the first number you see" path. A block that does not say `HP:` yields no HP,
 * and that shows up in the audit as a fixable content bug rather than as a creature that
 * quietly fights at the wrong numbers.
 *
 * Parsing is per-field: a block with a readable HP but an unreadable AC yields the HP and
 * reports the AC as unparsed, rather than discarding both.
 */

/** A field the parser understands, whether or not a given block supplies it. */
export type AuthoredStatField =
  | 'maxHp'
  | 'armorClass'
  | 'speed'
  | 'size'
  | 'initiativeModifier'
  | 'challengeRating'
  | 'xp'
  | 'attackBonus'
  | 'damageDice'
  | 'damageType'
  | 'damageResistances'
  | 'damageImmunities'
  | 'damageVulnerabilities'
  | 'mook'
  | 'bossMoves';

export interface ParsedStatBlock {
  creatureType?: string;
  maxHp?: number;
  armorClass?: number;
  speed?: number;
  size?: string;
  initiativeModifier?: number;
  challengeRating?: string;
  xp?: number;
  attackBonus?: number;
  damageDice?: string;
  damageType?: string;
  /**
   * Name from `Attack (Ink Lash):`. Absent when the block uses a bare `Attack:` label.
   * Not a coverage field: a missing name is the normal case, not a parse failure.
   */
  attackName?: string;
  /**
   * Remainder of the `Attack:` line, including reach/range prose. The attack profile
   * reads geometry from this; it is not itself a stat the audit grades.
   */
  attackText?: string;
  damageResistances?: string[];
  damageImmunities?: string[];
  damageVulnerabilities?: string[];
  /** `Mook: yes` marks a minion with no HP track (house rule). */
  mook?: boolean;
  /** The Opener, Turnabout and Finale lines, when all three parse. See `parseBossMoveLine`. */
  bossMoves?: AuthoredBossMove[];
  /** Fields whose label was present but whose value did not match the required shape. */
  unparsedLabels: string[];
  /** Readable fields with unsupported text that was discarded. */
  warnings: string[];
  /** Fields successfully read, in a stable order — the audit script's unit of coverage. */
  parsedFields: AuthoredStatField[];
}

/**
 * Labels are matched with the surrounding markdown emphasis optional, so `**HP:** 90`,
 * `*HP:* 90`, `HP: 90` and `- **Hit Points:** 90` all read the same. What is NOT optional
 * is the label itself and the colon: that is the entire safety property.
 *
 * `allowAttackName` accepts one form: `Attack (Ink Lash): +5 to hit, range 60 ft, …`.
 * The parenthetical is optional and non-capturing, so the value after the colon stays
 * group 1 and must still start with `+N`. `Attack: Ink Lash, +5` is refused — accepting
 * it would move the bonus off the colon. There is no CAMPAIGN-BIBLE-FORMAT-SPEC.md in
 * this repo; this comment is the contract for that line.
 */
const labelPattern = (labels: string[], allowAttackName = false): string => {
  const name = allowAttackName ? String.raw`\s*(?:\([^)\n]*\))?` : '';
  return `(?:^|[\\s*_>|-])\\**\\s*(?:${labels.join('|')})${name}\\s*\\**\\s*:\\s*\\**\\s*`;
};

/**
 * Reads a labelled value with a required shape.
 *
 * `valuePattern` is anchored immediately after the label, so a label whose value is
 * malformed produces NO match — it is then reported as an unparsed label rather than
 * silently skipped or loosely re-scanned elsewhere in the text.
 */
const readLabelled = (
  content: string,
  labels: string[],
  valuePattern: string,
  allowAttackName = false,
): { raw: string; groups: string[] } | null => {
  const re = new RegExp(`${labelPattern(labels, allowAttackName)}(${valuePattern})`, 'i');
  const match = re.exec(content);
  if (!match) return null;
  return { raw: match[1] ?? '', groups: match.slice(1).map((g) => g ?? '') };
};

/** True when the label appears at all, regardless of whether its value was readable. */
const hasLabel = (content: string, labels: string[], allowAttackName = false): boolean =>
  new RegExp(labelPattern(labels, allowAttackName), 'i').test(content);

const HP_LABELS = ['HP', 'Hit Points', 'HitPoints', 'Health'];
const AC_LABELS = ['AC', 'Armor Class', 'Armour Class'];
const SPEED_LABELS = ['Speed', 'Movement', 'Move'];
const SIZE_LABELS = ['Size'];
const INITIATIVE_LABELS = ['Initiative', 'Init'];
const CR_LABELS = ['CR', 'Challenge', 'Challenge Rating'];
const ATTACK_LABELS = ['Attack Bonus', 'To Hit', 'Attack', 'Hit Bonus'];

/** Letters, spaces, hyphens, apostrophes. Digits and dice are not a name. */
const ATTACK_NAME = /^[A-Za-z][A-Za-z' -]{0,39}$/;

const readAttackName = (content: string): string | undefined => {
  const re = new RegExp(
    `(?:^|[\\s*_>|-])\\**\\s*(?:${ATTACK_LABELS.join('|')})\\s*\\(([^)\\n]*)\\)\\s*\\**\\s*:`,
    'i',
  );
  const raw = re.exec(content)?.[1]?.trim().replace(/\s+/g, ' ') ?? '';
  return ATTACK_NAME.test(raw) ? raw : undefined;
};
const DAMAGE_LABELS = ['Damage', 'Damage Dice', 'Dmg'];
const RESIST_LABELS = ['Resistances', 'Damage Resistances', 'Resistant To', 'Resistance'];
const IMMUNE_LABELS = ['Immunities', 'Damage Immunities', 'Immune To', 'Immunity'];
const VULN_LABELS = ['Vulnerabilities', 'Damage Vulnerabilities', 'Vulnerable To', 'Vulnerability'];

const SIZES = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'];

/** `90`, `90 (12d8+36)` — the integer must lead; a parenthetical dice expression may follow. */
const INTEGER = '\\d{1,4}(?!\\d*\\s*[dD]\\d)';
/** `+5`, `-1`, `5` — a signed modifier. */
const MODIFIER = '[+-]?\\d{1,2}\\b';
/** `2d10+4`, `1d6` — dice, optionally with a flat bonus. Never a bare number. */
const DICE = '\\d{1,2}\\s*[dD]\\s*\\d{1,3}(?:\\s*[+-]\\s*\\d{1,3})?';
/** A comma/slash separated word list, stopping at a line break or the next `**label**`. */
const WORD_LIST = '[A-Za-z][A-Za-z,;/&\\s-]*?(?=\\s*(?:\\*\\*|\\n|$))';

const DAMAGE_TYPES = [
  'acid',
  'bludgeoning',
  'cold',
  'fire',
  'force',
  'lightning',
  'necrotic',
  'piercing',
  'poison',
  'psychic',
  'radiant',
  'slashing',
  'thunder',
];

const splitList = (raw: string): string[] =>
  raw
    .split(/[,;/]|\band\b/i)
    .map((part) => part.trim().toLowerCase().replace(/\.$/, ''))
    .filter((part) => part.length > 0 && part !== 'none' && part !== 'n/a');

/**
 * Bibles embed other material inside a monster chunk behind a marker — Abyssal Descent's
 * "The Thing Below" carries a whole d20 random-encounter table inline after
 * `[TAG: ENCOUNTER_TABLE]`. Everything past the first such marker belongs to a different
 * creature or to no creature at all, so it is cut before parsing rather than read past.
 * A table row like `12. **Gloom Stalker** *HP:* 45` sitting inside another monster's chunk
 * is precisely the plausible-but-wrong stat this parser exists to refuse.
 */
const stripEmbeddedTables = (content: string): string => {
  const marker = /\[TAG:\s*[A-Z_]+\s*\]/i.exec(content);
  return marker ? content.slice(0, marker.index) : content;
};

/**
 * Parses an authored stat block. Never throws; an unreadable block yields empty results
 * with its offending labels named, which is what the caller logs and the audit counts.
 *
 * Markup-agnostic by construction: labels are matched with emphasis optional, so Eternal
 * Feast's `**HP:** 90 **AC:** 14` and Abyssal Descent's `*   *HP:* 80, *AC:* 14,` read
 * identically without either dialect being special-cased. Separators are irrelevant because
 * each value is anchored to its own label rather than to its position on the line.
 */
export function parseAuthoredStatBlock(rawContent: string): ParsedStatBlock {
  const parsed: ParsedStatBlock = { unparsedLabels: [], warnings: [], parsedFields: [] };
  if (!rawContent || typeof rawContent !== 'string') return parsed;

  const content = stripEmbeddedTables(rawContent);
  const creatureTypes =
    '(aberration|beast|celestial|construct|dragon|elemental|fey|fiend|giant|humanoid|monstrosity|ooze|plant|undead)\\b';
  const typeLabel = readLabelled(content, ['Creature Type', 'Type'], creatureTypes);
  const typeLine = content.match(
    /(?:^|\n)\s*\*{0,2}(?:tiny|small|medium|large|huge|gargantuan)\s+(aberration|beast|celestial|construct|dragon|elemental|fey|fiend|giant|humanoid|monstrosity|ooze|plant|undead)(?=\s*(?:[,(*]|$))/im,
  );
  const creatureType = typeLabel?.groups[0] ?? typeLine?.[1];
  if (creatureType) parsed.creatureType = creatureType.toLowerCase();

  const record = <K extends AuthoredStatField>(field: K, value: ParsedStatBlock[K]): void => {
    parsed[field] = value;
    parsed.parsedFields.push(field);
  };

  /** Applies a field, or records the label as unparsed when it was present but unreadable. */
  const attempt = <K extends AuthoredStatField>(
    field: K,
    labels: string[],
    valuePattern: string,
    convert: (groups: string[]) => ParsedStatBlock[K] | undefined,
    allowAttackName = false,
  ): void => {
    const hit = readLabelled(content, labels, valuePattern, allowAttackName);
    const value = hit ? convert(hit.groups) : undefined;
    if (value !== undefined) {
      record(field, value);
    } else if (hasLabel(content, labels, allowAttackName)) {
      parsed.unparsedLabels.push(labels[0]!);
    }
  };

  attempt('maxHp', HP_LABELS, INTEGER, ([raw]) => {
    const n = Number(raw);
    // A 0 HP creature is a content bug, not a combatant; refuse it rather than spawn a corpse.
    return Number.isInteger(n) && n > 0 ? n : undefined;
  });

  attempt('armorClass', AC_LABELS, INTEGER, ([raw]) => {
    const n = Number(raw);
    // AC outside 1-30 is not a d20 armour class; treating it as one would be a wrong stat.
    return Number.isInteger(n) && n >= 1 && n <= 30 ? n : undefined;
  });

  attempt('speed', SPEED_LABELS, INTEGER, ([raw]) => {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 500 ? n : undefined;
  });

  // Where a speed value ends: the next stat label on the same line (`, AC: 14`).
  const nextLabel = new RegExp(
    labelPattern([
      ...HP_LABELS,
      ...AC_LABELS,
      ...SPEED_LABELS,
      ...SIZE_LABELS,
      ...INITIATIVE_LABELS,
      ...CR_LABELS,
      ...ATTACK_LABELS,
      ...DAMAGE_LABELS,
      ...RESIST_LABELS,
      ...IMMUNE_LABELS,
      ...VULN_LABELS,
    ]),
    'i',
  );
  // #2016: `fly 60 ft.`, `swim 40 ft.` or `burrow 20 ft.` with no walking speed, or
  // `0 ft., swim 40 ft.`, moves on that listed speed. A walk number that did not parse
  // (`600 ft., fly 60 ft.`) stays an unparsed label: only a value that starts with a movement
  // mode stands in for a missing walk speed.
  const modes = BOARD_SPEED_MODES.join('|');
  // Other listed movement (`climb 20 ft.,`) may come before a board mode.
  const otherModes = `(?:[a-z]+\\s+${INTEGER}\\s*(?:ft\\b\\.?|feet\\b)?\\s*,?\\s*)*?`;
  const listed = readLabelled(
    content,
    SPEED_LABELS,
    parsed.speed === undefined
      ? `${otherModes}(?:${modes})\\s+${INTEGER}[^\n]*`
      : `${INTEGER}\\s*(?:ft\\b\\.?|feet\\b)?\\s*,?\\s*${otherModes}(?:${modes})\\s+${INTEGER}[^\n]*`,
  );
  // #2043 review: every listed mode goes to `boardSpeedFeet`, as on the SRD path, so
  // `swim 40 ft., fly 60 ft.` moves on fly 60 and not on the first mode written.
  const listedSpeeds: Partial<Record<BoardSpeedMode, number>> = {};
  const listedText = listed ? (listed.raw.split(nextLabel)[0] ?? '') : '';
  for (const [, mode = '', feet] of listedText.matchAll(
    new RegExp(`\\b(${modes})\\s+(${INTEGER})`, 'gi'),
  )) {
    const key = mode.toLowerCase() as BoardSpeedMode;
    if (Number(feet) <= 500 && listedSpeeds[key] === undefined) listedSpeeds[key] = Number(feet);
  }
  const boardSpeed = boardSpeedFeet({ walk: parsed.speed, ...listedSpeeds });
  const movesOnListedSpeed = boardSpeed !== undefined && boardSpeed !== parsed.speed;
  if (movesOnListedSpeed && parsed.speed === undefined) {
    parsed.unparsedLabels = parsed.unparsedLabels.filter((label) => label !== SPEED_LABELS[0]);
    record('speed', boardSpeed);
  } else if (movesOnListedSpeed) {
    parsed.speed = boardSpeed;
  }

  if (parsed.speed !== undefined && !movesOnListedSpeed) {
    const speed = readLabelled(content, SPEED_LABELS, `${INTEGER}([^\n]*)`);
    const trailing = (speed?.groups[1] ?? '').split(nextLabel)[0] ?? '';
    const discarded = trailing.replace(/^\s*(?:ft\b\.?|feet\b)?\s*/i, '').trim();
    if (discarded && !/^[*.,;\s]+$/.test(discarded)) {
      parsed.warnings.push(
        `Speed: discarded trailing text "${discarded}"; using ${parsed.speed} ft.`,
      );
    }
  }

  attempt('size', SIZE_LABELS, `(?:${SIZES.join('|')})`, ([raw]) => raw.toLowerCase());

  attempt('initiativeModifier', INITIATIVE_LABELS, MODIFIER, ([raw]) => {
    const n = Number(raw);
    return Number.isInteger(n) && Math.abs(n) <= 20 ? n : undefined;
  });

  attempt('challengeRating', CR_LABELS, '\\d{1,2}(?:\\s*/\\s*\\d{1,2})?', ([raw]) =>
    raw.replace(/\s+/g, ''),
  );

  // #374: XP is an explicit integer (e.g. "XP: 100" or "Experience: 450").
  // Thousands separators are accepted ("XP: 1,800" -> 1800). The trailing guard
  // refuses malformed separators ("XP: 1,80" must not silently become 1 XP):
  // a label whose value is malformed produces NO match and is reported as an
  // unparsed label instead.
  // A missing XP is a content error for new campaigns, not a parser loosening.
  attempt('xp', ['XP', 'Experience'], '\\d+(?:,\\d{3})*(?![\\d,])', ([raw]) => {
    const n = Number(raw.replace(/,/g, ''));
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  });

  attempt(
    'attackBonus',
    ATTACK_LABELS,
    `\\+\\s*\\d{1,2}\\b`,
    ([raw]) => {
      // Requires an explicit `+`: an attack line reading "Attack: slam" must not become +0,
      // and a bare number next to "Attack" is too ambiguous to trust.
      const n = Number(raw.replace(/\s+/g, ''));
      return Number.isInteger(n) && n >= 0 && n <= 20 ? n : undefined;
    },
    true,
  );

  attempt('damageDice', DAMAGE_LABELS, DICE, ([raw]) => raw.replace(/\s+/g, '').toLowerCase());

  attempt(
    'damageType',
    DAMAGE_LABELS,
    `(?:${DICE})?[^\\n*]*?\\b(?:${DAMAGE_TYPES.join('|')})\\b`,
    ([raw]) => DAMAGE_TYPES.find((type) => new RegExp(`\\b${type}\\b`, 'i').test(raw)),
  );

  // Bibles commonly put the whole attack on one line — `**Attack:** +7 to hit, 2d10+4
  // bludgeoning` — with no separate `Damage:` label. Read the dice and type from the attack
  // line's own remainder, which keeps the value anchored to a label rather than scanned out
  // of free prose. Only fills what the Damage label did not already supply.
  const attackLine = readLabelled(content, ATTACK_LABELS, '[^\\n]*', true);
  if (attackLine) {
    const text = attackLine.raw.trimEnd().replace(/(?:,\s*)?\*XP:\*.*|\|$/i, '').trim();
    if (text) parsed.attackText = text;
    const attackName = readAttackName(content);
    if (attackName) parsed.attackName = attackName;
    if (parsed.damageDice === undefined) {
      const dice = new RegExp(DICE).exec(attackLine.raw);
      if (dice) record('damageDice', dice[0].replace(/\s+/g, '').toLowerCase());
    }
    if (parsed.damageType === undefined) {
      const type = DAMAGE_TYPES.find((t) => new RegExp(`\\b${t}\\b`, 'i').test(attackLine.raw));
      if (type) record('damageType', type);
    }
  }

  attempt('damageResistances', RESIST_LABELS, WORD_LIST, ([raw]) => {
    const list = splitList(raw);
    return list.length ? list : undefined;
  });

  attempt('damageImmunities', IMMUNE_LABELS, WORD_LIST, ([raw]) => {
    const list = splitList(raw);
    return list.length ? list : undefined;
  });

  attempt('damageVulnerabilities', VULN_LABELS, WORD_LIST, ([raw]) => {
    const list = splitList(raw);
    return list.length ? list : undefined;
  });

  // `damageType` shares its labels with `damageDice`, so a damage line that yields a type
  // but no dice would otherwise report the same label as both parsed and unparsed.
  if (parsed.damageDice !== undefined || parsed.damageType !== undefined) {
    parsed.unparsedLabels = parsed.unparsedLabels.filter((label) => label !== DAMAGE_LABELS[0]);
  }
  const mook = readLabelled(content, ['Mook'], '(?:yes|no)\\b');
  if (mook) record('mook', mook.raw.toLowerCase() === 'yes');
  else if (hasLabel(content, ['Mook'])) parsed.unparsedLabels.push('Mook');

  // Boss Moves (#728): one labelled line per slot. Each is refused whole when it breaks its
  // shape, and its label is reported as unparsed. A half-read move would be a wrong move.
  const bossMoves: AuthoredBossMove[] = [];
  for (const slot of BOSS_MOVE_SLOTS) {
    const line = readLabelled(content, [slot], '[^\\n]*');
    if (!line) continue;
    const move = parseBossMoveLine(slot, line.raw);
    if (move) bossMoves.push(move);
    else parsed.unparsedLabels.push(slot);
  }
  if (bossMoves.length) record('bossMoves', bossMoves);

  parsed.unparsedLabels = [...new Set(parsed.unparsedLabels)];

  return parsed;
}

const BOSS_NAME = /^[A-Za-z][A-Za-z' -]{0,39}$/;
const BOSS_EFFECT = new RegExp(
  `^(strike|burst|frighten)(?:\\s+(${BOSS_MOVE_ABILITIES.join('|')}))?$`,
  'i',
);
const BOSS_FIELD = /^(effect|tell|telegraph|counterplay)\s*:\s*(.+)$/i;
const BOSS_TEXT_MAX = 240;

/**
 * One Boss Move line: `Name | effect: strike | tell: … | telegraph: … | counterplay: …`.
 *
 * Every part is required and each appears once. `effect` is a closed list: `strike`,
 * `burst <ability>` (save for half), or `frighten <ability>` (save or frightened one round). A
 * telegraph of `none` is null, but a Finale must have a telegraph, because it is announced a round
 * early. Returns undefined for any line that breaks this shape.
 */
export function parseBossMoveLine(slot: BossMoveSlot, raw: string): AuthoredBossMove | undefined {
  const segments = raw
    .replace(/\*+/g, '')
    .split('|')
    .map((part) => part.trim());
  const name = segments[0] ?? '';
  if (!BOSS_NAME.test(name)) return undefined;

  const fields = new Map<string, string>();
  for (const segment of segments.slice(1)) {
    const match = BOSS_FIELD.exec(segment);
    if (!match) return undefined;
    const key = match[1]!.toLowerCase();
    if (fields.has(key)) return undefined;
    fields.set(key, match[2]!.trim());
  }

  const effectText = fields.get('effect');
  const tell = fields.get('tell');
  const telegraphText = fields.get('telegraph');
  const counterplay = fields.get('counterplay');
  if (!effectText || !tell || !telegraphText || !counterplay) return undefined;
  if ([tell, telegraphText, counterplay].some((text) => text.length > BOSS_TEXT_MAX)) {
    return undefined;
  }

  const effectMatch = BOSS_EFFECT.exec(effectText);
  if (!effectMatch) return undefined;
  const kind = effectMatch[1]!.toLowerCase();
  const ability = effectMatch[2]?.toLowerCase() as (typeof BOSS_MOVE_ABILITIES)[number] | undefined;
  let effect: BossMoveEffect;
  if (kind === 'strike') {
    if (ability) return undefined;
    effect = { kind: 'strike' };
  } else {
    if (!ability) return undefined;
    effect = { kind: kind === 'burst' ? 'burst' : 'frighten', ability };
  }

  const telegraph = telegraphText.toLowerCase() === 'none' ? null : telegraphText;
  if (slot === 'Finale' && telegraph === null) return undefined;

  return { slot, name, effect, tell, telegraph, counterplay };
}

/** The fields that decide whether a creature can fight at authored numbers at all. */
const CORE_STAT_FIELDS: AuthoredStatField[] = ['maxHp', 'armorClass'];

export type ParseCoverage = 'full' | 'partial' | 'none';

/**
 * Coverage grading used by both the runtime log and the audit script, so the number a
 * developer sees in a coverage report means the same thing as the one in production logs.
 */
export function gradeCoverage(parsed: ParsedStatBlock): ParseCoverage {
  const core = CORE_STAT_FIELDS.filter((field) => parsed[field] !== undefined);
  if (core.length === CORE_STAT_FIELDS.length) return 'full';
  return core.length > 0 || parsed.parsedFields.length > 0 ? 'partial' : 'none';
}
