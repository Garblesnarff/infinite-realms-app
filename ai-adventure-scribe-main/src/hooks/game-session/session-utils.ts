/**
 * Game Session Utilities
 * Extracted helper functions for session management
 */

import type { GameSession } from '@/types/game';

import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

/**
 * Extended game session interface with additional properties
 */
export interface ExtendedGameSession extends GameSession {
  current_scene_description?: string | null;
  session_notes?: string | null;
  turn_count?: number | null;
  campaign_id?: string | null;
  character_id?: string | null;
  updated_at?: string | null;
}

/**
 * Session state updater type for functional updates
 */
export type SessionStateUpdater =
  | Partial<ExtendedGameSession>
  | ((prev: ExtendedGameSession) => Partial<ExtendedGameSession> | null | undefined);

/**
 * Session state values
 */
export type SessionState =
  | 'active'
  | 'expired'
  | 'ending'
  | 'loading'
  | 'error'
  | 'idle'
  // #1669: the hero has sessions that can be resumed; the player chooses (see EndedSessionChoice).
  | 'choosing'
  // #2314: a Free player opened a game of this hero in another campaign; the server refused it.
  | 'legend_required'
  // #2326: the server starts no session for a dead hero.
  | 'hero_fallen';

/**
 * ⚡ Bolt: Core columns for session discovery to avoid over-fetching heavy JSONB/TEXT fields.
 * Includes enough metadata to identify, resume, or branch a session.
 * Explicitly excludes 'session_notes' (combat logs) and 'summary'.
 */
export const SESSION_CORE_COLUMNS =
  'id, campaign_id, character_id, session_number, status, start_time, end_time, starter_campaign_id, campaign_version, turn_count, current_scene_description, created_at, updated_at';

/**
 * Fields that cannot be updated via session patches
 */
export const IMMUTABLE_SESSION_FIELDS = new Set<keyof ExtendedGameSession | string>([
  'id',
  'campaign_id',
  'character_id',
  'created_at',
  'updated_at',
  'sequence_number',
]);

/**
 * #1191: fields the server owns on the PATCH path. Status and end_time are
 * set only by the server (completeSession / the defeat path in combat-ending);
 * the client never PATCHes them — creation POSTs status 'active', cleanup
 * POSTs /complete. The functional updaters in updateGameSessionState spread
 * the stale full session (`...prev`) into the PATCH, so a save fired after a
 * one-shot completed carried status 'active' with end_time null and overwrote
 * the server's completed state. Stripping them here stops every such save at
 * the source; the server guard in SessionService.updateSession is the
 * backstop for any other caller.
 *
 * #2344: `summary` too. The server writes it when a one-shot ends, and the save of that same turn
 * sent the old `summary: null` back, so the end screen was gone after a reload.
 */
export const SERVER_OWNED_SESSION_FIELDS = new Set<keyof ExtendedGameSession | string>([
  'status',
  'end_time',
  'summary',
]);

/**
 * Validates that a session object has required properties.
 */
export function isValidSession(session: unknown): session is ExtendedGameSession {
  // @ts-expect-error #192 `session` is only narrowed to `object` here; `id` exists on the runtime value but not on `object`.
  return !!(session && typeof session === 'object' && typeof session.id === 'string');
}

/**
 * Sanitize a session patch by removing immutable and server-owned fields.
 * @returns Object with sanitized patch and list of removed field names
 */
export function sanitizeSessionPatch(patch: Partial<ExtendedGameSession>): {
  sanitized: Partial<ExtendedGameSession>;
  removed: string[];
} {
  const sanitized: Partial<ExtendedGameSession> = {};
  const removed: string[] = [];

  for (const [key, value] of Object.entries(patch)) {
    if (IMMUTABLE_SESSION_FIELDS.has(key) || SERVER_OWNED_SESSION_FIELDS.has(key)) {
      removed.push(key);
      continue;
    }

    (sanitized as Record<string, unknown>)[key] = value;
  }

  return { sanitized, removed };
}

/**
 * #2028: when the session last saw play, in ms. The server bumps updated_at on every saved turn
 * (session-message-service) and on resume (SessionService.resumeSession), so it is the newest
 * message time as well. start_time is only the floor: a session resumed 47 days after it began
 * is fresh. Returns null when no time is readable.
 *
 * #2326: this is only shown to the player. A story has no expiry: an active session is opened,
 * however old it is, here and on the server (`activeSessionOfPair`).
 */
export function lastSessionActivity(session: {
  start_time?: string | Date | null;
  updated_at?: string | Date | null;
}): number | null {
  const times = [session.updated_at, session.start_time]
    .map((value) => (value ? new Date(value).getTime() : Number.NaN))
    .filter((time) => Number.isFinite(time));
  return times.length ? Math.max(...times) : null;
}

/** The running session that was played last, or undefined. Two can run: no index forbids it (#2326). */
export function runningSession<
  T extends { status?: unknown; start_time?: unknown; updated_at?: unknown },
>(sessions: readonly T[]): T | undefined {
  const played = (session: T): number =>
    lastSessionActivity(session as Parameters<typeof lastSessionActivity>[0]) ?? 0;
  return sessions
    .filter((session) => session.status === 'active')
    .sort((a, b) => played(b) - played(a))[0];
}

/**
 * Generates a summary string for the session based on dialogue history.
 */
export async function generateSessionSummary(sessionId: string): Promise<string> {
  if (!sessionId) {
    logger.warn('⚠️ [generateSessionSummary] Called without valid sessionId');
    return 'No activity recorded in this session';
  }

  try {
    const { messages } = await userDataApi.listSessionMessages(sessionId, 0, 200);

    if (!messages?.length) {
      logger.info('[generateSessionSummary] No messages found for session:', sessionId);
      return 'No activity recorded in this session';
    }

    // Simple summary generation - can be enhanced with AI later
    const messageCount = messages.length;
    const playerActions = messages.filter((m) => m.speaker_type === 'player').length;
    const dmResponses = messages.filter((m) => m.speaker_type === 'dm').length;

    return `Session completed with ${messageCount} total interactions: ${playerActions} player actions and ${dmResponses} DM responses.`;
  } catch (err) {
    logger.error('[generateSessionSummary] Error generating session summary:', err);
    return 'No activity recorded in this session';
  }
}

/**
 * Creates a new game session in Supabase.
 */
export async function createSessionInDatabase(
  campaignId: string,
  characterId: string,
): Promise<ExtendedGameSession | null> {
  try {
    const data = await userDataApi.createSession({
      session_number: 1,
      status: 'active',
      campaign_id: campaignId,
      character_id: characterId,
      turn_count: 0,
      current_scene_description: 'The adventure begins...',
      session_notes: '',
    });
    logger.info('✅ [createSessionInDatabase] Session created successfully:', data.id);
    return data as ExtendedGameSession;
  } catch (error) {
    logger.error('[createSessionInDatabase] Error creating game session:', error);
    return null;
  }
}

/**
 * Fetches existing sessions for a campaign/character combination.
 */
export async function fetchExistingSessions(
  campaignId: string,
  characterId: string,
  limit: number = 5,
): Promise<ExtendedGameSession[]> {
  // ⚡ Bolt: Use explicit core columns to avoid fetching heavy JSONB fields during list view
  try {
    return (await userDataApi.listSessions({
      campaignId,
      characterId,
      limit,
    })) as ExtendedGameSession[];
  } catch (error) {
    logger.error('[fetchExistingSessions] Error fetching sessions:', error);
    return [];
  }
}

/**
 * Fetches a specific session by ID.
 */
export async function fetchSessionById(sessionId: string): Promise<ExtendedGameSession | null> {
  // ⚡ Bolt: Use explicit core columns to avoid fetching heavy JSONB fields
  try {
    return (await userDataApi.getSession(sessionId)) as ExtendedGameSession;
  } catch (error) {
    logger.error('[fetchSessionById] Error fetching session:', error);
    return null;
  }
}

/**
 * Updates a session in the database.
 */
export async function updateSessionInDatabase(
  sessionId: string,
  updates: Partial<ExtendedGameSession>,
): Promise<ExtendedGameSession | null> {
  try {
    return (await userDataApi.updateSession(
      sessionId,
      updates as Record<string, unknown>,
    )) as ExtendedGameSession;
  } catch (error) {
    logger.error('[updateSessionInDatabase] Error updating session:', error);
    return null;
  }
}
