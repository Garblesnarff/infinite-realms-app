import { parsePersonalityEnvelope, physicalTraits, storedGender } from './personality-envelope';
import { parseSpellSlots } from './spell-slots';
import { abilityModifier } from '../../../shared/ability-modifier';

import type {
  AbilityScores,
  Character,
  CharacterBackground,
  CharacterClass,
  CharacterRace,
  Subrace,
} from '@/types/character';
import type { ConditionName, DamageType } from '@/types/combat';

import { lookupBackgrounds } from '@/data/backgroundOptions';
import { classes } from '@/data/classes';
import { resolveEquipmentById } from '@/data/equipment';
import { lookupRaces } from '@/data/races';
import logger from '@/lib/logger';
import {
  parseOptionalProficiencyList,
  parseSavingThrowProficiencies,
} from '@/utils/character/parse-proficiency-list';

// ===========================
// Types
// ===========================

export interface CharacterStatsRow {
  strength: number;
  dexterity: number;
  constitution: number;
  intelligence: number;
  wisdom: number;
  charisma: number;
  armor_class?: number | null;
  speed?: number | null;
  max_hit_points?: number | null;
  current_hit_points?: number | null;
  /** #2517: the single truth for "dead", read by the sheet's end state. */
  vital_state?: string | null;
  died_at?: string | null;
}

export interface CharacterEquipmentRow {
  id: string;
  item_name: string;
  item_type?: string;
  description?: string | null;
  quantity?: number;
  equipped?: boolean;
  is_magic?: boolean;
  magic_bonus?: number;
  magic_properties?: string | null;
  requires_attunement?: boolean;
  is_attuned?: boolean;
  attunement_requirements?: string | null;
  magic_item_type?: string;
  magic_item_rarity?: string;
  magic_effects?: string | null;
}

export interface CharacterRow {
  concentration?: Character['concentration'];
  id: string;
  user_id: string;
  /** #1226: served by GET /v1/characters/:id (mapCharacterToApi); null when unlinked. */
  campaign_id?: string | null;
  /**
   * #1230: declared on Character and served by the GET, but dropped by this transform until
   * now. The JSON columns arrive parsed (jsonb) or, from an older writer, as a JSON string.
   */
  theme?: string | null;
  pact_slots?: unknown;
  active_concentration?: string | null;
  damage_resistances?: unknown;
  damage_immunities?: unknown;
  damage_vulnerabilities?: unknown;
  class_levels?: unknown;
  total_level?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  name: string;
  description?: string | null;
  race: string;
  subrace?: string | null;
  class: string;
  level: number;
  background?: string | null;
  experience_points?: number | null;
  alignment?: string | null;
  avatar_url?: string | null;
  image_url?: string | null;
  background_image?: string | null;
  appearance?: string | null;
  personality_traits?: string | null;
  /**
   * #2701: carries the sheet's personality envelope (traits/ideals/bonds/flaws
   * arrays plus inspiration state) as JSON. The column predates the envelope;
   * a legacy plain-text value is preserved as `legacyNotes` inside the
   * envelope and shown in the Personality Notes card.
   */
  personality_notes?: string | null;
  backstory_elements?: string | null;
  /**
   * #2701: session notes column. Hydrated into Character.sessionNotes so a
   * post-save silent refresh does not wipe freshly saved notes.
   */
  session_notes?: string | null;
  /**
   * Stored class-feature uses. Hydrated so a silent refresh after Use Feature
   * or a rest does not snap the tracker back to the template counts.
   */
  fighting_styles?: string[] | string | null;
  class_features?: string | Record<string, unknown> | null;
  /**
   * #204: wizard step-12 quirk picks as JSON (array of OptionSelection).
   * Loaded into Character.enhancementSelections so the sheet's Enhancements
   * tab shows them; absent or empty reads as undefined so the tab's empty
   * state renders.
   */
  enhancement_selections?: string | unknown[] | null;
  vision_types?: string | null;
  obscurement?: string | null;
  is_hidden?: boolean | null;
  stealth_check_bonus?: number | null;
  /**
   * #971/#928: the purse columns the GET serves (mapCharacterToApi emits all
   * five). transformCharacterData folds them into Character.currency below —
   * without them the sheet's purse read 0 for every saved character.
   */
  copper_pieces?: number | null;
  silver_pieces?: number | null;
  electrum_pieces?: number | null;
  gold_pieces?: number | null;
  platinum_pieces?: number | null;
  cantrips?: string | null;
  known_spells?: string | null;
  prepared_spells?: string | null;
  ritual_spells?: string | null;
  spell_slots?: unknown;
  skill_proficiencies?: string | string[] | null;
  expertise_proficiencies?: string | string[] | null;
  tool_proficiencies?: string | string[] | null;
  saving_throw_proficiencies?: string | string[] | null;
  languages?: string | string[] | null;
  character_stats?: CharacterStatsRow | CharacterStatsRow[] | null;
  character_equipment?: CharacterEquipmentRow[] | null;
  /**
   * #218 step 4: active out-of-combat conditions, served by GET /v1/characters/:id.
   * `{ name, description, duration }`; duration is -1 for permanent, 0 when the
   * condition is clock-based rather than round-based.
   */
  conditions?: Array<{
    name: string;
    description?: string | null;
    duration?: number | null;
  }> | null;
  /**
   * #264: hit dice folded from the GET's snake_case hit_dice rows by
   * normalizeCharacter (user-data-payload-helpers) into the sheet's
   * { total, remaining, type } shape. Declared here so transformCharacterData
   * can carry it through to the sheet's rest controls.
   */
  hitDice?: {
    total: number;
    remaining: number;
    type: string;
  } | null;
}

// ===========================
// Helper Functions
// ===========================

type NamedCharacterData = {
  id: string;
  name: string;
};

/**
 * Database rows hold display names, while the static records expose both ids and display names.
 * Normalize both forms so `Half-Orc`, `half-orc`, and `Half Orc` resolve to the same record.
 */
const normalizeCharacterDataKey = (value: unknown): string =>
  (typeof value === 'string' ? value : '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const findCharacterData = <T extends NamedCharacterData>(
  options: readonly T[],
  storedName: string | null | undefined,
): T | undefined => {
  const key = normalizeCharacterDataKey(storedName);
  if (!key) return undefined;

  return options.find(
    (option) =>
      normalizeCharacterDataKey(option.id) === key ||
      normalizeCharacterDataKey(option.name) === key,
  );
};

const resolveCharacterData = <T extends NamedCharacterData>(
  kind: 'race' | 'class' | 'background' | 'subrace',
  options: readonly T[],
  storedName: string | null | undefined,
): T | null => {
  if (!normalizeCharacterDataKey(storedName)) return null;

  const resolved = findCharacterData(options, storedName);
  if (resolved) return resolved;

  logger.warn('Character data lookup failed', { kind, storedName });
  return null;
};

const resolveClass = (storedName: string | null | undefined): CharacterClass | null =>
  resolveCharacterData('class', classes, storedName);

export const resolveSubrace = (
  race: CharacterRace | null,
  storedName: string | null | undefined,
): Subrace | null => {
  if (!race || !normalizeCharacterDataKey(storedName)) return null;
  return resolveCharacterData('subrace', race.subraces || [], storedName);
};

/** The stored name, trimmed, when it names anything at all. */
const storedLabel = (value: unknown): string | null =>
  normalizeCharacterDataKey(value) ? (value as string).trim() : null;

const placeholderId = (label: string): string => `unknown-${normalizeCharacterDataKey(label)}`;

/**
 * Seed data and the client tables drift (The Reveler's `Satyr`, #2150). A race the client
 * does not know still renders under its stored name, with no bonuses or traits, instead
 * of leaving `character.race` null for every downstream reader to trip over.
 */
const placeholderRace = (label: string): CharacterRace => ({
  id: placeholderId(label),
  name: label,
  description: '',
  abilityScoreIncrease: {},
  speed: 30,
  traits: [],
  languages: [],
  subraces: [],
});

const placeholderBackground = (label: string): CharacterBackground => ({
  id: placeholderId(label),
  name: label,
  description: '',
  skillProficiencies: [],
  toolProficiencies: [],
  languages: 0,
  equipment: [],
  feature: { name: label, description: '' },
});

export const resolveRace = (storedName: string | null | undefined): CharacterRace | null => {
  const label = storedLabel(storedName);
  if (!label) return null;
  return resolveCharacterData('race', lookupRaces, label) ?? placeholderRace(label);
};

const resolveBackground = (storedName: string | null | undefined): CharacterBackground | null => {
  const label = storedLabel(storedName);
  if (!label) return null;
  return (
    resolveCharacterData('background', lookupBackgrounds, label) ?? placeholderBackground(label)
  );
};

/**
 * Stored names the client tables could not resolve, as short reasons the sheet can show
 * ("Unknown race: Satyr"). Empty when every stored name resolved.
 */
export const findUnresolvedCharacterData = (
  characterData: Pick<CharacterRow, 'race' | 'subrace' | 'class' | 'background'>,
): string[] => {
  const unresolved: string[] = [];
  const race = storedLabel(characterData.race);
  const subrace = storedLabel(characterData.subrace);
  const characterClass = storedLabel(characterData.class);
  const background = storedLabel(characterData.background);

  const knownRace = race ? findCharacterData(lookupRaces, race) : undefined;
  if (race && !knownRace) unresolved.push(`Unknown race: ${race}`);
  if (knownRace && subrace && !findCharacterData(knownRace.subraces || [], subrace)) {
    unresolved.push(`Unknown subrace: ${subrace}`);
  }
  if (characterClass && !findCharacterData(classes, characterClass)) {
    unresolved.push(`Unknown class: ${characterClass}`);
  }
  if (background && !findCharacterData(lookupBackgrounds, background)) {
    unresolved.push(`Unknown background: ${background}`);
  }

  return unresolved;
};

const readStoredClassFeatures = (
  raw: CharacterRow['class_features'],
): Character['classFeatures'] | undefined => {
  if (raw == null) return undefined;
  if (typeof raw === 'string') {
    return parseJsonField<Character['classFeatures'] | undefined>(raw, undefined);
  }
  if (typeof raw === 'object') return raw;
  return undefined;
};

/**
 * #204: reads the stored quirk picks. An absent or empty value reads as
 * undefined (not []) so the Enhancements tab's empty state renders instead
 * of a blank tab.
 */
const readStoredEnhancementSelections = (
  raw: CharacterRow['enhancement_selections'],
): Character['enhancementSelections'] | undefined => {
  if (raw == null) return undefined;
  const parsed = typeof raw === 'string' ? parseJsonField<unknown>(raw, undefined) : raw;
  return Array.isArray(parsed) && parsed.length > 0
    ? (parsed as Character['enhancementSelections'])
    : undefined;
};

export const parseJsonField = <T>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;

  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    logger.warn('Failed to parse character JSON field', { raw, error });
    return fallback;
  }
};

export const parseSpellListField = (raw: string | null | undefined): string[] => {
  if (!raw) return [];

  const trimmed = raw.trim();

  if (trimmed.startsWith('[')) {
    const parsed = parseJsonField<string[] | null>(trimmed, null);
    if (Array.isArray(parsed)) {
      return parsed.map((id) => String(id).trim()).filter((id) => id.length > 0);
    }
  }

  return trimmed
    .split(',')
    .map((id: string) => id.trim())
    .filter((id: string) => id.length > 0);
};

// #2701: the envelope implementation lives in the leaf module
// personality-envelope.ts (see top of file); re-exported here for
// existing import sites.
export { parsePersonalityEnvelope, serializePersonalityEnvelope } from './personality-envelope';
export type { SheetPersonalityEnvelope } from './personality-envelope';

/**
 * Transforms database stats into Character ability scores format
 * @param statsData - Raw stats data from database
 * @returns Formatted ability scores object
 */
export const transformAbilityScores = (
  statsData: CharacterStatsRow | null | undefined,
): AbilityScores | null => {
  if (!statsData) return null;

  return {
    strength: {
      score: statsData.strength,
      modifier: abilityModifier(statsData.strength),
      savingThrow: false,
    },
    dexterity: {
      score: statsData.dexterity,
      modifier: abilityModifier(statsData.dexterity),
      savingThrow: false,
    },
    constitution: {
      score: statsData.constitution,
      modifier: abilityModifier(statsData.constitution),
      savingThrow: false,
    },
    intelligence: {
      score: statsData.intelligence,
      modifier: abilityModifier(statsData.intelligence),
      savingThrow: false,
    },
    wisdom: {
      score: statsData.wisdom,
      modifier: abilityModifier(statsData.wisdom),
      savingThrow: false,
    },
    charisma: {
      score: statsData.charisma,
      modifier: abilityModifier(statsData.charisma),
      savingThrow: false,
    },
  };
};

/**
 * #205: rows corrupted by the old save path carry the character_equipment row
 * UUID in `item_name` instead of a name. Detect the UUID shape, resolve the
 * display name from the equipment catalog, and fall back to a placeholder so
 * the sheet never renders a UUID. The resolved name is what the loader puts
 * in `itemName`, so the next save writes the name — never the UUID — back.
 */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const resolveStoredItemName = (itemName: string): string => {
  if (!UUID_SHAPE.test(itemName)) return itemName;
  return resolveEquipmentById(itemName)?.name ?? 'Unknown item';
};

/** #1230: a jsonb column the GET serves parsed, or an older writer stored as a JSON string. */
const jsonColumn = (raw: unknown): unknown =>
  typeof raw === 'string' ? parseJsonField<unknown>(raw, null) : raw;

/** #1230: damage types as the sheet lists them; anything but a string entry is dropped. */
const parseDamageTypes = (raw: unknown): DamageType[] => {
  const value = jsonColumn(raw);
  return Array.isArray(value)
    ? (value.filter((entry) => typeof entry === 'string' && entry.length > 0) as DamageType[])
    : [];
};

/** #1230: pact slots in the { maximum, current, level } shape the wizard stores; `{}` is none. */
const parsePactSlots = (raw: unknown): Character['pactSlots'] => {
  const value = jsonColumn(raw) as Record<string, unknown> | null;
  if (!value || typeof value !== 'object') return undefined;
  const { maximum, current, level } = value;
  return typeof maximum === 'number' && typeof current === 'number' && typeof level === 'number'
    ? { maximum, current, level }
    : undefined;
};

/**
 * #1230: multiclass levels. An entry needs a class name and a level; the wizard also stores
 * classId, hitDie and features; a server-written entry ({ className, level }) takes its hit
 * die from the class data, since the multiclass cards print it (ClassDetailCard "d{hitDie}").
 */
export const parseClassLevels = (raw: unknown): Character['classLevels'] => {
  const value = jsonColumn(raw);
  if (!Array.isArray(value)) return undefined;
  const entries = value.flatMap((entry) => {
    const item = entry as Record<string, unknown> | null;
    if (!item || typeof item.className !== 'string' || typeof item.level !== 'number') return [];
    return [
      {
        classId: typeof item.classId === 'string' ? item.classId : item.className.toLowerCase(),
        className: item.className,
        level: item.level,
        hitDie:
          typeof item.hitDie === 'number'
            ? item.hitDie
            : (findCharacterData(classes, item.className)?.hitDie ?? 0),
        features: Array.isArray(item.features)
          ? item.features.filter((f): f is string => typeof f === 'string')
          : [],
      },
    ];
  });
  return entries.length > 0 ? entries : undefined;
};

/**
 * Transforms database character data into Character type
 * @param characterData - Raw character data from database
 * @param statsData - Raw stats data from database
 * @param equipmentData - Raw equipment data from database
 * @returns Transformed Character object
 */
export const transformCharacterData = (
  characterData: CharacterRow,
  statsData: CharacterStatsRow | null,
  equipmentData: CharacterEquipmentRow[] | null,
): Character => {
  const race = resolveRace(characterData.race);
  const fightingStyles =
    typeof characterData.fighting_styles === 'string'
      ? parseJsonField<unknown>(characterData.fighting_styles, [])
      : characterData.fighting_styles;
  // #2701: personality envelope (traits/ideals/bonds/flaws + inspiration).
  const personalityEnvelope = parsePersonalityEnvelope(characterData.personality_notes);

  return {
    id: characterData.id,
    concentration: characterData.concentration ?? null,
    user_id: characterData.user_id,
    // #1226: the campaign link the GET serves. Dropped here, every reader of
    // character.campaign_id after the transform got undefined (#1215's fallen
    // hero pick fell back to /explore).
    campaign_id: characterData.campaign_id ?? null,
    // #1230: the declared fields the GET serves. Read-only here: the sheet's update payload
    // (buildSheetUpdatePayload) never writes them back.
    theme: characterData.theme ?? undefined,
    pactSlots: parsePactSlots(characterData.pact_slots),
    activeConcentration: characterData.active_concentration ?? null,
    damageResistances: parseDamageTypes(characterData.damage_resistances),
    damageImmunities: parseDamageTypes(characterData.damage_immunities),
    damageVulnerabilities: parseDamageTypes(characterData.damage_vulnerabilities),
    classLevels: parseClassLevels(characterData.class_levels),
    totalLevel:
      typeof characterData.total_level === 'number' ? characterData.total_level : undefined,
    created_at: characterData.created_at ?? undefined,
    updated_at: characterData.updated_at ?? undefined,
    name: characterData.name,
    description: characterData.description as string | undefined,
    race,
    subrace: resolveSubrace(race, characterData.subrace),
    class: resolveClass(characterData.class),
    level: characterData.level,
    background: resolveBackground(characterData.background),
    // Combat seats this same stored value into combat_participants. Keep it on
    // the DTO so existing-character sheets do not replace equipped AC with 10 + DEX.
    armorClass: statsData?.armor_class ?? undefined,
    // character_stats is the server-authoritative source for combat HP. Keep
    // it on the hydrated character so the sheet cannot replace stored values
    // with a fresh formula.
    character_stats: statsData
      ? {
          strength: statsData.strength,
          dexterity: statsData.dexterity,
          constitution: statsData.constitution,
          intelligence: statsData.intelligence,
          wisdom: statsData.wisdom,
          charisma: statsData.charisma,
          armor_class: statsData.armor_class as number | undefined,
          speed: statsData.speed as number | undefined,
          max_hit_points: statsData.max_hit_points as number | undefined,
          current_hit_points: statsData.current_hit_points as number | undefined,
          // #2517: carried through so the sheet can show the end state.
          vital_state: statsData.vital_state ?? undefined,
          died_at: statsData.died_at ?? undefined,
        }
      : undefined,
    abilityScores: transformAbilityScores(statsData) || {
      strength: { score: 10, modifier: 0, savingThrow: false },
      dexterity: { score: 10, modifier: 0, savingThrow: false },
      constitution: { score: 10, modifier: 0, savingThrow: false },
      intelligence: { score: 10, modifier: 0, savingThrow: false },
      wisdom: { score: 10, modifier: 0, savingThrow: false },
      charisma: { score: 10, modifier: 0, savingThrow: false },
    },
    spellSlots: parseSpellSlots(characterData.spell_slots),
    equipment: equipmentData?.map((item) => item.item_name) || [],
    // #971/#928: the return leg of the purse round trip. The write transform
    // (transformCharacterForStorage) maps currency -> *_pieces on save and the
    // GET serves those columns, but this loader never folded them back, so
    // the sheet's Inventory tab read character.currency as all zeros.
    currency: {
      cp: characterData.copper_pieces ?? 0,
      sp: characterData.silver_pieces ?? 0,
      ep: characterData.electrum_pieces ?? 0,
      gp: characterData.gold_pieces ?? 0,
      pp: characterData.platinum_pieces ?? 0,
    },
    experience: characterData.experience_points || 0,
    alignment: characterData.alignment || '',
    // Proficiencies carry the proficiency bonus onto skills and saves. Dropping
    // them here made the sheet report bare ability modifiers (issue #1827).
    skillProficiencies: parseOptionalProficiencyList(characterData.skill_proficiencies),
    expertiseProficiencies: parseOptionalProficiencyList(characterData.expertise_proficiencies),
    toolProficiencies: parseOptionalProficiencyList(characterData.tool_proficiencies),
    savingThrowProficiencies: parseSavingThrowProficiencies(
      characterData.saving_throw_proficiencies,
    ),
    languages: parseOptionalProficiencyList(characterData.languages),
    // Vision and Stealth
    // @ts-expect-error #506 vision_types stored as string[]; Character expects VisionInfo[]
    visionTypes: parseJsonField<string[]>(characterData.vision_types, []),
    // @ts-expect-error #506 obscurement column is string; Character expects ObscurementLevel
    obscurement: characterData.obscurement || 'clear',
    isHidden: characterData.is_hidden || false,
    stealthCheckBonus: characterData.stealth_check_bonus || 0,
    // Magic Items
    inventory: (equipmentData?.map((item) => ({
      itemId: item.id,
      // #205: the row id is the React key / toggle target; the name renders and saves from here.
      // Corrupted rows (UUID in item_name) resolve to the catalog name or "Unknown item".
      itemName: resolveStoredItemName(item.item_name),
      itemType: item.item_type,
      description: item.description || undefined,
      quantity: item.quantity ?? 1,
      equipped: item.equipped || false,
      // Magic item properties
      isMagic: item.is_magic || false,
      magicBonus: item.magic_bonus || 0,
      magicProperties: parseJsonField<string[]>(item.magic_properties, []),
      requiresAttunement: item.requires_attunement || false,
      isAttuned: item.is_attuned || false,
      attunementRequirements: item.attunement_requirements || '',
      magicItemType: item.magic_item_type || '',
      magicItemRarity: item.magic_item_rarity || 'common',
      magicEffects: parseJsonField<Record<string, unknown>>(item.magic_effects, {}),
    })) || []) as NonNullable<Character['inventory']>,
    // AI-generated fields
    avatar_url: characterData.avatar_url as string | undefined,
    image_url: characterData.image_url as string | undefined,
    // #1741: the premade's title, so the sheet can show "Mara, the Seeker".
    starter_title: (characterData as { starter_title?: string | null }).starter_title ?? null,
    appearance: characterData.appearance as string | undefined,
    personality_traits: characterData.personality_traits as string | undefined,
    backstory_elements: characterData.backstory_elements as string | undefined,
    // #2701: without this, a successful save followed by the silent refresh
    // replaced freshly saved notes with undefined.
    sessionNotes: characterData.session_notes ?? undefined,
    background_image: characterData.background_image || undefined,
    // #2701: the sheet's personality arrays live in the personality_notes
    // envelope; without one they are empty (previous behavior). Legacy
    // plain-text notes survive inside the envelope as legacyNotes and are
    // surfaced here so the Personality Notes card shows them instead of
    // losing them on the first edit.
    personalityTraits: personalityEnvelope?.traits ?? [],
    ideals: personalityEnvelope?.ideals ?? [],
    bonds: personalityEnvelope?.bonds ?? [],
    flaws: personalityEnvelope?.flaws ?? [],
    inspiration: personalityEnvelope?.inspiration ?? false,
    // #1233: the Metamagic list and the envelope keys the sheet does not own, carried through
    // so the next save writes them back.
    metamagicOptions: personalityEnvelope?.metamagicOptions,
    personalityEnvelopeExtras: personalityEnvelope?.extras,
    gender: storedGender(personalityEnvelope?.extras),
    ...physicalTraits(personalityEnvelope?.extras),
    personality_notes: personalityEnvelope?.legacyNotes,
    personalityIntegration: personalityEnvelope
      ? {
          activeTraits: [],
          inspirationTriggers: [],
          lastInspiration: personalityEnvelope.lastInspiration ?? undefined,
          inspirationHistory: personalityEnvelope.inspirationHistory.map((e) => ({
            ...e,
            source: e.source as 'trait' | 'ideal' | 'bond' | 'flaw' | 'dm',
          })),
        }
      : undefined,
    // Spell data supports both JSON arrays and legacy comma-separated strings.
    cantrips: parseSpellListField(characterData.cantrips),
    knownSpells: parseSpellListField(characterData.known_spells),
    preparedSpells: parseSpellListField(characterData.prepared_spells),
    ritualSpells: parseSpellListField(characterData.ritual_spells),
    classFeatures: readStoredClassFeatures(characterData.class_features),
    fightingStyles: Array.isArray(fightingStyles)
      ? fightingStyles
          .filter((style): style is string => typeof style === 'string')
          .map((style) => style.toLowerCase().replace(/\s+/g, '_'))
      : [],
    enhancementSelections: readStoredEnhancementSelections(characterData.enhancement_selections),
    // #264: hit dice folded from the GET's hit_dice rows. Dropped here, the
    // sheet's short-rest prompt never saw dice to spend and every short rest
    // went through with zero dice (toast only, no healing).
    hitDice: characterData.hitDice ?? undefined,
    // #218 step 4: the story writer applies conditions server-side; the sheet only renders
    // what the server serves. A missing or malformed entry is dropped, never rendered.
    conditions: Array.isArray(characterData.conditions)
      ? characterData.conditions
          .filter((c) => !!c && typeof c.name === 'string' && c.name.length > 0)
          .map((c) => ({
            name: c.name as ConditionName,
            description: c.description ?? '',
            duration: typeof c.duration === 'number' ? c.duration : 0,
          }))
      : [],
  };
};
