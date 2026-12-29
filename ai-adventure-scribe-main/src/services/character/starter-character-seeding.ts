/* eslint-disable max-lines */
import { normalizeAbilityScores } from './ability-score-normalization';
import { inStarterOrder, learnedSpellIds } from './starter-spell-order';
import { abilityModifier } from '../../../shared/ability-modifier';
import { alwaysPreparedSpellNames } from '../../../shared/always-prepared-subclass-spells';
import { dragonAncestorIn } from '../../../shared/dragon-ancestors';
import { racialSpellsOf } from '../../../shared/racial-spells';
import { highestSpellLevel } from '../../../shared/spell-slot-tables';
import {
  findSrdClass,
  getSrdCantripsKnown,
  getSrdSpellQuotas,
} from '../../../shared/srd-class-data';

import type { CharacterClass } from '@/types/character';

import { splitBareGold } from '@/components/character-creation/steps/equipment-selection/starting-equipment';
import { lookupBackgrounds } from '@/data/backgroundOptions';
import { classes } from '@/data/classes';
import {
  normalizeEquipmentLookupKey,
  resolveEquipmentById,
  resolveEquipmentByName,
} from '@/data/equipment/resolver';
import { getPactMagicProgression, getSpellSlotsByLevel } from '@/data/spellcastingFeatures';
import { getClassSpells, getSrdClassSpells } from '@/data/spells/api';
import logger from '@/lib/logger';
import { getSpellcastingInfo } from '@/utils/spell-validation';

export interface StarterCharacterTemplateLike {
  /** The starter_character_templates row id. The server checks it (#1344). */
  id?: string | null;
  name: string;
  race: string;
  subrace?: string | null;
  class: string;
  subclass?: string | null;
  background?: string | null;
  level?: number;
  tagline?: string | null;
  description?: string | null;
  adaptedBackstory?: string | null;
  adapted_backstory?: string | null;
  skills?: string[];
  languages?: string[];
  equipment?: StarterTemplateEquipmentInput[];
  portraitUrl?: string | null;
  portrait_url?: string | null;
  cardImageUrl?: string | null;
  card_image_url?: string | null;
  abilityScores?: Record<string, number>;
  ability_scores?: Record<string, number>;
  /** Optional forward-compatible curated spell shape. */
  spells?: StarterTemplateSpellLists | null;
  cantrips?: string[] | null;
  knownSpells?: string[] | null;
  preparedSpells?: string[] | null;
  known_spells?: string[] | null;
  prepared_spells?: string[] | null;
}

export interface StarterTemplateSpellLists {
  cantrips?: string[];
  knownSpells?: string[];
  preparedSpells?: string[];
}

export type StarterCharacterCreatePayload = Record<string, unknown> & { name: string };
export type CreateStarterCharacter = (
  payload: StarterCharacterCreatePayload,
) => Promise<{ id: string }>;

export interface StarterTemplateEquipment {
  name: string;
  description?: string | null;
  /** Explicit count for this entry (e.g. `{ name: 'Arrow', quantity: 20 }`). */
  quantity?: number;
}

export type StarterTemplateEquipmentInput = string | StarterTemplateEquipment;

function getTemplateValue<T>(
  template: StarterCharacterTemplateLike,
  camel: keyof StarterCharacterTemplateLike,
  snake?: keyof StarterCharacterTemplateLike,
): T | undefined {
  return (template[camel] ?? (snake ? template[snake] : undefined)) as T | undefined;
}

export function getAbilityScores(template: StarterCharacterTemplateLike): Record<string, number> {
  return normalizeAbilityScores(getTemplateValue(template, 'abilityScores', 'ability_scores'), {
    templateName: template.name,
    templateClass: template.class,
  });
}

function getModifier(score: number): number {
  return abilityModifier(score);
}

function findClass(className: string): CharacterClass | undefined {
  const normalized = className.trim().toLowerCase();
  return classes.find(
    (characterClass) =>
      characterClass.id === normalized || characterClass.name.toLowerCase() === normalized,
  );
}

function getSpellSlots(
  className: string,
  level: number,
): Record<string, { max: number; current: number } | number> | undefined {
  if (className.toLowerCase() === 'warlock') {
    const pact = getPactMagicProgression(level);
    return pact
      ? { caster_level: level, pact_slots: pact.pactSlots, pact_slot_level: pact.pactSlotLevel }
      : undefined;
  }

  const slots = getSpellSlotsByLevel(className, level);
  if (slots.length === 0 || slots.every((slot) => slot === 0)) return undefined;

  // Stored in the { level: { max, current } } shape the sheet parses from
  // `characters.spell_slots`. The old `spell_slots_N` keys were dropped by the
  // parser, so premade casters silently fell back to computed slots (#2459).
  return Object.fromEntries(
    slots
      .map((slot, index) => [String(index + 1), { max: slot, current: slot }] as const)
      .filter(([, slot]) => slot.max > 0),
  );
}

export interface StarterSpellSeed {
  cantrips: string[];
  knownSpells: string[];
  preparedSpells: string[];
  spellSlots?: Record<string, { max: number; current: number } | number>;
}

export interface StarterSpellQuotas {
  known: number;
  prepared: number;
}

/** Derive the two stored spell quantities from the SRD class rules. */
export function getStarterSpellQuotas(
  className: string,
  level: number,
  abilityScores: Record<string, number>,
): StarterSpellQuotas {
  const characterClass = findClass(className);
  const srdClass = findSrdClass(className);
  if (!characterClass || !srdClass?.spellcasting) return { known: 0, prepared: 0 };

  const ability = srdClass.spellcasting.ability;
  const abilityModifier = getModifier(abilityScores[ability] ?? 10);
  return getSrdSpellQuotas(className, level, abilityModifier);
}

function uniqueSpellIds(spellIds: string[]): string[] {
  return [...new Set(spellIds)];
}

function selectSpellIds(curated: string[], fallback: string[], quota: number): string[] {
  return uniqueSpellIds([...curated, ...fallback]).slice(0, quota);
}

function normalizeAuthoredSpellName(value: string): string {
  return value.trim().toLowerCase().replace(/’/g, "'");
}

function resolveAuthoredSpellEntry(
  entry: string,
  validSpells: Array<{ id: string; name: string }>,
  templateName: string,
): string | null {
  const byId = validSpells.find((spell) => spell.id === entry);
  if (byId) return byId.id;
  const normalized = normalizeAuthoredSpellName(entry);
  const byName = validSpells.find((spell) => normalizeAuthoredSpellName(spell.name) === normalized);
  if (byName) return byName.id;
  logger.warn(
    '[starter-character-seeding] skipping authored spell not on the class list at this level',
    {
      template: templateName,
      entry,
    },
  );
  return null;
}

function getTemplateSpellLists(template: StarterCharacterTemplateLike): StarterTemplateSpellLists {
  return {
    cantrips: template.spells?.cantrips || template.cantrips || undefined,
    knownSpells:
      template.spells?.knownSpells || template.knownSpells || template.known_spells || undefined,
    preparedSpells:
      template.spells?.preparedSpells ||
      template.preparedSpells ||
      template.prepared_spells ||
      undefined,
  };
}

/**
 * The cantrips that the hero's race gives beside those of his class: the fixed ones, and the one that
 * a High Elf picks from the wizard list. An authored list says all that a hero has.
 */
function racialCantripIds(
  template: StarterCharacterTemplateLike,
  classCantrips: string[],
): string[] {
  const racial = racialSpellsOf(template.race, template.subrace);
  if (!racial) return [];
  const source = racial.bonusCantripSource;
  const picks = source
    ? inStarterOrder(source, getSrdClassSpells(source).cantrips)
        .map((spell) => spell.id)
        .filter((id) => !classCantrips.includes(id))
        .slice(0, racial.bonusCantrips)
    : [];
  return [...racial.cantrips, ...picks];
}

/**
 * Build class-appropriate spell state from the same class and SRD sources as
 * the character wizard. Prepared casters get a prepared list based on their
 * casting ability modifier; known-spell casters get their level-based quota.
 * What no authored list names comes from the order in `starter-spell-order.ts`.
 */
export function buildStarterSpellSeed(
  template: StarterCharacterTemplateLike,
  abilityScores = getAbilityScores(template),
): StarterSpellSeed {
  const level = Math.max(1, template.level || 1);
  const className = template.class || '';
  const characterClass = findClass(className);
  const info = characterClass ? getSpellcastingInfo(characterClass, level) : null;
  if (!info) return { cantrips: [], knownSpells: [], preparedSpells: [] };
  const available = getSrdClassSpells(characterClass!.name);
  const authoredAvailable = getClassSpells(characterClass!.name);

  const curated = getTemplateSpellLists(template);
  const validCantrips = new Set(authoredAvailable.cantrips.map((spell) => spell.id));
  const curatedCantrips = (curated?.cantrips || [])
    .map((entry) => resolveAuthoredSpellEntry(entry, authoredAvailable.cantrips, template.name))
    .filter((id): id is string => id !== null)
    .filter((id) => validCantrips.has(id));
  const cantripCount = getSrdCantripsKnown(className, level, template.subclass);
  const fixedRacial = racialSpellsOf(template.race, template.subrace)?.cantrips ?? [];
  const classCantrips = selectSpellIds(
    curatedCantrips,
    inStarterOrder(
      characterClass!.id,
      available.cantrips.filter((spell) => !fixedRacial.includes(spell.id)),
    ).map((spell) => spell.id),
    cantripCount,
  );
  const cantrips = curated.cantrips
    ? classCantrips
    : [...classCantrips, ...racialCantripIds(template, classCantrips)];

  const quotas = getStarterSpellQuotas(className, level, abilityScores);
  const maxSpellLevel = highestSpellLevel(className, level);
  const eligibleAuthoredSpells = authoredAvailable.spells.filter(
    (spell) => spell.level <= maxSpellLevel,
  );
  const validSpells = new Set(eligibleAuthoredSpells.map((spell) => spell.id));
  // A domain or oath spell is always prepared and does not count, so it takes no place here.
  const granted = alwaysPreparedSpellNames(template.subclass ?? '', level);
  const ordered = inStarterOrder(
    characterClass!.id,
    available.spells.filter((spell) => !granted.includes(spell.name)),
  );
  const learned = (from: typeof ordered, kind: keyof StarterSpellQuotas): string[] =>
    learnedSpellIds(
      from,
      level,
      (atLevel) => getStarterSpellQuotas(className, atLevel, abilityScores)[kind],
      (atLevel) => highestSpellLevel(className, atLevel),
    );
  const curatedKnownSpells = (curated?.knownSpells || [])
    .map((entry) => resolveAuthoredSpellEntry(entry, eligibleAuthoredSpells, template.name))
    .filter((id): id is string => id !== null)
    .filter((id) => validSpells.has(id));
  const curatedPreparedSpells = (curated?.preparedSpells || [])
    .map((entry) => resolveAuthoredSpellEntry(entry, eligibleAuthoredSpells, template.name))
    .filter((id): id is string => id !== null)
    .filter((id) => validSpells.has(id));
  const knownCandidates =
    characterClass!.id === 'wizard'
      ? uniqueSpellIds([...curatedKnownSpells, ...curatedPreparedSpells])
      : curatedKnownSpells;
  const knownSpells = selectSpellIds(knownCandidates, learned(ordered, 'known'), quotas.known);
  const preparedCandidates =
    characterClass!.id === 'wizard'
      ? curatedPreparedSpells.filter((id) => knownSpells.includes(id))
      : curatedPreparedSpells;
  const preparedFrom =
    characterClass!.id === 'wizard'
      ? knownSpells.flatMap((id) => eligibleAuthoredSpells.find((spell) => spell.id === id) ?? [])
      : ordered;
  const preparedSpells = selectSpellIds(
    preparedCandidates,
    learned(preparedFrom, 'prepared'),
    quotas.prepared,
  );

  return {
    cantrips,
    knownSpells,
    preparedSpells,
    spellSlots: getSpellSlots(className, level),
  };
}

export interface StarterEquipmentRecord {
  item_name: string;
  item_type: string;
  quantity: number;
  equipped: boolean;
  weight?: number;
  description?: string;
}

export interface StarterInventoryRecord {
  name: string;
  item_type: 'trinket';
  quantity: number;
  weight: number;
  description: string;
  is_equipped: boolean;
}

function templateEquipmentItem(item: StarterTemplateEquipmentInput): StarterTemplateEquipment {
  return typeof item === 'string' ? { name: item } : item;
}

function customItemDescription(item: StarterTemplateEquipment): string {
  return (
    item.description?.trim() || `A campaign-specific item from the starter template: ${item.name}.`
  );
}

function templateEquipmentKey(item: StarterTemplateEquipment): string {
  const equipment = resolveEquipmentByName(item.name);
  return equipment ? `srd:${equipment.id}` : `custom:${normalizeEquipmentLookupKey(item.name)}`;
}

const QUIVER_WITH_ARROWS_KEY = normalizeEquipmentLookupKey('quiver with 20 arrows');
const CASE_WITH_BOLTS_KEY = normalizeEquipmentLookupKey('case with 20 crossbow bolts');

function resolvedTemplateEquipment(
  equipmentNames: StarterTemplateEquipmentInput[] = [],
): Array<{ item: StarterTemplateEquipment; equipment: ReturnType<typeof resolveEquipmentByName> }> {
  return equipmentNames.filter(Boolean).flatMap((item) => {
    const templateItem = templateEquipmentItem(item);
    const equipment = resolveEquipmentByName(templateItem.name);
    const resolved = [{ item: templateItem, equipment }];
    const lookupKey = normalizeEquipmentLookupKey(templateItem.name);

    // The template phrase describes a bundle. Keep the quiver as flavor when
    // the SRD has one, but make the 20 arrows a real equipment row.
    if (lookupKey === QUIVER_WITH_ARROWS_KEY) {
      const quiver = resolveEquipmentByName('quiver');
      if (quiver) resolved.push({ item: { name: quiver.name }, equipment: quiver });
    }

    // Same for the bolt case: the 20 bolts are the real equipment row, and the
    // case stays as flavor. (#268: the case alone left crossbows with no ammo.)
    if (lookupKey === CASE_WITH_BOLTS_KEY) {
      const boltCase = resolveEquipmentById('case-crossbow-bolt');
      if (boltCase) resolved.push({ item: { name: boltCase.name }, equipment: boltCase });
    }

    return resolved;
  });
}

function explicitEntryQuantity(item: StarterTemplateEquipment): number | undefined {
  const quantity = item.quantity;
  return typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity > 0
    ? quantity
    : undefined;
}

/**
 * Ammunition bundles carry their round count in the catalog name
 * ("Arrows (20)"). The combat spend decrements one round per shot, so the
 * seeded row must carry the count, not one bundle (#1096).
 */
function ammunitionBundleQuantity(
  equipment: ReturnType<typeof resolveEquipmentByName>,
): number | undefined {
  if (!equipment) return undefined;
  const match = /\((\d+)\)\s*$/.exec(equipment.name);
  if (!match || !/arrow|bolt/i.test(equipment.name)) return undefined;
  const quantity = Number(match[1]);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : undefined;
}

/**
 * "two shortswords" is the pair of the 2014 kits, not one weapon (#1025): the row has the name of the
 * catalog. An item that is not in the catalog keeps its words, "two torches", and is one row.
 */
const pairQuantity = (
  item: StarterTemplateEquipment,
  equipment: ReturnType<typeof resolveEquipmentByName>,
): number | undefined => (equipment && /^\s*two\s/i.test(item.name) ? 2 : undefined);

/** Transform template items into the validated character_equipment shape. */
export function transformStarterEquipment(
  equipmentNames: StarterTemplateEquipmentInput[] = [],
): StarterEquipmentRecord[] {
  const records = new Map<string, StarterEquipmentRecord>();
  let weaponCount = 0;

  for (const { item, equipment } of resolvedTemplateEquipment(equipmentNames)) {
    const key = templateEquipmentKey(item);
    const contributed =
      explicitEntryQuantity(item) ??
      ammunitionBundleQuantity(equipment) ??
      pairQuantity(item, equipment) ??
      1;
    const existing = records.get(key);
    if (existing) {
      existing.quantity += contributed;
      continue;
    }

    const shouldEquip = equipment
      ? equipment.category === 'armor' ||
        equipment.category === 'shield' ||
        (equipment.category === 'weapon' && weaponCount++ < 2)
      : false;

    records.set(key, {
      item_name: equipment?.name || item.name,
      item_type: equipment?.category || 'trinket',
      quantity: contributed,
      equipped: shouldEquip,
      ...(equipment ? {} : { description: customItemDescription(item), weight: 0 }),
    });
  }

  return [...records.values()];
}

/** Build first-class inventory rows for campaign flavor items. */
export function transformStarterInventory(
  equipmentNames: StarterTemplateEquipmentInput[] = [],
): StarterInventoryRecord[] {
  const records = new Map<string, StarterInventoryRecord>();
  for (const { item, equipment } of resolvedTemplateEquipment(equipmentNames)) {
    if (equipment) continue;
    const key = normalizeEquipmentLookupKey(item.name);
    const contributed = explicitEntryQuantity(item) ?? 1;
    const existing = records.get(key);
    if (existing) {
      existing.quantity += contributed;
      continue;
    }
    records.set(key, {
      name: item.name,
      item_type: 'trinket',
      quantity: contributed,
      weight: 0,
      description: customItemDescription(item),
      is_equipped: false,
    });
  }
  return [...records.values()];
}

function goldInKit(kit: StarterTemplateEquipmentInput[]): number {
  return splitBareGold(kit.filter(Boolean).map((entry) => templateEquipmentItem(entry).name))
    .bareGold;
}

/**
 * The gold a premade hero starts with: the gold of the 2014 background (#2136). Without it the
 * purse is 0 and the engine refuses every payment. A kit with its own "15 gp" line keeps that
 * amount instead: the server moves such a line to the purse (#971).
 */
export function starterBackgroundGold(template: StarterCharacterTemplateLike): number {
  if (goldInKit(template.equipment ?? []) > 0) return 0;
  const name = template.background?.trim().toLowerCase();
  const background = lookupBackgrounds.find((entry) => entry.name.toLowerCase() === name);
  return goldInKit(background?.equipment ?? []);
}

/**
 * A Dragonborn keeps the ancestor as the subrace (#2327). For a template that names none, the kit
 * can: a "bronze dragon scale" makes a Bronze Dragonborn, a "blue dragonfly brooch" nothing. With neither, the hero has no ancestor.
 */
function starterSubrace(template: StarterCharacterTemplateLike): string | null {
  if (template.subrace || template.race.trim().toLowerCase() !== 'dragonborn') {
    return template.subrace || null;
  }
  const colors = (template.equipment ?? [])
    .filter(Boolean)
    .map((entry) => /(\w+) dragon(?!fl)/i.exec(templateEquipmentItem(entry).name)?.[1]);
  const ancestor = dragonAncestorIn(...colors);
  return ancestor ? `${ancestor.dragon} Dragonborn` : null;
}

export function buildStarterCharacterSeed(
  template: StarterCharacterTemplateLike,
  campaignId: string,
): StarterCharacterCreatePayload {
  const abilityScores = getAbilityScores(template);
  const level = Math.max(1, template.level || 1);
  const portraitUrl =
    getTemplateValue<string | null>(template, 'portraitUrl', 'portrait_url') || null;
  const cardImageUrl =
    getTemplateValue<string | null>(template, 'cardImageUrl', 'card_image_url') || null;
  const spellSeed = buildStarterSpellSeed(template, abilityScores);
  const skills = template.skills || [];
  const languages = template.languages || [];
  const equipment = transformStarterEquipment(template.equipment || []);
  const inventoryItems = transformStarterInventory(template.equipment || []);

  return {
    name: template.name,
    race: template.race,
    subrace: starterSubrace(template),
    class: template.class,
    subclass: template.subclass || null,
    level,
    background: template.background || null,
    backstory_elements: template.adaptedBackstory ?? template.adapted_backstory ?? null,
    description: template.description ?? template.tagline ?? null,
    campaign_id: campaignId,
    ...(template.id ? { starter_template_id: template.id } : {}),
    skill_proficiencies: skills.join(', '),
    languages,
    image_url: portraitUrl,
    avatar_url: portraitUrl,
    background_image: cardImageUrl,
    cantrips: spellSeed.cantrips.join(', '),
    known_spells: spellSeed.knownSpells.join(', '),
    prepared_spells: spellSeed.preparedSpells.join(', '),
    // #617: the legacy characters.spell_slots JSONB is no longer written;
    // character_spell_slots is the single source of truth (#2459).
    total_level: level,
    // #620: HP and armour class are server-computed; the seed sends inputs
    // (ability scores, class, equipment) only.
    stats: {
      ...abilityScores,
    },
    equipment,
    gold_pieces: starterBackgroundGold(template),
    ...(inventoryItems.length > 0 ? { inventory_items: inventoryItems } : {}),
  };
}

/** Create a starter character through the caller's authenticated data API. */
export function seedStarterCharacter(
  template: StarterCharacterTemplateLike,
  campaignId: string,
  createCharacter: CreateStarterCharacter,
): Promise<{ id: string }> {
  return createCharacter(buildStarterCharacterSeed(template, campaignId));
}
