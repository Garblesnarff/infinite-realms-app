/**
 * Character Routes for Elysia
 *
 * Provides character-related API endpoints:
 * - GET /v1/characters - List all characters
 * - POST /v1/characters - Create character
 * - GET /v1/characters/:id - Get single character
 * - PUT /v1/characters/:id - Update character
 * - DELETE /v1/characters/:id - Delete character
 * - GET /v1/characters/:id/export - Download a character as JSON
 * - POST /v1/characters/import - Create a character from an export
 * - GET /v1/characters/:id/spells - Get character spells
 * - POST /v1/characters/:id/spells - Save character spells
 *
 * Ported from /server/src/routes/v1/characters.ts
 */

/* eslint-disable max-lines */
import { TRPCError } from '@trpc/server';
import { and, count, eq, gt, inArray, or } from 'drizzle-orm';
import { Elysia, t } from 'elysia';

import {
  buildCharacterExport,
  CHARACTER_EXPORT_FORMAT,
  CHARACTER_EXPORT_VERSION,
  NON_PORTABLE_CHARACTER_KEYS,
} from './character-json.js';
import { db } from '../../../../db/client';
import {
  characterEquipment,
  characterSpells,
  characters,
  combatEncounters,
  combatParticipants,
  inventoryItems,
  spells,
} from '../../../../db/schema/index';
import { abilityModifier } from '../../../../shared/ability-modifier';
import { checkHeroName } from '../../../../shared/hero-name';
import { sql } from '../../lib/db.js';
import { BusinessLogicError, NotFoundError, ValidationError } from '../../lib/errors.js';
import {
  legendPlanRefusal,
  premadeIdentityRefusal,
  type LegendRefusal,
} from '../../lib/legend-gate.js';
import { logger } from '../../lib/logger.js';
import { requireAuth } from '../../middleware/auth.js';
import { CampaignService } from '../../services/campaign-service.js';
import { CharacterSpellService } from '../../services/character/character-spell-service.js';
import { envelopeInspiration } from '../../services/character-envelope.js';
import { CharacterService } from '../../services/character-service.js';
import { SpellSlotDataAccess } from '../../services/spell-slots/spell-slot-data-access.js';

import type { Character, CharacterHitDice, CharacterStats } from '../../../../db/schema/index';

/**
 * Overlay the engine's spell-slot table onto the sheet-facing character
 * payload. The `character_spell_slots` table is the single source of truth for
 * slot usage (#2459); the legacy `characters.spell_slots` JSONB is no longer
 * read anywhere (#2598). A character with no slot rows reports no stored slots:
 * the sheet falls back to its class-calculated totals, which is also the state
 * the engine derives from the progression table on that character's first cast.
 * Rows for legacy characters are seeded by the 20261005 backfill migration.
 */
export async function overlayEngineSpellSlots(
  mapped: Record<string, unknown> | null,
  characterId: string,
  userId: string,
): Promise<Record<string, unknown> | null> {
  if (!mapped) return mapped;
  const { slots } = await SpellSlotDataAccess.getCharacterSpellSlots(characterId, userId);
  return {
    ...mapped,
    spell_slots: Object.fromEntries(
      slots.map((slot) => [
        slot.spellLevel,
        { max: slot.totalSlots, current: slot.totalSlots - slot.usedSlots },
      ]),
    ),
  };
}

/**
 * Overlay the character's out-of-combat conditions onto the sheet-facing character
 * payload. `character_conditions` is the single source of truth outside combat (#218
 * step 4); without this the sheet's Conditions panel always showed "None" (GP-014).
 */
export async function overlayCharacterConditions(
  mapped: Record<string, unknown> | null,
  characterId: string,
): Promise<Record<string, unknown> | null> {
  if (!mapped) return mapped;
  // Best-effort enrichment: a conditions lookup failure (or a test double that
  // stubs the db client away, e.g. #2598's wire tests) must not 500 the whole
  // character read — the sheet renders "None" when conditions are absent.
  try {
    const { getActiveCharacterConditions } = await import('../../services/dm/story-conditions.js');
    return {
      ...mapped,
      conditions: await getActiveCharacterConditions(characterId),
    };
  } catch (error) {
    // prettier-ignore
    logger.warn({ err: error, characterId }, 'overlayCharacterConditions lookup failed; serving character without conditions');
    return mapped;
  }
}

/**
 * Overlay the character's server-side concentration onto the sheet-facing
 * character payload. `character_concentration` is the single source of truth
 * (#709): without this the sheet only ever saw the client-managed
 * `activeConcentration`, so a spell cast through the DM turn never showed an
 * indicator. Best-effort like the conditions overlay: a lookup failure must
 * not 500 the whole character read.
 */
export async function overlayCharacterConcentration(
  mapped: Record<string, unknown> | null,
  characterId: string,
): Promise<Record<string, unknown> | null> {
  if (!mapped) return mapped;
  try {
    const { getConcentration } = await import('../../services/combat/concentration-service.js');
    const current = await getConcentration(characterId);
    return {
      ...mapped,
      concentration: current ? { spellName: current.spellName, spellId: current.spellId } : null,
    };
  } catch (error) {
    // prettier-ignore
    logger.warn({ err: error, characterId }, 'overlayCharacterConcentration lookup failed; serving character without concentration');
    return mapped;
  }
}

/**
 * Validation schema for character operations
 */
const characterSchema = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  description: t.Optional(t.Nullable(t.String())),
  race: t.Optional(t.Nullable(t.String())),
  subrace: t.Optional(t.Nullable(t.String())),
  class: t.Optional(t.Nullable(t.String())),
  subclass: t.Optional(t.Nullable(t.String())),
  level: t.Optional(t.Number({ minimum: 1, maximum: 20 })),
  alignment: t.Optional(t.Nullable(t.String())),
  experience_points: t.Optional(t.Number({ minimum: 0 })),
  image_url: t.Optional(t.Nullable(t.String())),
  avatar_url: t.Optional(t.Nullable(t.String())),
  appearance: t.Optional(t.Nullable(t.String())),
  personality_traits: t.Optional(t.Nullable(t.String())),
  personality_notes: t.Optional(t.Nullable(t.String())),
  backstory_elements: t.Optional(t.Nullable(t.String())),
  background: t.Optional(t.Nullable(t.String())),
  background_image: t.Optional(t.Nullable(t.String())),
  theme: t.Optional(t.Nullable(t.String())),
  session_notes: t.Optional(t.Nullable(t.String())),
  campaign_id: t.Optional(t.Nullable(t.String())),
  // #1344: set by the premade path only. The server trusts it only when it names a
  // starter template whose class, race and level match the body.
  starter_template_id: t.Optional(t.Nullable(t.String({ maxLength: 64 }))),
  skill_proficiencies: t.Optional(t.Nullable(t.String())),
  expertise_proficiencies: t.Optional(t.Nullable(t.String())),
  tool_proficiencies: t.Optional(t.Nullable(t.String())),
  saving_throw_proficiencies: t.Optional(t.Nullable(t.String())),
  languages: t.Optional(t.Array(t.String())),
  cantrips: t.Optional(t.Nullable(t.String())),
  known_spells: t.Optional(t.Nullable(t.String())),
  prepared_spells: t.Optional(t.Nullable(t.String())),
  ritual_spells: t.Optional(t.Nullable(t.String())),
  spell_slots: t.Optional(t.Any()),
  pact_slots: t.Optional(t.Any()),
  active_concentration: t.Optional(t.Nullable(t.String())),
  class_features: t.Optional(t.Any()),
  enhancement_selections: t.Optional(t.Any()),
  fighting_styles: t.Optional(t.Any()),
  // #901: the *_pieces columns are integers — a fractional value must fail
  // validation (422) here instead of throwing at the insert (500).
  copper_pieces: t.Optional(t.Integer()),
  silver_pieces: t.Optional(t.Integer()),
  electrum_pieces: t.Optional(t.Integer()),
  gold_pieces: t.Optional(t.Integer()),
  platinum_pieces: t.Optional(t.Integer()),
  damage_resistances: t.Optional(t.Any()),
  damage_immunities: t.Optional(t.Any()),
  damage_vulnerabilities: t.Optional(t.Any()),
  vision_types: t.Optional(t.Array(t.String())),
  obscurement: t.Optional(t.Nullable(t.String())),
  is_hidden: t.Optional(t.Boolean()),
  stealth_check_bonus: t.Optional(t.Number()),
  class_levels: t.Optional(t.Any()),
  total_level: t.Optional(t.Number({ minimum: 1 })),
  stats: t.Optional(
    t.Object({
      strength: t.Optional(t.Number({ minimum: 1, maximum: 30 })),
      dexterity: t.Optional(t.Number({ minimum: 1, maximum: 30 })),
      constitution: t.Optional(t.Number({ minimum: 1, maximum: 30 })),
      intelligence: t.Optional(t.Number({ minimum: 1, maximum: 30 })),
      wisdom: t.Optional(t.Number({ minimum: 1, maximum: 30 })),
      charisma: t.Optional(t.Number({ minimum: 1, maximum: 30 })),
      armor_class: t.Optional(t.Number({ minimum: 0 })),
      max_hit_points: t.Optional(t.Number({ minimum: 0 })),
      current_hit_points: t.Optional(t.Number({ minimum: 0 })),
      temporary_hit_points: t.Optional(t.Number({ minimum: 0 })),
      initiative_bonus: t.Optional(t.Number()),
      speed: t.Optional(t.Number({ minimum: 0 })),
    }),
  ),
  equipment: t.Optional(
    t.Array(
      t.Object({
        id: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
        item_name: t.String({ minLength: 1 }),
        item_type: t.Optional(t.String()),
        quantity: t.Optional(t.Number({ minimum: 0 })),
        equipped: t.Optional(t.Boolean()),
        is_magic: t.Optional(t.Boolean()),
        magic_bonus: t.Optional(t.Number()),
        magic_properties: t.Optional(t.Nullable(t.String())),
        requires_attunement: t.Optional(t.Boolean()),
        is_attuned: t.Optional(t.Boolean()),
        attunement_requirements: t.Optional(t.Nullable(t.String())),
        magic_item_type: t.Optional(t.Nullable(t.String())),
        magic_item_rarity: t.Optional(t.Nullable(t.String())),
        magic_effects: t.Optional(t.Nullable(t.String())),
      }),
    ),
  ),
  inventory_items: t.Optional(
    t.Array(
      t.Object({
        name: t.String({ minLength: 1 }),
        item_type: t.String({ minLength: 1 }),
        quantity: t.Optional(t.Number({ minimum: 0 })),
        weight: t.Optional(t.Number({ minimum: 0 })),
        description: t.Optional(t.Nullable(t.String())),
        is_equipped: t.Optional(t.Boolean()),
        is_attuned: t.Optional(t.Boolean()),
        requires_attunement: t.Optional(t.Boolean()),
        properties: t.Optional(t.Nullable(t.String())),
      }),
    ),
  ),
});

/** #1344: how a hero was made. Set by the server only; the body never sets it. */
type CharacterOrigin = 'starter' | 'custom' | 'import';

/** The origin decided for a create body, and the premade it names when the origin is 'starter'. */
interface CreateOrigin {
  origin: CharacterOrigin;
  template: { id: string; title: string } | null;
}

const STARTER_TEMPLATE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A premade hero is 'starter' only when the body names a real starter template and its
 * class, race and level match that template row. Anything else is 'custom', so a Free
 * player who changes the class of a premade gets the Legend gate. Throws on a database
 * error; the caller turns that into a 503.
 */
async function originForCreateBody(body: typeof characterSchema.static): Promise<CreateOrigin> {
  const templateId = body.starter_template_id;
  if (!templateId || !STARTER_TEMPLATE_ID.test(templateId))
    return { origin: 'custom', template: null };
  const rows = (await sql`
    SELECT name, class, race, level FROM starter_character_templates WHERE id = ${templateId} LIMIT 1
  `) as Array<{ name: string; class: string; race: string; level: number | null }>;
  const row = rows[0];
  if (!row) return { origin: 'custom', template: null };
  const matches =
    body.class === row.class && body.race === row.race && (body.level ?? 1) === (row.level ?? 1);
  return matches
    ? { origin: 'starter', template: { id: templateId, title: row.name } }
    : { origin: 'custom', template: null };
}

/**
 * #1741: a premade start may carry the name its player typed. The rule is the shared one
 * (shared/hero-name.ts). The premade's own title always passes, so a start with no typed name
 * is never refused. Returns the refusal message, or null when the name is allowed.
 */
function heroNameRefusal(name: string, title: string): string | null {
  if (name === title) return null;
  const check = checkHeroName(name, title);
  if (!check.ok) return check.message;
  return check.name === name ? null : 'Use a name without spaces at either end.';
}

/**
 * The Legend gate for hero creation (#1239, #1344). A starter hero is free. A custom or
 * imported hero needs a paid plan.
 */
async function legendGateRefusal(
  userId: string,
  origin: CharacterOrigin,
): Promise<LegendRefusal | null> {
  if (origin === 'starter') return null;
  return legendPlanRefusal(userId, 'Creating your own hero is a Legend feature');
}

/**
 * The one writer for a new character: the wizard's POST and the JSON import both land here.
 */
async function createCharacterFromBody(
  userId: string,
  body: typeof characterSchema.static,
  created: CreateOrigin,
  heroId?: string,
): Promise<Character> {
  const character = await CharacterService.create(
    userId,
    {
      ...(heroId ? { id: heroId } : {}),
      origin: created.origin,
      // #1741: only a verified premade start records its template and title.
      starterTemplateId: created.template?.id ?? null,
      starterTitle: created.template?.title ?? null,
      name: body.name,
      description: body.description,
      race: body.race,
      subrace: body.subrace,
      class: body.class,
      level: body.level,
      alignment: body.alignment,
      experiencePoints: body.experience_points,
      imageUrl: body.image_url,
      avatarUrl: body.avatar_url,
      appearance: body.appearance,
      personalityTraits: body.personality_traits,
      personalityNotes: body.personality_notes,
      backstoryElements: body.backstory_elements,
      background: body.background,
      backgroundImage: body.background_image,
      theme: body.theme,
      sessionNotes: body.session_notes,
      campaignId: body.campaign_id,
      skillProficiencies: body.skill_proficiencies,
      expertiseProficiencies: body.expertise_proficiencies,
      toolProficiencies: body.tool_proficiencies,
      savingThrowProficiencies: body.saving_throw_proficiencies,
      languages: body.languages,
      cantrips: body.cantrips,
      knownSpells: body.known_spells,
      preparedSpells: body.prepared_spells,
      ritualSpells: body.ritual_spells,
      // #617: the legacy characters.spell_slots JSONB is no longer written;
      // character_spell_slots is the single source of truth (#2459).
      pactSlots: body.pact_slots,
      activeConcentration: body.active_concentration,
      classFeatures: body.class_features,
      enhancementSelections: body.enhancement_selections,
      fightingStyles: body.fighting_styles,
      copperPieces: body.copper_pieces,
      silverPieces: body.silver_pieces,
      electrumPieces: body.electrum_pieces,
      goldPieces: body.gold_pieces,
      platinumPieces: body.platinum_pieces,
      damageResistances: body.damage_resistances,
      damageImmunities: body.damage_immunities,
      damageVulnerabilities: body.damage_vulnerabilities,
      visionTypes: body.vision_types,
      obscurement: body.obscurement,
      isHidden: body.is_hidden,
      stealthCheckBonus: body.stealth_check_bonus,
      classLevels: body.class_levels,
      totalLevel: body.total_level,
    },
    body.stats
      ? {
          strength: body.stats.strength,
          dexterity: body.stats.dexterity,
          constitution: body.stats.constitution,
          intelligence: body.stats.intelligence,
          wisdom: body.stats.wisdom,
          charisma: body.stats.charisma,
          armorClass: body.stats.armor_class,
          maxHitPoints: body.stats.max_hit_points,
          currentHitPoints: body.stats.current_hit_points,
          temporaryHitPoints: body.stats.temporary_hit_points,
          initiativeBonus: body.stats.initiative_bonus,
          speed: body.stats.speed,
        }
      : undefined,
    body.equipment,
    body.inventory_items,
    // #829/#1019: a create body can carry the character's subclass — the
    // starter template seeder sends the template's subclass column this
    // way. CharacterService.create applies it as part of the creation
    // itself (recorded before the stats computation and the feature
    // grant), so a body-carried subclass produces the same end state as
    // one chosen afterwards through SubclassService.setSubclass. Below
    // the class's choice level, with no subclass, or with a name the
    // subclass table does not know (JSON import and backup restore can
    // carry those), the character is created exactly as before.
    body.subclass,
  );

  return character;
}

/**
 * What an import accepts: the wizard's own body, without the fields that link a character to a
 * campaign or hold engine-owned slot state. The handler never reads ids, owner ids or sharing
 * flags: `createCharacterFromBody` copies named fields only, and the owner is the caller.
 */
const characterImportSchema = t.Object({
  format: t.Literal(CHARACTER_EXPORT_FORMAT),
  version: t.Literal(CHARACTER_EXPORT_VERSION),
  exported_at: t.Optional(t.String()),
  character: t.Omit(characterSchema, [...NON_PORTABLE_CHARACTER_KEYS], {
    additionalProperties: false,
  }),
});

const updateCharacterSchema = t.Partial(characterSchema);

/**
 * #2327: the wizard names the id of its new hero, and sends the same one again when the answer was
 * lost. The second request then gets the hero that the first one made.
 */
const createCharacterSchema = t.Composite([
  characterSchema,
  t.Object({ hero_id: t.Optional(t.String({ format: 'uuid' })) }),
]);

/** Whether the database refused an insert because the row is there. Drizzle wraps the error. */
function rowIsThere(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === '23505') return true;
  }
  return false;
}

const omitUndefined = <T extends Record<string, unknown>>(record: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  ) as Partial<T>;

/**
 * Parse spell strings stored in the database
 * Handles comma-separated values, JSON arrays, and null values
 */
function parseSpellString(value: string | string[] | null): string[] {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [value];
    } catch {
      return value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

/**
 * Map character object from database/service (camelCase) to API (snake_case)
 * for backward compatibility with frontend.
 *
 * Exported for `__tests__/character-api-shape.test.ts`, which pins the fields
 * the frontend needs to reconstruct a character sheet — a field silently
 * missing here is invisible until a stat comes out wrong (issue #1827).
 */
export function mapCharacterToApi(
  character: Character & { stats?: CharacterStats; hitDice?: CharacterHitDice[] },
): Record<string, unknown> | null {
  if (!character) return null;

  return {
    id: character.id,
    name: character.name,
    // #1741: the premade's title, shown after the hero's name as "Mara, the Seeker".
    starter_title: character.starterTitle ?? null,
    starter_template_id: character.starterTemplateId ?? null,
    description: character.description,
    race: character.race,
    subrace: character.subrace,
    class: character.class,
    level: character.level,
    alignment: character.alignment,
    experience_points: character.experiencePoints,
    background: character.background,
    skill_proficiencies: character.skillProficiencies,
    expertise_proficiencies: character.expertiseProficiencies,
    // Both columns are accepted on create and update (see characterSchema) but
    // were never returned, so no client could read back a character's tool or
    // saving-throw proficiencies — the saving-throw half of issue #1827.
    tool_proficiencies: character.toolProficiencies,
    saving_throw_proficiencies: character.savingThrowProficiencies,
    languages: character.languages,
    image_url: character.imageUrl,
    avatar_url: character.avatarUrl,
    background_image: character.backgroundImage,
    appearance: character.appearance,
    personality_traits: character.personalityTraits,
    personality_notes: character.personalityNotes,
    // #1508: the engine-owned Inspiration flag. A character with no key in its envelope is not held.
    inspiration: envelopeInspiration(character.personalityNotes),
    backstory_elements: character.backstoryElements,
    theme: character.theme,
    session_notes: character.sessionNotes,
    cantrips: character.cantrips,
    known_spells: character.knownSpells,
    prepared_spells: character.preparedSpells,
    ritual_spells: character.ritualSpells,
    spell_slots: character.spellSlots,
    pact_slots: character.pactSlots,
    active_concentration: character.activeConcentration,
    // #264: the rows the rest system writes; the sheet aggregates them into
    // hitDice { total, remaining, type }.
    hit_dice: character.hitDice?.map((hd) => ({
      id: hd.id,
      character_id: hd.characterId,
      class_name: hd.className,
      die_type: hd.dieType,
      total_dice: hd.totalDice,
      used_dice: hd.usedDice,
    })),
    class_features: character.classFeatures,
    enhancement_selections: character.enhancementSelections,
    fighting_styles: character.fightingStyles,
    copper_pieces: character.copperPieces,
    silver_pieces: character.silverPieces,
    electrum_pieces: character.electrumPieces,
    gold_pieces: character.goldPieces,
    platinum_pieces: character.platinumPieces,
    damage_resistances: character.damageResistances,
    damage_immunities: character.damageImmunities,
    damage_vulnerabilities: character.damageVulnerabilities,
    class_levels: character.classLevels,
    total_level: character.totalLevel,
    vision_types: character.visionTypes,
    obscurement: character.obscurement,
    is_hidden: character.isHidden,
    stealth_check_bonus: character.stealthCheckBonus,
    campaign_id: character.campaignId,
    user_id: character.userId,
    owner_id: character.ownerId,
    is_public: character.isPublic,
    sharing_mode: character.sharingMode,
    folder_id: character.folderId,
    created_at: character.createdAt,
    updated_at: character.updatedAt,
    stats: character.stats
      ? {
          id: character.stats.id,
          character_id: character.stats.characterId,
          strength: character.stats.strength,
          dexterity: character.stats.dexterity,
          constitution: character.stats.constitution,
          intelligence: character.stats.intelligence,
          wisdom: character.stats.wisdom,
          charisma: character.stats.charisma,
          armor_class: character.stats.armorClass,
          max_hit_points: character.stats.maxHitPoints,
          current_hit_points: character.stats.currentHitPoints,
          temporary_hit_points: character.stats.temporaryHitPoints,
          // #2517: the single truth for "dead" — /app/characters lists a
          // fallen character read-only and the sheet opens on the end state.
          vital_state: character.stats.vitalState,
          died_at: character.stats.diedAt,
          initiative_bonus: character.stats.initiativeBonus,
          speed: character.stats.speed,
          created_at: character.stats.createdAt,
          updated_at: character.stats.updatedAt,
        }
      : undefined,
  };
}

export const charactersRoutes = new Elysia({ prefix: '/v1/characters' })
  .use(requireAuth)
  /**
   * Centralized character ownership verification
   */
  // ⚠️ Must be .resolve(), not .derive(): Elysia runs derive() in the
  // transform phase, before resolve() (which requireAuth uses) populates
  // `user` in beforeHandle. A derive() here always sees user === undefined,
  // so the ownership fetch is silently skipped and every /:id request 404s.
  .resolve({ as: 'scoped' }, async ({ user, params }) => {
    let character = null;
    if (user && params?.id) {
      // 🛡️ Sentinel: Fetch character once in derive block to avoid double-fetching.
      // CharacterService.getById verifies dual-ownership (userId OR ownerId).
      character = await CharacterService.getById(params.id, user.userId);
    }

    return { character };
  })
  .onBeforeHandle(({ params, character, set }) => {
    if (params?.id && !character) {
      // 🛡️ Sentinel: Return 404 for unauthorized access to prevent existence leakage.
      set.status = 404;
      return { error: 'Character not found' };
    }
  })

  /**
   * GET /v1/characters
   * List all characters for the authenticated user
   */
  .get(
    '/',
    async ({ user, query }) => {
      try {
        // 🛡️ Sentinel: Use CharacterService.listForUser which correctly checks
        // both userId AND ownerId for comprehensive character access.
        const characters = await CharacterService.listForUser(user!.userId, query.campaign_id);
        // The list feeds sheet-facing payloads too, so each entry gets the same
        // engine-slot overlay as the single-character read (#2598).
        return Promise.all(
          (characters || []).map((c) =>
            overlayEngineSpellSlots(
              mapCharacterToApi(c as Character & { stats?: CharacterStats }),
              (c as Character).id,
              user!.userId,
            ),
          ),
        );
      } catch (error) {
        logger.error({ msg: 'CHARACTERS_LIST error', error });
        throw error;
      }
    },
    {
      query: t.Object({ campaign_id: t.Optional(t.String()) }),
    },
  )

  /**
   * POST /v1/characters
   * Create a new character
   */
  .post(
    '/',
    async ({ body, set, user }) => {
      try {
        if (body.campaign_id) {
          const campaign = await CampaignService.getById(body.campaign_id, user!.userId);
          if (!campaign) {
            set.status = 404;
            return { error: 'Campaign not found' };
          }
        }

        // #1344: the server decides the origin and the gate; the client never sends either.
        let origin: CreateOrigin;
        try {
          origin = await originForCreateBody(body);
        } catch (error) {
          // The starter catalog, not the plan: its own code, so a client can tell them apart.
          logger.error({ msg: 'CHARACTER_CREATE starter lookup failed', error });
          set.status = 503;
          return { error: 'Starter catalog unavailable. Try again.', code: 'CATALOG_UNAVAILABLE' };
        }
        // #1741: a premade start's typed name follows the shared rule, checked on the server too.
        if (origin.origin === 'starter' && origin.template) {
          const nameRefusal = heroNameRefusal(body.name, origin.template.title);
          if (nameRefusal) {
            set.status = 400;
            return { error: nameRefusal, code: 'HERO_NAME_INVALID' };
          }
        }
        const refusal = await legendGateRefusal(user!.userId, origin.origin);
        if (refusal) {
          set.status = refusal.status;
          return refusal.body;
        }

        const { hero_id: heroId, ...hero } = body;
        const alreadySaved = async () => {
          const saved = heroId && (await CharacterService.getById(heroId, user!.userId));
          return saved ? { ...mapCharacterToApi(saved), already_saved: true } : null;
        };
        const before = await alreadySaved();
        if (before) return before;
        try {
          const character = await createCharacterFromBody(user!.userId, hero, origin, heroId);
          set.status = 201;
          return mapCharacterToApi(character as Character & { stats?: CharacterStats });
        } catch (error) {
          // The first request was still at work when this one came.
          const first = rowIsThere(error) ? await alreadySaved() : null;
          if (!first) throw error;
          return first;
        }
      } catch (error) {
        logger.error({ msg: 'CHARACTER_CREATE error', error });
        // #1233: a stored Metamagic list the Sorcerer level cannot hold is a 400, with the rule.
        if (error instanceof ValidationError) {
          set.status = 400;
          return { error: error.message, code: 'VALIDATION_ERROR' };
        }
        throw error;
      }
    },
    {
      body: createCharacterSchema,
    },
  )

  /**
   * POST /v1/characters/import
   * Create a new character, owned by the caller, from an export file (#319).
   */
  .post(
    '/import',
    async ({ body, set, user }) => {
      // #1344: an import is always 'import' (Legend only), whatever the file says.
      const refusal = await legendGateRefusal(user!.userId, 'import');
      if (refusal) {
        set.status = refusal.status;
        return refusal.body;
      }
      // Whatever the schema let through, a file never links a campaign or sets slot state.
      const character = await createCharacterFromBody(
        user!.userId,
        {
          ...body.character,
          campaign_id: undefined,
          spell_slots: undefined,
          pact_slots: undefined,
          starter_template_id: undefined,
        },
        { origin: 'import', template: null },
      );
      set.status = 201;
      return mapCharacterToApi(character as Character & { stats?: CharacterStats });
    },
    { body: characterImportSchema },
  )

  /**
   * GET /v1/characters/:id
   * Get a single character by ID
   */
  .get('/:id', async ({ character, user }) => {
    // 🛡️ Sentinel: Already verified and fetched by derive/onBeforeHandle
    const resolved = character as (Character & { stats?: CharacterStats }) | null;
    if (!resolved) return null;
    const mapped = mapCharacterToApi(resolved);
    if (!mapped) return mapped;
    // Serve the engine's slot table so the sheet shows the same source the
    // engine spends from (#2459).
    const withSlots = await overlayEngineSpellSlots(mapped, resolved.id, user!.userId);
    const { divineSenseUses, paladinLevelOf } =
      await import('../../services/progression/paladin-features-service.js');
    if (withSlots && paladinLevelOf(resolved) > 0) {
      const sense = await divineSenseUses(resolved.id, user!.userId);
      if (sense) {
        const features = withSlots.class_features;
        withSlots.class_features = {
          ...(features && typeof features === 'object' && !Array.isArray(features) ? features : {}),
          divine_sense: { maxUses: sense.max, currentUses: sense.remaining },
        };
      }
    }
    // Serve the out-of-combat conditions so the sheet's Conditions panel reads the
    // same source the story writer writes (#218 step 4).
    const withConditions = await overlayCharacterConditions(withSlots, resolved.id);
    // Serve the server-side concentration so the sheet's indicator reads the
    // same row the damage path checks (#709).
    return overlayCharacterConcentration(withConditions, resolved.id);
  })

  /**
   * GET /v1/characters/:id/export
   * Download the character as JSON (#319). Owner only: a character shared with the caller
   * through character_permissions is not theirs to export.
   */
  .get('/:id/export', async ({ character, user, set }) => {
    const resolved = character as (Character & { stats?: CharacterStats }) | null;
    if (!resolved || (resolved.userId !== user!.userId && resolved.ownerId !== user!.userId)) {
      set.status = 404;
      return { error: 'Character not found' };
    }
    const equipment = await db
      .select()
      .from(characterEquipment)
      .where(eq(characterEquipment.characterId, resolved.id));
    const inventory = await db
      .select()
      .from(inventoryItems)
      .where(eq(inventoryItems.characterId, resolved.id));
    const payload = buildCharacterExport({
      mapped: mapCharacterToApi(resolved) ?? {},
      characterKeys: Object.keys(characterSchema.properties),
      stats: resolved.stats
        ? (mapCharacterToApi(resolved)?.stats as Record<string, unknown>)
        : null,
      equipment,
      inventory,
    });
    set.headers['content-disposition'] =
      `attachment; filename="character-${resolved.id.slice(0, 8)}.json"`;
    return payload;
  })

  /**
   * PUT /v1/characters/:id
   * Update a character
   */
  .put(
    '/:id',
    async ({ params, body, user, set, character }) => {
      try {
        // #2314: on the Free plan a premade stays who he is.
        const refusal = await premadeIdentityRefusal(user!.userId, character!, {
          name: body.name,
          race: body.race,
          class: body.class,
          level: body.level,
          classLevels: body.class_levels,
          totalLevel: body.total_level,
        });
        if (refusal) {
          set.status = refusal.status;
          return refusal.body;
        }

        const updated = await CharacterService.update(
          params.id,
          user!.userId,
          {
            name: body.name,
            description: body.description,
            race: body.race,
            class: body.class,
            level: body.level,
            alignment: body.alignment,
            experiencePoints: body.experience_points,
            imageUrl: body.image_url,
            avatarUrl: body.avatar_url,
            appearance: body.appearance,
            personalityTraits: body.personality_traits,
            personalityNotes: body.personality_notes,
            backstoryElements: body.backstory_elements,
            background: body.background,
            backgroundImage: body.background_image,
            theme: body.theme,
            sessionNotes: body.session_notes,
            skillProficiencies: body.skill_proficiencies,
            expertiseProficiencies: body.expertise_proficiencies,
            toolProficiencies: body.tool_proficiencies,
            savingThrowProficiencies: body.saving_throw_proficiencies,
            languages: body.languages,
            cantrips: body.cantrips,
            knownSpells: body.known_spells,
            preparedSpells: body.prepared_spells,
            ritualSpells: body.ritual_spells,
            // #617: the legacy characters.spell_slots JSONB is no longer written.
            pactSlots: body.pact_slots,
            activeConcentration: body.active_concentration,
            classFeatures: body.class_features,
            enhancementSelections: body.enhancement_selections,
            fightingStyles: body.fighting_styles,
            copperPieces: body.copper_pieces,
            silverPieces: body.silver_pieces,
            electrumPieces: body.electrum_pieces,
            goldPieces: body.gold_pieces,
            platinumPieces: body.platinum_pieces,
            damageResistances: body.damage_resistances,
            damageImmunities: body.damage_immunities,
            damageVulnerabilities: body.damage_vulnerabilities,
            visionTypes: body.vision_types,
            obscurement: body.obscurement,
            isHidden: body.is_hidden,
            stealthCheckBonus: body.stealth_check_bonus,
            classLevels: body.class_levels,
            totalLevel: body.total_level,
          },
          body.equipment,
        );

        if (!updated) {
          set.status = 404;
          return { error: 'Character not found' };
        }

        return mapCharacterToApi(updated as Character & { stats?: CharacterStats });
      } catch (error) {
        logger.error({ msg: 'CHARACTER_UPDATE error', error });
        // #1233: a stored Metamagic list the Sorcerer level cannot hold is a 400, with the rule.
        if (error instanceof ValidationError) {
          set.status = 400;
          return { error: error.message, code: 'VALIDATION_ERROR' };
        }
        // #1233: a swapped or removed Metamagic list is a 422, with the rule.
        if (error instanceof BusinessLogicError) {
          set.status = 422;
          return { error: error.message, code: 'BUSINESS_LOGIC_ERROR' };
        }
        throw error;
      }
    },
    {
      body: updateCharacterSchema,
    },
  )

  /**
   * POST /v1/characters/:id/damage
   *
   * The out-of-combat damage path. Routed to CharacterVitalsService rather than
   * CharacterService because hit points alone are not the whole story: a character this
   * endpoint reduces to 0 must also come out of the scene unconscious and dying (#1826).
   */
  .post(
    '/:id/damage',
    async ({ params, body, user }) => {
      // One dying transition for every writer: in a live encounter this is the combat path
      // (participant row, sheet mirror, engine line); out of one it is the sheet path (#2518, #2622).
      // Loaded on use: the combat write path is a heavy import chain no other character route needs.
      const { applyNonAttackDamage } = await import('../../services/combat/non-attack-damage.js');
      const { vitals, engineLines, concentration } = await applyNonAttackDamage(
        params.id,
        user!.userId,
        body.amount,
        'damage_taken',
        { critical: body.critical === true, damageType: body.damageType },
      );
      // #709: surface the concentration check so the client can show the CON
      // save that just happened. Absent when the character was not
      // concentrating -- the wire shape is unchanged for everyone else.
      return {
        ...vitals,
        engineLines,
        ...(concentration?.hadConcentration ? { concentration } : {}),
      };
    },
    {
      body: t.Object({
        amount: t.Number({ minimum: 0 }),
        critical: t.Optional(t.Boolean()),
        damageType: t.Optional(
          t.Union([
            t.Literal('acid'),
            t.Literal('bludgeoning'),
            t.Literal('cold'),
            t.Literal('fire'),
            t.Literal('force'),
            t.Literal('lightning'),
            t.Literal('necrotic'),
            t.Literal('piercing'),
            t.Literal('poison'),
            t.Literal('psychic'),
            t.Literal('radiant'),
            t.Literal('slashing'),
            t.Literal('thunder'),
          ]),
        ),
      }),
    },
  )

  /**
   * POST /v1/characters/:id/heal
   *
   * The out-of-combat heal path, mirroring POST /:id/damage. The server adds
   * the amount and clamps to max HP (#214): the client never sends an absolute
   * HP, so a combat or DM HP change made in between is not lost. In a live
   * encounter the participant row is healed (write-through mirrors the sheet).
   */
  .post(
    '/:id/heal',
    async ({ params, body, user }) => {
      const { findLiveParticipant } = await import('../../services/combat/non-attack-damage.js');
      const { CharacterVitalsService } = await import('../../services/character-vitals-service.js');
      const live = body.amount > 0 ? await findLiveParticipant(params.id) : null;
      if (live) {
        const { CombatHPService } = await import('../../services/combat-hp-service.js');
        await CombatHPService.healDamage(
          live.participantId,
          live.encounterId,
          body.amount,
          'healing',
          user!.userId,
        );
      } else {
        await CharacterVitalsService.heal(params.id, user!.userId, body.amount);
      }
      const vitals = await CharacterVitalsService.getVitals(params.id, user!.userId);
      return {
        currentHitPoints: vitals.currentHitPoints,
        temporaryHitPoints: vitals.temporaryHitPoints,
      };
    },
    { body: t.Object({ amount: t.Number({ minimum: 0 }) }) },
  )

  /**
   * POST /v1/characters/:id/temp-hp
   *
   * 2014 5e: temporary hit points do not stack — the server keeps the higher
   * of the current and the new value (#214).
   */
  .post(
    '/:id/temp-hp',
    async ({ params, body, user }) => {
      const { findLiveParticipant } = await import('../../services/combat/non-attack-damage.js');
      const { CharacterVitalsService } = await import('../../services/character-vitals-service.js');
      const live = await findLiveParticipant(params.id);
      if (live) {
        const { CombatHPService } = await import('../../services/combat-hp-service.js');
        const result = await CombatHPService.setTempHP(
          live.participantId,
          live.encounterId,
          body.amount,
          user!.userId,
        );
        return { temporaryHitPoints: result.newTempHp };
      }
      const vitals = await CharacterVitalsService.setTemporaryHitPoints(
        params.id,
        user!.userId,
        body.amount,
      );
      return { temporaryHitPoints: vitals.temporaryHitPoints };
    },
    { body: t.Object({ amount: t.Number({ minimum: 0 }) }) },
  )

  /**
   * POST /v1/characters/:id/spend-inspiration
   *
   * #1414: the engine owns the Inspiration flag. The client arms advantage locally; the
   * roll that consumes it pays here, server-side, by clearing the flag in the personality
   * envelope. A cancelled roll never reaches this route, so it never spends — the
   * prompt's buttons lock down (isRolling) before the spend await, so Cancel cannot
   * fire mid-spend. (Unmounting mid-spend still pays the flag with no roll — the spend
   * already went out.) A flag already false (or unknown) is refused with 409; a
   * view-only reader is refused with 403. Either way the caller rolls without advantage
   * instead of losing the roll.
   */
  .post(
    '/:id/spend-inspiration',
    async ({ params, user, set }) => {
      const result = await CharacterService.spendInspiration(params.id, user!.userId);
      if (!result.success) {
        if (result.reason === 'not_found') {
          set.status = 404;
          return { error: 'Character not found' };
        }
        if (result.reason === 'forbidden') {
          set.status = 403;
          return { error: 'Inspiration cannot be spent by a viewer', reason: 'forbidden' };
        }
        set.status = 409;
        return { error: 'No inspiration to spend', reason: 'no_inspiration' };
      }
      return { inspiration: false };
    },
    { body: t.Object({}) },
  )

  /**
   * POST /v1/characters/:id/second-wind
   *
   * #1576: Second Wind out of combat, on the sheet. The engine rolls 1d10 plus the fighter level,
   * spends the tracked use, heals and mirrors the sheet in one transaction (resolveSheetSecondWind),
   * and returns the numbers the sheet shows. A refusal is a 422 with nothing spent. Like Lay on
   * Hands, a character in an active fight is refused: the bonus action is spent from the combat
   * actions there.
   */
  .post(
    '/:id/second-wind',
    async ({ params, user, set }) => {
      const { resolveSheetSecondWind } =
        await import('../../services/combat/fighter-features-service.js');
      const userId = user!.userId;
      try {
        // Ownership first (RLS is off): only a character the caller owns is looked at further.
        const [owned] = await db
          .select({ id: characters.id })
          .from(characters)
          .where(
            and(
              eq(characters.id, params.id),
              or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
            ),
          )
          .limit(1);
        if (!owned) throw new NotFoundError('Character', params.id);
        const [inFight] = await db
          .select({ encounterId: combatParticipants.encounterId })
          .from(combatParticipants)
          .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
          .where(
            and(
              eq(combatParticipants.characterId, owned.id),
              eq(combatEncounters.status, 'active'),
            ),
          )
          .limit(1);
        if (inFight) {
          throw new BusinessLogicError('Use Second Wind from the combat actions', {
            reason: 'in_combat',
          });
        }
        return await resolveSheetSecondWind({ characterId: params.id, userId });
      } catch (error) {
        if (error instanceof BusinessLogicError) {
          set.status = 422;
          return { error: error.message, code: 'BUSINESS_LOGIC_ERROR', details: error.details };
        }
        throw error;
      }
    },
    { body: t.Object({}) },
  )

  /**
   * POST /v1/characters/:id/level-up
   *
   * #2213: the Level Up button. One level when the XP has reached it, out of combat. The rule
   * and the refusals live in LevelUpService.levelUpWhenReady.
   */
  .post(
    '/:id/level-up',
    async ({ params, user, set }) => {
      const { LevelUpService } = await import('../../services/progression/level-up-service.js');
      try {
        const result = await LevelUpService.levelUpWhenReady(params.id, user!.userId);
        return { newLevel: result.newLevel, hpGained: result.hpIncrease.totalGained };
      } catch (error) {
        if (error instanceof BusinessLogicError) {
          set.status = 422;
          return { error: error.message, code: 'BUSINESS_LOGIC_ERROR', details: error.details };
        }
        throw error;
      }
    },
    { body: t.Object({}) },
  )

  /**
   * POST /v1/characters/:id/level
   *
   * #2232: put the hero at a level, with everything the level gives (LevelUpService.setLevel).
   */
  .post(
    '/:id/level',
    async ({ params, body, user, set }) => {
      const { LevelUpService } = await import('../../services/progression/level-up-service.js');
      try {
        return await LevelUpService.setLevel(params.id, body.level, user!.userId);
      } catch (error) {
        if (error instanceof BusinessLogicError) {
          set.status = 422;
          return { error: error.message, code: 'BUSINESS_LOGIC_ERROR', details: error.details };
        }
        throw error;
      }
    },
    { body: t.Object({ level: t.Integer({ minimum: 1, maximum: 20 }) }) },
  )

  /**
   * GET /v1/characters/:id/level-choices
   *
   * #2232: the choices the hero's levels give and that are not made yet, lowest level first.
   */
  .get('/:id/level-choices', async ({ params, user }) => {
    const { LevelChoiceService } =
      await import('../../services/progression/level-choice-service.js');
    return LevelChoiceService.listOwed(params.id, user!.userId);
  })

  /**
   * POST /v1/characters/:id/level-choices
   *
   * #2232: take one owed choice. The rule and the refusals live in LevelChoiceService.choose.
   */
  .post(
    '/:id/level-choices',
    async ({ params, body, user, set }) => {
      const { LevelChoiceService } =
        await import('../../services/progression/level-choice-service.js');
      try {
        return await LevelChoiceService.choose(params.id, user!.userId, body);
      } catch (error) {
        if (error instanceof BusinessLogicError) {
          set.status = 422;
          return { error: error.message, code: 'BUSINESS_LOGIC_ERROR', details: error.details };
        }
        throw error;
      }
    },
    {
      body: t.Union([
        t.Object({
          kind: t.Union([t.Literal('cantrips'), t.Literal('spells')]),
          level: t.Integer(),
          spellIds: t.Array(t.String({ maxLength: 64 }), { minItems: 1, maxItems: 50 }),
        }),
        t.Object({
          kind: t.Literal('subclass'),
          level: t.Integer(),
          subclassName: t.String({ minLength: 1, maxLength: 100 }),
        }),
        t.Object({
          kind: t.Literal('hunters-prey'),
          level: t.Integer(),
          option: t.Union([
            t.Literal('colossus-slayer'),
            t.Literal('giant-killer'),
            t.Literal('horde-breaker'),
          ]),
        }),
        t.Object({
          kind: t.Literal('invocations'),
          level: t.Integer(),
          options: t.Array(t.String({ maxLength: 64 }), { minItems: 1, maxItems: 8 }),
        }),
        t.Object({
          kind: t.Literal('fighting-style'),
          level: t.Integer(),
          style: t.String({ maxLength: 64 }),
        }),
        t.Object({
          kind: t.Literal('expertise'),
          level: t.Integer(),
          skills: t.Array(t.String({ maxLength: 64 }), { minItems: 1, maxItems: 8 }),
        }),
        t.Object({
          kind: t.Literal('metamagic'),
          level: t.Integer(),
          options: t.Array(t.String({ maxLength: 64 }), { minItems: 1, maxItems: 4 }),
        }),
        t.Object({
          kind: t.Literal('ability-score'),
          level: t.Integer(),
          increases: t.Partial(
            t.Object(
              {
                strength: t.Integer(),
                dexterity: t.Integer(),
                constitution: t.Integer(),
                intelligence: t.Integer(),
                wisdom: t.Integer(),
                charisma: t.Integer(),
              },
              { additionalProperties: false },
            ),
          ),
        }),
      ]),
    },
  )

  /**
   * POST /v1/characters/:id/lay-on-hands
   *
   * #1554: Lay on Hands out of combat, on the sheet's resource row. The engine draws the pool
   * and heals (or cures) through resolveLayOnHands, the same resolver the combat intent uses.
   * An amount the pool cannot cover, or a target already at full HP, is refused with 422 and
   * nothing is spent. Out of combat the target is the paladin or a campaign character id.
   */
  .post(
    '/:id/lay-on-hands',
    async ({ params, body, user, set }) => {
      const { layOnHandsPool, resolveLayOnHands } =
        await import('../../services/progression/paladin-features-service.js');
      const userId = user!.userId;
      const cure = body.cure;
      try {
        // Ownership first (RLS is off): only a character the caller owns is looked at further.
        const [owned] = await db
          .select({ id: characters.id })
          .from(characters)
          .where(
            and(
              eq(characters.id, params.id),
              or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
            ),
          )
          .limit(1);
        if (!owned) throw new NotFoundError('Character', params.id);
        // #1554: in combat the Lay on Hands is an Action. The sheet route would heal without
        // spending one, so it refuses while the owned character holds a seat in an active encounter.
        const [inFight] = await db
          .select({ encounterId: combatParticipants.encounterId })
          .from(combatParticipants)
          .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
          .where(
            and(
              eq(combatParticipants.characterId, owned.id),
              eq(combatEncounters.status, 'active'),
            ),
          )
          .limit(1);
        if (inFight) {
          throw new BusinessLogicError('Use Lay on Hands from the combat actions', {
            reason: 'in_combat',
          });
        }
        if (!cure && body.amount !== undefined) {
          const pool = await layOnHandsPool(params.id, userId);
          if (pool && body.amount > pool.remaining) {
            throw new BusinessLogicError(
              `Lay on Hands has ${pool.remaining} of ${pool.max} points left, not ${body.amount}`,
              { reason: 'insufficient_pool', poolRemaining: pool.remaining, poolMax: pool.max },
            );
          }
        }
        const result = await resolveLayOnHands({
          characterId: params.id,
          userId,
          ...(cure ? { cure } : {}),
          ...(!cure && body.amount !== undefined ? { amount: body.amount } : {}),
          ...(body.targetCharacterId ? { targetCharacterId: body.targetCharacterId } : {}),
          context: cure ? `lay-on-hands-cure-${cure}` : 'lay-on-hands-sheet',
        });
        if (!result.ok) {
          throw new BusinessLogicError(result.message, {
            reason: result.reason,
            poolRemaining: result.poolRemaining,
            poolMax: result.poolMax,
          });
        }
        if (!cure && result.healed === 0) {
          throw new BusinessLogicError('That target is already at full health', {
            reason: 'target_full_hp',
          });
        }
        return result;
      } catch (error) {
        // A refusal is a 422 with the rule, as the #1233 Metamagic path does (see CHARACTER_UPDATE).
        if (error instanceof BusinessLogicError) {
          set.status = 422;
          return { error: error.message, code: 'BUSINESS_LOGIC_ERROR', details: error.details };
        }
        throw error;
      }
    },
    {
      body: t.Object({
        amount: t.Optional(t.Integer({ minimum: 1, maximum: 999 })),
        cure: t.Optional(t.Union([t.Literal('disease'), t.Literal('poison')])),
        targetCharacterId: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
      }),
    },
  )

  .put(
    '/:id/stats',
    async ({ params, body, user, set, character }) => {
      const refusal = await premadeIdentityRefusal(user!.userId, character!, {}, body);
      if (refusal) {
        set.status = refusal.status;
        return refusal.body;
      }
      const stats = omitUndefined({
        strength: body.strength,
        dexterity: body.dexterity,
        constitution: body.constitution,
        intelligence: body.intelligence,
        wisdom: body.wisdom,
        charisma: body.charisma,
        armorClass: body.armor_class,
        maxHitPoints: body.max_hit_points,
        currentHitPoints: body.current_hit_points,
        temporaryHitPoints: body.temporary_hit_points,
        initiativeBonus: body.initiative_bonus,
        speed: body.speed,
      });
      await CharacterService.upsertStats(params.id, user!.userId, stats);
      return { ok: true };
    },
    {
      body: t.Partial(
        t.Object({
          strength: t.Number({ minimum: 1, maximum: 30 }),
          dexterity: t.Number({ minimum: 1, maximum: 30 }),
          constitution: t.Number({ minimum: 1, maximum: 30 }),
          intelligence: t.Number({ minimum: 1, maximum: 30 }),
          wisdom: t.Number({ minimum: 1, maximum: 30 }),
          charisma: t.Number({ minimum: 1, maximum: 30 }),
          armor_class: t.Number({ minimum: 0 }),
          max_hit_points: t.Number({ minimum: 0 }),
          current_hit_points: t.Number({ minimum: 0 }),
          temporary_hit_points: t.Number({ minimum: 0 }),
          initiative_bonus: t.Number(),
          speed: t.Number({ minimum: 0 }),
        }),
      ),
    },
  )

  /**
   * DELETE /v1/characters/:id
   * Delete a character
   */
  .delete('/:id', async ({ params, user }) => {
    try {
      await CharacterService.delete(params.id, user!.userId);
      return { ok: true };
    } catch (error) {
      logger.error({ msg: 'CHARACTER_DELETE error', error });
      throw error;
    }
  })

  /**
   * POST /v1/characters/:id/spells
   * Validate and save character spells.
   * Refactored to use security-hardened service method and Drizzle ORM.
   */
  .post(
    '/:id/spells',
    async ({ params, body, user, set }) => {
      try {
        const { spells, className, prepared } = body;

        // 🛡️ Sentinel: Call the security-hardened service method which incorporates
        // ownership checks and masks existence.
        const result = await CharacterSpellService.saveCharacterSpells(
          params.id,
          user!.userId,
          spells,
          className,
          // #2710: pass prepared through unchanged. When omitted (undefined),
          // the service keeps today's behaviour (all true). Only an explicit
          // array changes it.
          prepared,
        );

        return result;
      } catch (error: unknown) {
        if (error instanceof TRPCError) {
          set.status = 400; // Map TRPC errors to appropriate HTTP status
          return { error: error.message };
        }
        if (error instanceof NotFoundError) {
          set.status = 404;
          return { error: 'Character not found' };
        }
        logger.error({ msg: 'CHARACTER_SPELLS_SAVE error', error });
        set.status = 500;
        return { error: 'Failed to save character spells' };
      }
    },
    {
      params: t.Object({
        id: t.String(),
      }),
      body: t.Object({
        spells: t.Array(t.String()),
        className: t.String(),
        // #2710: the set of spell ids the user prepared. Written per-spell
        // to character_spells.is_prepared.
        prepared: t.Optional(t.Array(t.String())),
      }),
    },
  )

  /**
   * Get character spells with full spell data
   * GET /v1/characters/:id/spells
   */
  .get(
    '/:id/spells',
    async ({ params, character, set, user }) => {
      const characterId = params.id;
      const userId = user!.userId;

      logger.info({
        msg: 'CHARACTER_SPELLS',
        userId,
        characterId,
        timestamp: new Date().toISOString(),
      });

      // 🛡️ Sentinel: Already verified and fetched by derive/onBeforeHandle
      if (!character) {
        set.status = 404;
        return { error: 'Character not found' };
      }

      logger.info({
        msg: 'CHARACTER_SPELLS_FOUND',
        characterId: character.id,
        class: character.class,
        level: character.level,
        ownerId: character.userId,
      });

      // Parse spell strings
      const cantrips = parseSpellString(character.cantrips);
      const knownSpells = parseSpellString(character.knownSpells);
      const preparedSpells = parseSpellString(character.preparedSpells);

      logger.info({
        msg: 'CHARACTER_SPELLS_PARSED',
        cantripCount: cantrips.length,
        knownSpellCount: knownSpells.length,
        preparedSpellCount: preparedSpells.length,
      });

      // ⚡ Bolt: Use a Set for O(1) lookup complexity instead of O(N) array includes.
      // This reduces overall mapping complexity from O(M*N) to O(M+N).
      const preparedSet = new Set(preparedSpells);
      const spellNames = [...new Set([...cantrips, ...knownSpells])];
      const spellRows = spellNames.length
        ? await db
            .select({ id: spells.id, name: spells.name })
            .from(spells)
            .where(inArray(spells.name, spellNames))
        : [];
      const spellIdsByName = new Map(
        spellRows.map((spell) => [spell.name.toLowerCase(), spell.id]),
      );

      const response = {
        character: {
          id: character.id,
          class: character.class,
          level: character.level,
        },
        cantrips: cantrips.map((name) => ({
          id: spellIdsByName.get(name.toLowerCase()) || name,
          name,
          level: 0,
        })),
        spells: knownSpells.map((name) => ({
          id: spellIdsByName.get(name.toLowerCase()) || name,
          name,
          is_prepared: preparedSet.has(name),
        })),
        total_spells: cantrips.length + knownSpells.length,
      };

      logger.info({
        msg: 'CHARACTER_SPELLS_RESPONSE',
        characterId: response.character.id,
        cantripCount: response.cantrips.length,
        spellCount: response.spells.length,
        totalSpells: response.total_spells,
      });

      return response;
    },
    {
      params: t.Object({
        id: t.String(),
      }),
    },
  )

  /**
   * Toggle preparation of one known spell.
   * PATCH /v1/characters/:id/spells/:spellId/preparation
   * #248: the preparation sheet calls this; without it the toggle 404s and prepared casters
   * can never re-prepare. Ownership is already verified by the character resolve above (404
   * on unauthorized, masking existence). The 2014 5e preparation rules are enforced here:
   * only preparing classes may toggle, cantrips and always-prepared (domain/oath) spells are
   * rejected, and preparing past the class limit is refused.
   */
  .patch(
    '/:id/spells/:spellId/preparation',
    async ({ params, character, set, body }) => {
      if (!character) {
        set.status = 404;
        return { error: 'Character not found' };
      }
      const spellId = await CharacterSpellService.resolveSpellId(params.spellId);
      if (!spellId) {
        set.status = 404;
        return { error: 'Spell not found on character' };
      }
      const heldSpell = () =>
        db
          .select({
            id: characterSpells.id,
            isPrepared: characterSpells.isPrepared,
            isAlwaysPrepared: characterSpells.isAlwaysPrepared,
            level: spells.level,
          })
          .from(characterSpells)
          .innerJoin(spells, eq(characterSpells.spellId, spells.id))
          .where(
            and(
              eq(characterSpells.characterId, character.id),
              eq(characterSpells.spellId, spellId),
            ),
          );
      let [row] = await heldSpell();
      if (!row) {
        // #2291: a premade's spells are only in its text columns until the first toggle.
        await CharacterSpellService.addRowsForListedSpells(character);
        [row] = await heldSpell();
      }
      if (!row) {
        set.status = 404;
        return { error: 'Spell not found on character' };
      }

      // 2014 5e: clerics and druids prepare WIS mod + level spells, wizards INT mod +
      // level, paladins CHA mod + half level (min 1). Sorcerers, bards, warlocks and
      // rangers know their spells and never prepare.
      const cls = (character.class ?? '').trim().toLowerCase();
      const stats = (character as Character & { stats?: CharacterStats | null }).stats;
      const mod = (score: number | null | undefined): number => abilityModifier(score ?? 10);
      let limit: number | null = null;
      if (cls === 'cleric' || cls === 'druid') limit = mod(stats?.wisdom) + character.level;
      else if (cls === 'wizard') limit = mod(stats?.intelligence) + character.level;
      else if (cls === 'paladin') limit = mod(stats?.charisma) + Math.floor(character.level / 2);
      if (limit === null) {
        set.status = 422;
        return { error: `${character.class ?? 'This class'} does not prepare spells` };
      }
      limit = Math.max(1, limit);

      // Cantrips are never prepared or unprepared.
      if (row.level === 0) {
        set.status = 422;
        return { error: 'Cantrips cannot have preparation toggled' };
      }
      // Domain/oath spells are always prepared; they cannot come off the list.
      if (row.isAlwaysPrepared && !body.is_prepared) {
        set.status = 422;
        return { error: 'Always-prepared spells cannot be unprepared' };
      }

      if (body.is_prepared && !row.isPrepared) {
        // Only spells the character prepared themselves count against the limit:
        // always-prepared spells and cantrips don't.
        const [{ count: preparedCount }] = await db
          .select({ count: count() })
          .from(characterSpells)
          .innerJoin(spells, eq(characterSpells.spellId, spells.id))
          .where(
            and(
              eq(characterSpells.characterId, character.id),
              eq(characterSpells.isPrepared, true),
              eq(characterSpells.isAlwaysPrepared, false),
              gt(spells.level, 0),
            ),
          );
        if (preparedCount >= limit) {
          set.status = 409;
          return { error: `Prepared spell limit reached (${limit})` };
        }
      }

      const updated = await CharacterSpellService.setSpellPrepared(
        character.id,
        spellId,
        body.is_prepared,
      );
      if (!updated) {
        set.status = 404;
        return { error: 'Spell not found on character' };
      }
      return { id: updated.id, prepared: updated.isPrepared };
    },
    {
      params: t.Object({
        id: t.String(),
        spellId: t.String(),
      }),
      body: t.Object({
        is_prepared: t.Boolean(),
      }),
    },
  );
