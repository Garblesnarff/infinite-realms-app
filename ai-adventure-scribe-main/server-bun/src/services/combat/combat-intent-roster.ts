import { isGoneForGood, storyNameKey, type StoryNames } from './dead-name-kind.js';
import { isUnmetMonster, saysFullName, storyHasNamesake } from './declared-attack-target.js';
import { isUnresolvedNpcName } from '../../../../shared/unresolved-creature-name.js';
import { logger } from '../../lib/logger.js';

import type { CombatIntentActor } from './combat-intent-gate.js';
import type { NamedActor } from './declared-attack-target.js';

const NPC_CHUNK_TYPES = ['npc_tier1', 'npc_tier2', 'npc_tier3'] as const;

const normalizeName = (value: string): string => value.trim().toLocaleLowerCase();

const titleizeCanonicalName = (value: string): string =>
  value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(' ');

const stringField = (record: Record<string, unknown>, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
};

/** #1086 (g): ledger subjects whose current status fact says dead (combat-ending.ts writes it). */
function deadSubjectKeys(facts: unknown[]): Set<string> {
  const dead = new Set<string>();
  for (const fact of facts) {
    if (!fact || typeof fact !== 'object') continue;
    const row = fact as { subjectName?: unknown; predicate?: unknown; value?: unknown };
    if (typeof row.predicate !== 'string' || row.predicate !== 'status') continue;
    const value =
      row.value && typeof row.value === 'object' ? (row.value as Record<string, unknown>) : {};
    if (typeof value.state === 'string' && value.state.toLocaleLowerCase() === 'dead') {
      const subjectName = typeof row.subjectName === 'string' ? row.subjectName : '';
      const key = normalizeName(subjectName);
      if (key) dead.add(key);
    }
  }
  return dead;
}

/**
 * #2139: the one test for "the ledger holds this creature as dead", for the declared-attack
 * roster and the DM-started fight. A creature that stands on the active board is present now,
 * so it is not dead (#1086 g). The match is the full name.
 */
function deadNameCheck(
  facts: unknown[],
  mapEntities: ReadonlyArray<{ type?: string; name?: string; slug?: string; id: string }>,
): (name: string) => boolean {
  const dead = deadSubjectKeys(facts);
  for (const entity of mapEntities) {
    if (entity.type === 'pc') continue;
    const name = entity.name?.trim() || entity.slug?.trim() || entity.id.trim();
    dead.delete(normalizeName(name));
  }
  return (name) => dead.has(normalizeName(name));
}

/** How many of the last DM messages say how the story speaks of a name. */
const STORY_MESSAGES = 40;

/**
 * #2373: what tells a dead person from a kind of creature: whom the adventure names, and the DM's
 * own words in this session.
 */
async function loadStory(session: {
  id: string;
  campaignId: string | null;
  starterCampaignId: string | null;
}): Promise<{ names: StoryNames; words: string }> {
  const [{ db }, { campaignChunks, dialogueHistory, npcs }, { and, desc, eq, inArray, isNotNull }] =
    await Promise.all([
      import('../../../../db/client.js'),
      import('../../../../db/schema/index.js'),
      import('drizzle-orm'),
    ]);
  const cast = session.campaignId
    ? await db.select({ name: npcs.name }).from(npcs).where(eq(npcs.campaignId, session.campaignId))
    : [];
  const chunks = session.starterCampaignId
    ? await db
        .select({ name: campaignChunks.entityName, type: campaignChunks.chunkType })
        .from(campaignChunks)
        .where(
          and(
            eq(campaignChunks.campaignId, session.starterCampaignId),
            inArray(campaignChunks.chunkType, [...NPC_CHUNK_TYPES, 'monster']),
            isNotNull(campaignChunks.entityName),
          ),
        )
    : [];
  const messages = await db
    .select({ text: dialogueHistory.message })
    .from(dialogueHistory)
    .where(and(eq(dialogueHistory.sessionId, session.id), eq(dialogueHistory.speakerType, 'dm')))
    .orderBy(desc(dialogueHistory.createdAt))
    .limit(STORY_MESSAGES);
  const keysOf = (rows: Array<{ name: string | null }>): Set<string> =>
    new Set(rows.map((row) => storyNameKey(row.name ?? '')).filter(Boolean));
  return {
    names: {
      mainCast: keysOf(chunks.filter((row) => row.type === 'npc_tier1')),
      minorCast: keysOf([
        ...cast,
        ...chunks.filter((row) => row.type !== 'npc_tier1' && row.type !== 'monster'),
      ]),
      creatures: keysOf(chunks.filter((row) => row.type === 'monster')),
    },
    words: messages.map((row) => row.text).join('\n'),
  };
}

/**
 * #2139: whether the ledger's death of this name stops a fight, for callers that do not load the
 * whole roster. #2373: a dead person does, a kind of creature does not. `words` is what was said
 * this turn.
 */
export async function loadDeadActorCheck(
  sessionId: string,
  userId: string,
): Promise<(name: string, words?: string) => boolean> {
  const [{ NarrativeLedgerService }, { loadActiveTacticalMap }] = await Promise.all([
    import('../narrative/narrative-ledger-service.js'),
    import('./tactical-map-store.js'),
  ]);
  const [facts, tacticalMap] = await Promise.all([
    NarrativeLedgerService.currentFacts(sessionId, userId, { subjectType: 'npc' }),
    loadActiveTacticalMap(sessionId),
  ]);
  if (deadSubjectKeys(facts).size === 0) return () => false;
  const { SessionService } = await import('../session-service.js');
  const story = await loadStory(await SessionService.getSessionById(sessionId, userId));
  const hasDied = deadNameCheck(facts, tacticalMap?.entities ?? []);
  return (name, words = '') =>
    hasDied(name) && isGoneForGood(name, story.names, `${words}\n${story.words}`);
}

function addActor(actors: Map<string, RosterActor>, actor: RosterActor): void {
  const name = actor.name.trim();
  if (!name) return;
  const key = normalizeName(name);
  if (!key) return;
  const previous = actors.get(key);
  if (!previous) {
    actors.set(key, { ...actor, name });
    return;
  }

  // Preserve the first source's display name while filling identity fields from later sources.
  actors.set(key, {
    ...previous,
    actorSlug: previous.actorSlug ?? actor.actorSlug,
    slug: previous.slug ?? actor.slug,
    monsterId: previous.monsterId ?? actor.monsterId,
    ...(actor.kind ? { kind: true } : {}),
  });
}

function actorsFromFacts(facts: unknown[]): CombatIntentActor[] {
  const actors: CombatIntentActor[] = [];
  for (const fact of facts) {
    if (!fact || typeof fact !== 'object') continue;
    const row = fact as { subjectName?: unknown; value?: unknown };
    const value =
      row.value && typeof row.value === 'object' ? (row.value as Record<string, unknown>) : {};
    const subjectName = typeof row.subjectName === 'string' ? row.subjectName : '';
    const displayName = stringField(value, 'name', 'displayName', 'display_name') ?? subjectName;
    if (displayName.trim()) {
      actors.push({ name: titleizeCanonicalName(displayName), source: 'ledger' });
    }
  }
  return actors;
}

/**
 * #2373: `fallen` marks a kind of creature of which one has died. Another one can come, so it may be
 * fought, but nothing says that it stands here.
 */
export type RosterActor = NamedActor & { fallen?: true };

export interface CombatIntentRoster {
  /** Creatures a declared attack may name. */
  actors: RosterActor[];
  /** Dead persons, which the ledger filter removed from `actors` (#1595). */
  deadNames: string[];
  /** How many names `deadNames` holds. Logged without any player text. */
  deadExcludedCount: number;
}

interface CampaignAsset {
  entityName: string | null;
  metadata: unknown;
  type: string;
}
const isPerson = (asset: CampaignAsset): boolean => asset.type !== 'monster';
const nameOf = (asset: CampaignAsset): string => asset.entityName ?? '';

/** #2383: the creatures of the fights that the player said "no" to in this session. */
async function loadDeclinedNames(sessionId: string): Promise<string[]> {
  try {
    const [{ declinedActorNames }, { readEverDeclinedActorKeys }] = await Promise.all([
      import('./combat-entry-gate.js'),
      import('./pending-combat-entry.js'),
    ]);
    const keys = await readEverDeclinedActorKeys(sessionId);
    return [...new Set(keys.flatMap(declinedActorNames))].filter(
      (name) => !isUnresolvedNpcName(name),
    );
  } catch (error) {
    logger.warn({ msg: 'COMBAT_INTENT_DECLINED_ROSTER_UNAVAILABLE', sessionId, error });
    return [];
  }
}

/**
 * Build the actor roster for one request. Every source is read per request so a stale prompt or
 * global roster cannot authorize an attack against an actor who is not in this session.
 *
 * Database imports stay inside the function on purpose. The pure intent detector and route
 * contract tests can load this module without opening the application database.
 */
export async function loadCombatIntentRoster(
  sessionId: string,
  userId: string,
  /** The player's own words tell "attack Jory" from "attack the knife cook" (#2373). */
  playerInput = '',
): Promise<CombatIntentRoster> {
  const actors = new Map<string, RosterActor>();
  const deadNames: string[] = [];

  try {
    const [{ SessionService }, { NarrativeLedgerService }, { loadActiveTacticalMap }] =
      await Promise.all([
        import('../session-service.js'),
        import('../narrative/narrative-ledger-service.js'),
        import('./tactical-map-store.js'),
      ]);

    const session = await SessionService.getSessionById(sessionId, userId);
    const [facts, tacticalMap, declinedNames] = await Promise.all([
      NarrativeLedgerService.currentFacts(sessionId, userId, { subjectType: 'npc' }).catch(
        (error: unknown) => {
          logger.warn({
            msg: 'COMBAT_INTENT_NARRATIVE_ROSTER_UNAVAILABLE',
            sessionId,
            error,
          });
          return [];
        },
      ),
      loadActiveTacticalMap(sessionId).catch((error: unknown) => {
        logger.warn({
          msg: 'COMBAT_INTENT_TACTICAL_ROSTER_UNAVAILABLE',
          sessionId,
          error,
        });
        return null;
      }),
      loadDeclinedNames(sessionId),
    ]);

    for (const actor of actorsFromFacts(facts)) addActor(actors, actor);

    for (const entity of tacticalMap?.entities ?? []) {
      if (entity.type === 'pc') continue;
      const name = entity.name?.trim() || entity.slug?.trim() || entity.id.trim();
      if (!name) continue;
      addActor(actors, {
        name,
        source: 'map',
        ...(entity.slug?.trim() ? { actorSlug: entity.slug.trim() } : {}),
      });
    }

    const [{ db }, { campaignChunks, npcs }, { and, eq, inArray, isNotNull }] = await Promise.all([
      import('../../../../db/client.js'),
      import('../../../../db/schema/index.js'),
      import('drizzle-orm'),
    ]);

    const campaignNpcPromise = session.campaignId
      ? db
          .select({ name: npcs.name, id: npcs.id })
          .from(npcs)
          .where(eq(npcs.campaignId, session.campaignId))
      : Promise.resolve([] as Array<{ name: string; id: string }>);

    const campaignAssetId = session.starterCampaignId;
    const campaignAssetPromise = campaignAssetId
      ? db
          .select({
            entityName: campaignChunks.entityName,
            metadata: campaignChunks.metadata,
            type: campaignChunks.chunkType,
          })
          .from(campaignChunks)
          .where(
            and(
              eq(campaignChunks.campaignId, campaignAssetId),
              inArray(campaignChunks.chunkType, [...NPC_CHUNK_TYPES, 'monster']),
              isNotNull(campaignChunks.entityName),
            ),
          )
      : Promise.resolve([] as CampaignAsset[]);

    const [campaignNpcs, campaignAssets] = await Promise.all([
      campaignNpcPromise.catch((error: unknown) => {
        logger.warn({ msg: 'COMBAT_INTENT_CAMPAIGN_NPCS_UNAVAILABLE', sessionId, error });
        return [] as Array<{ name: string; id: string }>;
      }),
      campaignAssetPromise.catch((error: unknown) => {
        logger.warn({ msg: 'COMBAT_INTENT_CAMPAIGN_ASSETS_UNAVAILABLE', sessionId, error });
        return [] as CampaignAsset[];
      }),
    ]);

    for (const npc of campaignNpcs) {
      addActor(actors, { name: npc.name, actorSlug: npc.id, source: 'campaign' });
    }
    // #2383: a monster that is also in the cast ("The Faceless Knight") is that person.
    const cast = new Set(
      [...campaignNpcs.map((npc) => npc.name), ...campaignAssets.filter(isPerson).map(nameOf)].map(
        normalizeName,
      ),
    );
    for (const asset of [
      ...campaignAssets.filter(isPerson),
      ...campaignAssets.filter((row) => !isPerson(row)),
    ]) {
      if (!asset.entityName?.trim()) continue;
      const metadata =
        asset.metadata && typeof asset.metadata === 'object'
          ? (asset.metadata as Record<string, unknown>)
          : {};
      addActor(actors, {
        name: asset.entityName,
        source: 'campaign',
        ...(!isPerson(asset) && !cast.has(normalizeName(asset.entityName)) ? { kind: true } : {}),
        ...(stringField(metadata, 'slug', 'actor_slug', 'actorSlug')
          ? { actorSlug: stringField(metadata, 'slug', 'actor_slug', 'actorSlug') }
          : {}),
        ...(stringField(metadata, 'monster_id', 'monsterId')
          ? { monsterId: stringField(metadata, 'monster_id', 'monsterId') }
          : {}),
      });
    }

    // #2383: the player has met a creature of a declined fight, and can start that fight by name.
    for (const name of declinedNames) {
      const known = actors.get(normalizeName(name));
      if (known?.kind) actors.set(normalizeName(name), { ...known, declined: true });
      if (known) continue;
      addActor(actors, { name: titleizeCanonicalName(name), source: 'ledger', declined: true });
    }

    // #1086 (g): a person the ledger records as dead is not a target, whichever source named
    // them, unless they stand on the active board (present now). #2373: a kind stays, marked.
    const hasDied = deadNameCheck(facts, tacticalMap?.entities ?? []);
    const died = [...actors].filter(([, actor]) => hasDied(actor.name));
    const story = died.length > 0 ? await loadStory(session) : null;
    for (const [key, actor] of died) {
      if (story && isGoneForGood(actor.name, story.names, `${playerInput}\n${story.words}`)) {
        deadNames.push(actor.name);
        actors.delete(key);
      } else {
        actors.set(key, { ...actor, fallen: true });
      }
    }
  } catch (error) {
    // The gate fails closed when the roster cannot be loaded. The turn itself still reaches the
    // model, but no actor can be server-declared from an unavailable source.
    logger.warn({ msg: 'COMBAT_INTENT_ACTOR_ROSTER_UNAVAILABLE', sessionId, error });
  }

  return { actors: [...actors.values()], deadNames, deadExcludedCount: deadNames.length };
}

/**
 * The live creatures only, for the DM-side detector, which takes a creature by one word of its name.
 * So a monster that nobody met is on this list only when the last DM message names it (#2383), and a
 * person is not when the message has another of his word: "a glass-skinned ape" (#2396).
 */
export async function loadCombatIntentActorRoster(
  sessionId: string,
  userId: string,
): Promise<CombatIntentActor[]> {
  const roster = await loadCombatIntentRoster(sessionId, userId);
  const actors = roster.actors.filter((actor) => !actor.fallen);
  if (actors.length === 0) return actors;
  const words = await loadLastDmMessage(sessionId);
  return actors.filter((actor) =>
    isUnmetMonster(actor)
      ? saysFullName(words, actor.name)
      : !storyHasNamesake(actor.name, words, actors),
  );
}

/** The caller has read this session as its owner. A failed read names no monster. */
async function loadLastDmMessage(sessionId: string): Promise<string> {
  try {
    const [{ db }, { dialogueHistory }, { and, desc, eq }] = await Promise.all([
      import('../../../../db/client.js'),
      import('../../../../db/schema/index.js'),
      import('drizzle-orm'),
    ]);
    const [last] = await db
      .select({ text: dialogueHistory.message })
      .from(dialogueHistory)
      .where(and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.speakerType, 'dm')))
      .orderBy(desc(dialogueHistory.createdAt))
      .limit(1);
    return last?.text ?? '';
  } catch (error) {
    logger.warn({ msg: 'COMBAT_INTENT_LAST_MESSAGE_UNAVAILABLE', sessionId, error });
    return '';
  }
}

/** #2373: the names on the roster of which one has died and another can come. */
export async function loadFallenKinds(
  sessionId: string,
  userId: string,
): Promise<CombatIntentActor[]> {
  return (await loadCombatIntentRoster(sessionId, userId)).actors.filter((actor) => actor.fallen);
}
