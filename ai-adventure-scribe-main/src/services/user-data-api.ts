/* eslint-disable @typescript-eslint/no-explicit-any -- Compatibility boundary for legacy character shapes. */
/* eslint-disable max-lines */
import { isFinishedOneShotSession } from '../../shared/one-shot-completion';

import type { JournalName, JournalPlace } from '../../shared/journal-fact-group';
import type { LevelChoice, LevelChoiceResult, LevelChoices } from '../../shared/level-up-choices';
import type { SessionListApiRow } from '../../shared/session-list-contract';
import type {
  CombatEntryPayload,
  DeclaredAttackCheckPayload,
  PendingCombatIntentPayload,
} from '@/services/combat/structured-combat-payload';
import type {
  CampaignPayload,
  CharacterPayload,
  CharacterStatsPayload,
} from '@/services/user-data-payload-helpers';
import type { DamageType } from '@/types/combat-mechanics';

export type {
  CampaignPayload,
  CharacterPayload,
  CharacterStatsPayload,
} from '@/services/user-data-payload-helpers';

import { logServerRequestId } from '@/infrastructure/api/request-id-log';
import { fetchWithAuth, type FetchWithAuthOptions } from '@/infrastructure/api/rest-client';
import { waitForAuth } from '@/lib/auth-gate';
import { APP_BUILD_VERSION } from '@/services/app-version';
import {
  normalizeCharacter,
  prepareCampaignPayload,
  prepareCharacterPayload,
} from '@/services/user-data-payload-helpers';

/** Mirror of `EquippedLoadout` in `server-bun/src/services/combat/equipped-loadout.ts`. */
export type EquippedWeaponProfile = {
  id: string;
  name: string;
  damageDice: string;
  damageType: string;
  normalRange: number;
  longRange?: number;
  magicBonus: number;
  finesse: boolean;
  ranged: boolean;
  proficient: boolean;
};

export type EquippedLoadout = {
  weapons: EquippedWeaponProfile[];
  armor: string[];
  armorClass: number | null;
  carriedItems?: Array<{
    name: string;
    itemType: string;
    quantity: number;
    equipped: boolean;
  }>;
  /** The purse. Absent from a server that does not send it yet. */
  goldPieces?: number;
};

export type SessionMessagePayload = {
  id?: string;
  speaker_type: string;
  speaker_id?: string;
  message: string;
  context?: Record<string, unknown>;
  images?: unknown[];
  timestamp?: string;
};
export type SessionMessagePage = {
  messages: any[];
  total: number;
  hasMore: boolean;
};
export type MemoryQuery = {
  limit?: number;
  category?: string;
  recentMinutes?: number;
  minNarrativeWeight?: number;
  top?: boolean;
};
export type SessionContextPayload = Record<string, unknown> & {
  id: string;
  campaign_id: string | null;
  character_id: string | null;
  starter_campaign_id?: string | null;
  campaign: Record<string, unknown>;
  character: Record<string, unknown> & {
    character_stats?: Array<
      Record<string, number> & { vital_state?: string; died_at?: string | null }
    >;
  };
};

/**
 * #2517: the fallen state of a session's character, from the session load
 * payload. `character_stats.vital_state` is the single truth for "dead";
 * everything else here is what the end state needs to render and route.
 */
export type SessionFallenState = {
  characterId: string | null;
  characterName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  starterCampaignId: string | null;
  diedAt: string | null;
};

/**
 * #1020: the completed state of a one-shot session, from the same session
 * load payload. `game_sessions.status` is the single truth for "complete";
 * the campaign's length gates it to one-shots — a completed multi-session
 * campaign continues in a new session instead. Everything else here is what
 * the completion end state needs to render and route.
 */
export type SessionCompletionState = {
  characterId: string | null;
  characterName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  starterCampaignId: string | null;
  /** The stored ending: the session summary the completion was stored with. */
  summary: string;
};

/** #2373: from `readAdventureGains`. */
export type AdventureGains = {
  xp: number;
  gold: number;
  items: { name: string; quantity: number }[];
};

export type TacticalMapActionPayload = {
  action: 'move' | 'place' | 'remove' | 'update_cell';
  entityId?: string | null;
  x?: number | null;
  y?: number | null;
  changes?: Record<string, unknown> | null;
};

export type AoECastPayload = {
  phase: 'propose' | 'resolve' | 'cancel';
  actorId: string;
  spellId: string;
  origin: { x: number; y: number };
  direction: { x: number; y: number } | null;
  slotLevel: number | null;
};

export type CombatParticipantStatusResponse = {
  participant_id: string;
  encounter_id: string;
  current_hp: number;
  max_hp: number;
  temp_hp: number;
  is_conscious: boolean;
  death_saves_successes: number;
  death_saves_failures: number;
  damage_resistances: string[];
  damage_immunities: string[];
  damage_vulnerabilities: string[];
};

export type AdvanceNpcTurnsResponse = {
  results: Array<{
    action: {
      actor_id: string;
      action_type: string;
      target_ids: string[];
      weapon_id: string | null;
      spell_id: string | null;
      slot_level: number | null;
      movement_feet: number;
    };
    /** Forward-compatible ordering metadata from the authoritative engine stream. */
    round?: number;
    sequence?: number;
    sequenceNumber?: number;
    order?: number;
    outcomes: Array<Record<string, unknown>>;
    engineResult?: unknown;
    actorIsPlayer: false;
    transcriptLines: string[];
  }>;
  currentParticipant: {
    id: string;
    name: string;
    /** The name the result cards show for this seat, when it differs from `name` (#876). */
    displayName?: string | null;
    participantType: string;
    /** `standing`, `dying`, `stabilized` or `dead`: the server's state machine (#2518). */
    vitalState?: string;
  } | null;
  round?: number;
  sequence?: number;
  combatEnded: boolean;
  /** #2517: why the encounter ended (e.g. 'party_defeated'), when combatEnded. */
  endedReason?: string | null;
  iterationCount: number;
  iterationCap: number;
  capReached: boolean;
  transcriptLines: string[];
};

export type JournalHandoutEntry = {
  id: string;
  sessionId: string;
  sessionNumber: number | null;
  recipient: string | null;
  mode: 'authored' | 'improvised';
  key: string | null;
  title: string;
  body: string | null;
  giver: string;
  assetPath: string | null;
  /**
   * #2069: the server found an object at `assetPath`. Only then does the card ask for the image.
   * Absent on a handout saved into a DM message before this field existed: that reads as no image.
   */
  imageAvailable?: boolean;
  createdAt: string;
};

export type JournalFact = {
  id: string;
  type: 'npc' | 'item' | 'quest' | 'location' | 'plot_point';
  content: string;
  createdAt: string;
  /** The person or place this row goes under (#2079). */
  entry?: JournalName;
};

export type WorldBuilderStats = {
  locations: number;
  npcs: number;
  quests: number;
  totalElements: number;
};

/** Kinds the server allowlists for `POST /v1/telemetry/client-failure` (see #1680). */
export type ClientFailureKind =
  | 'lore_injection_failed'
  | 'scene_state_fetch_failed'
  | 'story_before_fetch_failed'
  | 'combat_intent_failed'
  | 'stale_client_detected'
  | 'malformed_ws_frame'
  | 'missing_starter_campaign_id'
  | 'invalid_ability_score_key'
  | 'unhandled_promise_rejection'
  | 'react_error_boundary'
  | 'client_turn_failure'
  | 'auth_refresh_check_skipped'
  | 'narrated_death_without_engine'
  | 'failed_check_harm_without_engine'
  | 'narrated_dead_npc_acting'
  | 'confrontation_without_combat_entry'
  | 'narrated_enemy_hp_number';

/** Optional context the server logs alongside a client failure (#2515). */
export type ClientFailureDetails = {
  /** Human-readable failure message; the server truncates it to 500 chars in the log. */
  message?: string;
  /** Component the failure came from (e.g. the error-boundary's caught component). */
  component?: string;
  /** React's component stack, capped before transport and server logging. */
  componentStack?: string;
  /** Client route (path) active when the failure happened. */
  route?: string;
  /** #783: DM message id for the failed turn (turn-failure beacon). */
  messageId?: string;
  /** #783: last SSE event type seen before the failure (turn-failure beacon). */
  lastEventType?: string;
  /** #783: ms from turn start to the failure (turn-failure beacon). */
  elapsedMs?: number;
  /** #783: whether a provisional DM row was fetched on reload (turn-failure beacon). */
  provisionalFetched?: boolean;
};

/** #2336: `StoryToContinue` of the server (services/session/next-session.ts). */
export type StoryBefore = {
  scene: string | null;
  recap: string | null;
  lines: Array<{ speaker: 'player' | 'dm'; text: string }>;
};

export type NarrativeSceneStateResponse = {
  scene_state: string | null;
};

/** The longest time that a story waits for the board after the turn (#2236). */
const TELLING_BOARD_TIMEOUT_MS = 4_000;

async function requestResponse(path: string, init: FetchWithAuthOptions = {}): Promise<Response> {
  await waitForAuth();
  const res = await fetchWithAuth(path, init);
  logServerRequestId(path, res);
  return res;
}

export class UserDataApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'UserDataApiRequestError';
  }
}

/**
 * #2517: the session-messages refusal for a fallen character (409 +
 * `terminalState: 'party_defeated'`). Every layer that sees a save fail —
 * the persistence queue and the send handler — recognizes it here so the
 * fallen end state replaces the game with no generic error on top.
 */
export function isTerminalDefeatError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { status?: unknown; payload?: unknown };
  if (candidate.status !== 409) return false;
  const payload = candidate.payload as { terminalState?: unknown } | undefined;
  return payload?.terminalState === 'party_defeated';
}

/**
 * The message a failed request reports: the server's label, its status, and the first
 * validation issues it named. Run 11's 422s logged only "Internal Server Error" (#2280).
 */
function requestErrorMessage(status: number, payload: Record<string, unknown> | null): string {
  const label = typeof payload?.error === 'string' ? payload.error : 'Request failed';
  const issues = Array.isArray(payload?.issues)
    ? payload.issues
        .slice(0, 3)
        .map((issue) => {
          const { path, message } = (issue ?? {}) as { path?: unknown; message?: unknown };
          return [path, message].filter((part) => typeof part === 'string' && part).join(' ');
        })
        .filter(Boolean)
    : [];
  const detail =
    issues.length > 0
      ? issues.join('; ')
      : typeof payload?.message === 'string'
        ? payload.message
        : '';
  return `${label} (${status})${detail ? `: ${detail}` : ''}`;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs?: number | null,
): Promise<T> {
  // Wait for AuthContext to verify/refresh the session before reading the
  // token — otherwise cold page loads race out with a stale/expired token.
  await waitForAuth();
  const response = await fetchWithAuth(path, {
    ...init,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    headers: {
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  logServerRequestId(path, response);

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    throw new UserDataApiRequestError(
      requestErrorMessage(response.status, payload),
      response.status,
      payload ?? {},
    );
  }

  const payload = (await response.json()) as T & { error?: unknown };
  if (payload && typeof payload === 'object' && typeof payload.error === 'string') {
    throw new Error(payload.error);
  }
  const engineRows = (payload as { engineRows?: unknown[] })?.engineRows;
  if (engineRows?.length && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('session-engine-rows', { detail: engineRows }));
  }
  return payload;
}

/** Client-side caps mirroring the client-failure payload the server accepts (#2515). */
const CLIENT_FAILURE_MESSAGE_MAX_CHARS = 500;
const CLIENT_FAILURE_ERROR_MAX_CHARS = 2_000;

export const userDataApi = {
  createSession: (payload: Record<string, unknown>): Promise<any> =>
    request('/v1/sessions', { method: 'POST', body: JSON.stringify(payload) }),
  getSession: (sessionId: string): Promise<any> =>
    request(`/v1/sessions/${encodeURIComponent(sessionId)}`),
  /** #1669: the completed sessions this user can resume in one adventure. */
  listResumableSessions: (campaignId: string, characterId?: string): Promise<any[]> => {
    const query = new URLSearchParams({ campaign_id: campaignId });
    if (characterId) query.set('character_id', characterId);
    return request(`/v1/sessions/resumable?${query.toString()}`);
  },
  /** #2336: what the opening of a later session continues; null for a start from the beginning. */
  getStoryBefore: async (sessionId: string): Promise<StoryBefore | null> =>
    (
      await request<{ story: StoryBefore | null }>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/story-before`,
      )
    ).story,
  /** #1669: Resume session. A refusal is a 409 whose message says why. */
  resumeSession: (sessionId: string): Promise<any> =>
    request(`/v1/sessions/${encodeURIComponent(sessionId)}/resume`, { method: 'POST' }),
  listSessions: (
    filters: {
      campaignId?: string;
      characterId?: string;
      status?: string;
      starterOnly?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<SessionListApiRow[]> => {
    const query = new URLSearchParams();
    if (filters.campaignId) query.set('campaign_id', filters.campaignId);
    if (filters.characterId) query.set('character_id', filters.characterId);
    if (filters.status) query.set('status', filters.status);
    if (filters.starterOnly) query.set('starter_only', 'true');
    if (filters.limit != null) query.set('limit', String(filters.limit));
    if (filters.offset != null) query.set('offset', String(filters.offset));
    return request(`/v1/sessions?${query.toString()}`);
  },
  updateSession: (sessionId: string, payload: Record<string, unknown>): Promise<any> =>
    request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  completeSession: (sessionId: string, summary?: string): Promise<any> =>
    request(`/v1/sessions/${encodeURIComponent(sessionId)}/complete`, {
      method: 'POST',
      body: JSON.stringify({ summary }),
    }),
  listQuests: (campaignId: string, status?: string): Promise<any[]> => {
    const query = new URLSearchParams({ campaign_id: campaignId });
    if (status) query.set('status', status);
    return request(`/v1/quests?${query.toString()}`);
  },
  createQuest: (payload: Record<string, unknown>): Promise<any> =>
    request('/v1/quests', { method: 'POST', body: JSON.stringify(payload) }),
  upsertQuest: (payload: Record<string, unknown>): Promise<any> =>
    request('/v1/quests/upsert', { method: 'POST', body: JSON.stringify(payload) }),
  getWorldBuilderStats: (campaignId: string): Promise<WorldBuilderStats> => {
    const query = new URLSearchParams({ campaign_id: campaignId });
    return request(`/v1/world-builder/stats?${query.toString()}`);
  },
  findWorldBuilderNpc: async (campaignId: string, name: string): Promise<any | null> => {
    const query = new URLSearchParams({ campaign_id: campaignId, name });
    const rows = await request<any[]>(`/v1/world-builder/npcs?${query.toString()}`);
    return rows[0] ?? null;
  },
  findWorldBuilderLocation: async (campaignId: string, name: string): Promise<any | null> => {
    const query = new URLSearchParams({ campaign_id: campaignId, name });
    const rows = await request<any[]>(`/v1/world-builder/locations?${query.toString()}`);
    return rows[0] ?? null;
  },
  createWorldBuilderNpc: (payload: Record<string, unknown>): Promise<any> =>
    request('/v1/world-builder/npcs', { method: 'POST', body: JSON.stringify(payload) }),
  createWorldBuilderLocation: (payload: Record<string, unknown>): Promise<any> =>
    request('/v1/world-builder/locations', { method: 'POST', body: JSON.stringify(payload) }),
  listStarterCharacterTemplates: (campaignId: string): Promise<any[]> =>
    request(`/v1/starter-character-templates?campaign_id=${encodeURIComponent(campaignId)}`),
  getStarterCharacterTemplate: (templateId: string): Promise<any | null> =>
    request(`/v1/starter-character-templates?id=${encodeURIComponent(templateId)}`),
  listCharacterQuestProgress: (characterId: string): Promise<any[]> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/quest-progress`),
  getSessionContext: (sessionId: string): Promise<SessionContextPayload> =>
    request(`/v1/sessions/${encodeURIComponent(sessionId)}/context`),
  getTacticalMapContext: (
    sessionId: string,
    entityId: string,
    signal?: AbortSignal,
  ): Promise<Response> =>
    requestResponse(
      `/v1/sessions/${encodeURIComponent(sessionId)}/tactical-map/context/${encodeURIComponent(entityId)}`,
      signal ? { signal } : undefined,
    ),
  /** The board after the last resolved action, for the telling. It spends no one-shot facts (#2236). */
  getTacticalMapForTelling: (
    sessionId: string,
    entityId: string,
    signal?: AbortSignal,
  ): Promise<Response> =>
    requestResponse(
      `/v1/sessions/${encodeURIComponent(sessionId)}/tactical-map/context/${encodeURIComponent(entityId)}?telling=1`,
      // The story waits for this read, so one short attempt: the old board is the fallback.
      { ...(signal ? { signal } : {}), retryBudgetMs: 0, timeoutMs: TELLING_BOARD_TIMEOUT_MS },
    ),
  detectDeclaredAttack: (
    sessionId: string,
    payload: DeclaredAttackCheckPayload,
  ): Promise<Response> =>
    requestResponse(`/v1/combat/sessions/${encodeURIComponent(sessionId)}/declared-attack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  enterCombat: (
    sessionId: string,
    payload: CombatEntryPayload,
    signal?: AbortSignal,
  ): Promise<Response> =>
    requestResponse(`/v1/combat/sessions/${encodeURIComponent(sessionId)}/enter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    }),
  /** #913: the player declined the stored proposal, so the poll must not offer it again. */
  declinePendingCombatEntry: (sessionId: string): Promise<Response> =>
    requestResponse(`/v1/combat/sessions/${encodeURIComponent(sessionId)}/pending`, {
      method: 'DELETE',
    }),
  setPendingCombatIntent: (
    encounterId: string,
    payload: PendingCombatIntentPayload,
  ): Promise<Response> =>
    requestResponse(`/v1/combat/${encodeURIComponent(encounterId)}/pending-intent`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  clearPendingCombatIntent: (encounterId: string, signal?: AbortSignal): Promise<Response> =>
    requestResponse(`/v1/combat/${encodeURIComponent(encounterId)}/pending-intent`, {
      method: 'DELETE',
      ...(signal ? { signal } : {}),
    }),
  promotePendingCombatIntent: (encounterId: string): Promise<Response> =>
    requestResponse(`/v1/combat/${encodeURIComponent(encounterId)}/pending-intent/promote`, {
      method: 'POST',
    }),
  getCharacterCombatStatus: (
    characterId: string,
  ): Promise<CombatParticipantStatusResponse | null> =>
    request(`/v1/combat/characters/${encodeURIComponent(characterId)}/combat-status`),
  getActiveCombat: (sessionId: string): Promise<Response> =>
    requestResponse(`/v1/combat/sessions/${encodeURIComponent(sessionId)}/active`),
  /**
   * #2517: whether the session's character has fallen, from the session
   * load payload (`GET /v1/sessions/:id/context`). `vital_state` on
   * `character_stats` is the single truth for "dead" — written by the
   * server's vitals mirror during the killing resolution — so load,
   * reload and reconnect all gate on the same flag. Returns null while
   * the character lives (including "no stats row yet").
   */
  fetchSessionFallenState: async (sessionId: string): Promise<SessionFallenState | null> => {
    const context = await request<SessionContextPayload>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/context`,
    );
    const stats = context.character?.character_stats?.[0];
    if (!stats || stats.vital_state !== 'dead') return null;
    const campaignRecord = context.campaign ?? {};
    const characterRecord = context.character ?? {};
    return {
      characterId:
        context.character_id ??
        (typeof characterRecord.id === 'string' ? characterRecord.id : null),
      characterName: typeof characterRecord.name === 'string' ? characterRecord.name : null,
      campaignId:
        context.campaign_id ?? (typeof campaignRecord.id === 'string' ? campaignRecord.id : null),
      campaignName: typeof campaignRecord.name === 'string' ? campaignRecord.name : null,
      starterCampaignId: context.starter_campaign_id ?? null,
      diedAt: stats.died_at ?? null,
    };
  },
  /**
   * #1020: whether the session is a completed one-shot, from the session
   * load payload (`GET /v1/sessions/:id/context`) — the restore half of the
   * completion end state, as `fetchSessionFallenState` is for the fallen
   * one. The single truth is the server's: the session's `status`, read in
   * the same payload the game screen already loads, so load, reload and
   * reconnect all gate on the same state. Returns null unless the session
   * is completed, its campaign is a one-shot (`campaignLength`), and it
   * carries the summary its completion was stored with.
   */
  fetchSessionCompletionState: async (
    sessionId: string,
  ): Promise<SessionCompletionState | null> => {
    const context = await request<SessionContextPayload>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/context`,
    );
    const campaignRecord = context.campaign ?? {};
    const status = typeof context.status === 'string' ? context.status : null;
    const campaignLength =
      typeof campaignRecord.campaignLength === 'string' ? campaignRecord.campaignLength : null;
    const summary = typeof context.summary === 'string' ? context.summary : null;
    if (!summary || !isFinishedOneShotSession({ status, campaignLength, summary })) {
      return null;
    }
    const characterRecord = context.character ?? {};
    return {
      characterId:
        context.character_id ??
        (typeof characterRecord.id === 'string' ? characterRecord.id : null),
      characterName: typeof characterRecord.name === 'string' ? characterRecord.name : null,
      campaignId:
        context.campaign_id ?? (typeof campaignRecord.id === 'string' ? campaignRecord.id : null),
      campaignName: typeof campaignRecord.name === 'string' ? campaignRecord.name : null,
      starterCampaignId: context.starter_campaign_id ?? null,
      summary,
    };
  },
  endTacticalMap: (
    sessionId: string,
    signal?: AbortSignal,
    combatExits?: Array<{ participant_id: string; exit: 'fled' | 'surrendered' | 'withdrew' }>,
  ): Promise<Response> =>
    requestResponse(`/v1/sessions/${encodeURIComponent(sessionId)}/tactical-map/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ combat_exits: combatExits ?? [] }),
      ...(signal ? { signal } : {}),
    }),
  applyDmTacticalActions: (
    sessionId: string,
    actions: TacticalMapActionPayload[],
    signal?: AbortSignal,
    // #841: the DM reply these actions came from. The server binds its
    // corrective model call to a reply the session owns.
    dmReplyId?: string,
  ): Promise<Response> =>
    requestResponse(`/v1/sessions/${encodeURIComponent(sessionId)}/tactical-map/dm-actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions, ...(dmReplyId ? { dmReplyId } : {}) }),
      ...(signal ? { signal } : {}),
    }),
  applyDmHandoutActions: (
    sessionId: string,
    actions: Array<{
      mode: 'authored' | 'improvised';
      key: string | null;
      title: string;
      body: string | null;
      giver: string;
    }>,
    signal?: AbortSignal,
    // #841: the DM reply these actions came from. The server binds its
    // corrective model call to a reply the session owns.
    dmReplyId?: string,
  ): Promise<Response> =>
    requestResponse(`/v1/sessions/${encodeURIComponent(sessionId)}/handout-actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions, ...(dmReplyId ? { dmReplyId } : {}) }),
      ...(signal ? { signal } : {}),
    }),
  getSessionJournal: (sessionId: string): Promise<{ entries: JournalHandoutEntry[] }> =>
    request(`/v1/sessions/${encodeURIComponent(sessionId)}/journal`),
  resolveAoECast: (
    sessionId: string,
    payload: AoECastPayload,
    signal?: AbortSignal,
  ): Promise<Response> =>
    requestResponse(`/v1/sessions/${encodeURIComponent(sessionId)}/tactical-map/aoe-cast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    }),
  listCampaigns: (): Promise<any[]> => request('/v1/campaigns'),
  getCampaign: (campaignId: string): Promise<any> =>
    request(`/v1/campaigns/${encodeURIComponent(campaignId)}`),
  listPublicCampaignTemplates: (): Promise<any[]> => request('/v1/public/campaign-templates'),
  createCampaign: (payload: CampaignPayload): Promise<any> =>
    request('/v1/campaigns', {
      method: 'POST',
      body: JSON.stringify(prepareCampaignPayload(payload)),
    }),
  updateCampaign: (campaignId: string, payload: Record<string, unknown>): Promise<any> =>
    request(`/v1/campaigns/${encodeURIComponent(campaignId)}`, {
      method: 'PUT',
      body: JSON.stringify(prepareCampaignPayload(payload)),
    }),
  deleteCampaign: (campaignId: string): Promise<void> =>
    request(`/v1/campaigns/${encodeURIComponent(campaignId)}`, { method: 'DELETE' }),
  /** `offset` counts from the newest row: offset 0 is the newest page, returned oldest-first. */
  listSessionMessages: (sessionId: string, offset = 0, limit = 50): Promise<SessionMessagePage> =>
    request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/messages?offset=${offset}&limit=${limit}`,
    ),
  saveSessionMessages: (
    sessionId: string,
    messages: SessionMessagePayload | SessionMessagePayload[],
    timeoutMs?: number | null,
  ): Promise<any> =>
    request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(messages),
      },
      timeoutMs,
    ),
  listMemories: (sessionId: string, options: MemoryQuery = {}): Promise<any[]> => {
    const query = new URLSearchParams({ session_id: sessionId });
    if (options.limit) query.set('limit', String(options.limit));
    if (options.category) query.set('category', options.category);
    if (options.recentMinutes) query.set('recent_minutes', String(options.recentMinutes));
    if (options.minNarrativeWeight) {
      query.set('min_narrative_weight', String(options.minNarrativeWeight));
    }
    if (options.top) query.set('top', 'true');
    return request(`/v1/memories?${query.toString()}`);
  },
  createMemories: (records: Record<string, unknown>[]): Promise<any[]> =>
    request('/v1/memories', { method: 'POST', body: JSON.stringify(records) }),
  getMemory: (memoryId: string): Promise<any> =>
    request(`/v1/memories/${encodeURIComponent(memoryId)}`),
  updateMemoryContent: (memoryId: string, content: string): Promise<void> =>
    request(`/v1/memories/${encodeURIComponent(memoryId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ content }),
    }),
  updateMemoryScores: (
    memoryId: string,
    updates: { importance?: number; narrative_weight?: number },
  ): Promise<void> =>
    request(`/v1/memories/${encodeURIComponent(memoryId)}/scores`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    }),
  /** `places` and `people` are absent from a server older than the client, during a deploy (#2079). */
  getJournalFacts: (
    sessionId: string,
  ): Promise<{ facts: JournalFact[]; places?: JournalPlace[]; people?: JournalName[] }> =>
    request(`/v1/memories/journal?session_id=${encodeURIComponent(sessionId)}`),
  recallMemories: (sessionId: string, query: string, limit: number): Promise<any[]> =>
    request('/v1/memories/recall', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId, query, limit }),
    }),
  matchMemories: (
    sessionId: string,
    embedding: string,
    limit: number,
    threshold: number,
  ): Promise<any[]> =>
    request('/v1/memories/match', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId, embedding, limit, threshold }),
    }),
  getNarrativeSceneState: (sessionId: string): Promise<NarrativeSceneStateResponse> =>
    request(`/v1/narrative-facts/scene-state?session_id=${encodeURIComponent(sessionId)}`),
  listCharacters: async (campaignId?: string): Promise<any[]> => {
    const characters = await request<any[]>(
      `/v1/characters${campaignId ? `?campaign_id=${encodeURIComponent(campaignId)}` : ''}`,
    );
    return characters.map(normalizeCharacter);
  },
  getCharacter: async (characterId: string): Promise<any> =>
    normalizeCharacter(
      await request<Record<string, any>>(`/v1/characters/${encodeURIComponent(characterId)}`),
    ),
  createCharacter: (payload: CharacterPayload): Promise<any> =>
    request('/v1/characters', {
      method: 'POST',
      body: JSON.stringify(prepareCharacterPayload(payload)),
    }),
  updateCharacter: (characterId: string, payload: Record<string, unknown>): Promise<any> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}`, {
      method: 'PUT',
      body: JSON.stringify(prepareCharacterPayload(payload)),
    }),
  updateCharacterStats: (characterId: string, payload: CharacterStatsPayload): Promise<void> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/stats`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  applyCharacterDamage: (
    characterId: string,
    amount: number,
    damageType?: DamageType,
  ): Promise<{
    currentHitPoints: number;
    temporaryHitPoints: number;
    /** The engine's sentences for what the damage did (dropped to 0, a failure, instant death). */
    engineLines?: string[];
    /**
     * #709: the concentration check this hit forced, present only when the
     * character was concentrating when the damage landed.
     */
    concentration?: {
      hadConcentration: boolean;
      saveTriggered: boolean;
      dc?: number;
      roll?: number;
      total?: number;
      success?: boolean;
      dropped?: boolean;
      droppedSpell?: string;
      spellName?: string;
      incapacitated?: boolean;
    };
  }> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/damage`, {
      method: 'POST',
      body: JSON.stringify({ amount, ...(damageType ? { damageType } : {}) }),
    }),
  /**
   * #214: server-side heal delta. The server adds the amount and clamps to max
   * HP — the client never sends an absolute HP, so a combat or DM HP change
   * made in between is not lost.
   */
  applyCharacterHealing: (
    characterId: string,
    amount: number,
  ): Promise<{
    currentHitPoints: number;
    temporaryHitPoints: number;
  }> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/heal`, {
      method: 'POST',
      body: JSON.stringify({ amount }),
    }),
  /**
   * #1414: spend Inspiration server-side. The client arms advantage locally; the roll that
   * consumes it pays here. Throws UserDataApiRequestError (409) when the flag is already
   * false — the caller disarms and rolls without advantage instead of losing the roll.
   */
  spendInspiration: (characterId: string): Promise<{ inspiration: boolean }> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/spend-inspiration`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  /**
   * #1576: Second Wind from the sheet. The engine rolls 1d10 plus the fighter level, heals and
   * spends the use in one transaction; the numbers returned are the ones the sheet shows. The
   * body is the shared fixture (shared/test-fixtures/second-wind-sheet.ts).
   */
  secondWind: (
    characterId: string,
  ): Promise<{
    roll: number;
    fighterLevel: number;
    healed: number;
    newHp: number;
    maxHp: number;
    usesRemaining: number;
  }> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/second-wind`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  /**
   * #2213: one level, when the XP has reached it. The body is the shared fixture
   * (shared/test-fixtures/level-up.ts).
   */
  levelUp: (characterId: string): Promise<{ newLevel: number; hpGained: number }> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/level-up`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  /** #2373: what the adventure of this session gave its hero, for the end screen. */
  adventureGains: (sessionId: string): Promise<AdventureGains> =>
    request(`/v1/progression/sessions/${encodeURIComponent(sessionId)}/gains`),
  /** #2232: put the hero at a level, with everything the level gives (SET_LEVEL_BODY). */
  setLevel: (
    characterId: string,
    level: number,
  ): Promise<{ oldLevel: number; newLevel: number; hitPointsGained: number }> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/level`, {
      method: 'POST',
      body: JSON.stringify({ level }),
    }),
  /** #2232: the choices the hero's levels give and that are not made yet. */
  levelChoices: (characterId: string): Promise<LevelChoices> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/level-choices`),
  /** #2232: take one of them. The body is the shared fixture (shared/test-fixtures/level-choice.ts). */
  makeLevelChoice: (characterId: string, choice: LevelChoice): Promise<LevelChoiceResult> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/level-choices`, {
      method: 'POST',
      body: JSON.stringify(choice),
    }),
  /**
   * #1554: Lay on Hands out of combat. The body is the shared sheet body (see
   * shared/test-fixtures/lay-on-hands-intent.ts); the engine draws the pool and heals.
   */
  layOnHands: (
    characterId: string,
    body: { amount?: number; cure?: 'disease' | 'poison'; targetCharacterId?: string },
  ): Promise<{ healed: number; poolRemaining: number; poolMax: number; message: string }> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/lay-on-hands`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /**
   * #214: 2014 5e temp HP do not stack — the server keeps the higher of the
   * current and the new value.
   */
  applyCharacterTempHp: (
    characterId: string,
    amount: number,
  ): Promise<{
    temporaryHitPoints: number;
  }> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/temp-hp`, {
      method: 'POST',
      body: JSON.stringify({ amount }),
    }),
  deleteCharacter: (characterId: string): Promise<void> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}`, { method: 'DELETE' }),
  /**
   * The character's equipped weapons and armour, resolved server-side through the same code
   * the attack engine uses. Consumed by the DM prompt builder, which must describe the gear
   * the engine will actually roll with rather than a class-default guess.
   */
  getCharacterLoadout: (characterId: string): Promise<EquippedLoadout> =>
    request(`/v1/characters/${encodeURIComponent(characterId)}/loadout`),
  /**
   * Report a continuity-path failure the client alone can see (a lore fetch that failed, a
   * scene-state fetch that came back null) so it pages through the same `alert()` path as
   * server-side continuity failures (#1680).
   *
   * Every report also carries the fields the server logs at info level (#2515): the
   * running bundle (`APP_BUILD_VERSION`), the client timestamp, and the active route
   * unless the caller overrides it, so a failure line in the server log says what
   * failed, where, and on which build.
   *
   * Deliberately fire-and-forget: this must never throw into, delay, or otherwise affect the
   * turn that triggered it. Callers should `void` this call rather than await it.
   */
  reportClientFailure: (
    kind: ClientFailureKind,
    sessionId?: string,
    error?: string,
    details?: ClientFailureDetails,
  ): void => {
    request('/v1/telemetry/client-failure', {
      method: 'POST',
      body: JSON.stringify({
        kind,
        sessionId,
        // Capped here (and truncated, never rejected, by the server schema) so a
        // failure with a very long message — an HTML error page, a serialized
        // response — still posts instead of being dropped whole (#2515).
        error: error?.slice(0, CLIENT_FAILURE_ERROR_MAX_CHARS),
        message: (details?.message ?? error)?.slice(0, CLIENT_FAILURE_MESSAGE_MAX_CHARS),
        component: details?.component,
        componentStack: details?.componentStack?.slice(0, CLIENT_FAILURE_ERROR_MAX_CHARS),
        route:
          details?.route ?? (typeof window !== 'undefined' ? window.location.pathname : undefined),
        bundle: APP_BUILD_VERSION,
        clientTimestamp: new Date().toISOString(),
        // #783: turn-failure beacon fields (only sent for client_turn_failure).
        messageId: details?.messageId,
        lastEventType: details?.lastEventType,
        elapsedMs: details?.elapsedMs,
        provisionalFetched: details?.provisionalFetched,
      }),
    }).catch(() => {
      // Swallow: a failed failure-report must never itself fail anything.
    });
  },
};
