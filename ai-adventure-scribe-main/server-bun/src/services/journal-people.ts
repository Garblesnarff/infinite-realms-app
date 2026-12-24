/**
 * The names one Journal read files its rows under (#2079): the places the player knows on the
 * story map, and the people this hero's DM messages or memory rows name.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';

import {
  nameJournal,
  speakersOf,
  type JournalNames,
  type JournalNameSources,
  type JournalRow,
} from './journal-names';
import { db } from '../../../db/client';
import {
  campaignChunks,
  campaigns,
  characters,
  dialogueHistory,
  gameSessions,
  storyMapPlaces,
  storyMapProgress,
} from '../../../db/schema';
import { logger } from '../lib/logger';

/** The newest DM messages read for names. */
const MAX_DM_MESSAGES = 400;

async function loadSources(sessionId: string, userId: string): Promise<JournalNameSources | null> {
  // RLS is off (AGENTS §4): the session is read through its campaign's owner, and every read
  // below is limited to that campaign and hero.
  const [scope] = await db
    .select({
      campaignId: gameSessions.campaignId,
      characterId: gameSessions.characterId,
      starterCampaignId: gameSessions.starterCampaignId,
      heroName: characters.name,
    })
    .from(gameSessions)
    .innerJoin(campaigns, eq(campaigns.id, gameSessions.campaignId))
    .innerJoin(characters, eq(characters.id, gameSessions.characterId))
    .where(and(eq(gameSessions.id, sessionId), eq(campaigns.userId, userId)))
    .limit(1);
  if (!scope?.campaignId || !scope.characterId) return null;

  const messages = await db
    .select({
      text: dialogueHistory.message,
      context: dialogueHistory.context,
      createdAt: dialogueHistory.createdAt,
    })
    .from(dialogueHistory)
    .innerJoin(gameSessions, eq(gameSessions.id, dialogueHistory.sessionId))
    .where(
      and(
        eq(gameSessions.campaignId, scope.campaignId),
        eq(gameSessions.characterId, scope.characterId),
        eq(dialogueHistory.speakerType, 'dm'),
      ),
    )
    .orderBy(desc(dialogueHistory.createdAt))
    .limit(MAX_DM_MESSAGES);

  const sources: JournalNameSources = {
    cast: [],
    placeNames: [],
    knownPlaces: [],
    heroName: scope.heroName,
    messages: messages.map((message) => ({
      text: message.text,
      speakers: speakersOf(message.context),
      createdAt: message.createdAt ? message.createdAt.getTime() : 0,
    })),
  };
  if (!scope.starterCampaignId) return sources;

  const chunks = await db
    .select({ name: campaignChunks.entityName })
    .from(campaignChunks)
    .where(
      and(
        eq(campaignChunks.campaignId, scope.starterCampaignId),
        inArray(campaignChunks.chunkType, ['npc_tier1', 'npc_tier2', 'npc_tier3']),
      ),
    )
    .orderBy(campaignChunks.entityName);
  sources.cast = chunks.flatMap(({ name }) => (name ? [name] : []));

  const places = await db
    .select({ key: storyMapPlaces.placeKey, name: storyMapPlaces.name })
    .from(storyMapPlaces)
    .where(eq(storyMapPlaces.campaignId, scope.starterCampaignId));
  sources.placeNames = places.map((place) => place.name);

  const progress = await db
    .select({ key: storyMapProgress.placeKey })
    .from(storyMapProgress)
    .where(
      and(
        eq(storyMapProgress.campaignId, scope.campaignId),
        eq(storyMapProgress.characterId, scope.characterId),
      ),
    );
  const knownKeys = new Set(progress.map((row) => row.key));
  sources.knownPlaces = places.filter((place) => knownKeys.has(place.key));
  return sources;
}

/** A read that fails leaves the Journal as it was without names. */
export async function loadJournalNames(
  sessionId: string,
  userId: string,
  rows: JournalRow[],
): Promise<JournalNames> {
  try {
    const sources = await loadSources(sessionId, userId);
    if (sources) return nameJournal(rows, sources);
  } catch (error) {
    logger.warn({ msg: 'JOURNAL_NAMES_READ_FAILED', sessionId, error });
  }
  return { entries: new Map(), people: [] };
}
