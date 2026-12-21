import { userDataApi } from '@/services/user-data-api';

export async function loadPlaythroughSessions(campaignId: string): Promise<unknown[]> {
  const sessions: unknown[] = [];
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await userDataApi.listSessions({ campaignId, limit, offset });
    sessions.push(...page);
    if (page.length < limit) return sessions;
  }
}

export interface SavedPlaythrough {
  characterId: string;
  campaignId: string;
  name: string;
  hpCurrent: number | null;
  hpMax: number | null;
  sessionNumber: number;
  /** ISO time of the newest session update, or null when none of the sessions had one. */
  lastPlayedAt: string | null;
  finished: boolean;
  fallen: boolean;
  /** #2015: the hero's latest session (highest number, later update on a tie). */
  latestSessionId: string | null;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;

const asNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const asTime = (value: unknown): { iso: string; ms: number } | null => {
  if (typeof value !== 'string' || value.length === 0) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  return { iso: value, ms };
};

const statsOf = (character: Record<string, unknown> | null): Record<string, unknown> | null => {
  if (!character) return null;
  const direct = asRecord(character.stats);
  if (direct) return direct;
  const rows = character.character_stats;
  if (!Array.isArray(rows)) return null;
  return asRecord(rows[0]);
};

const readVitals = (
  characters: readonly unknown[],
  characterId: string,
): { hpCurrent: number | null; hpMax: number | null; fallen: boolean } => {
  for (const entry of characters) {
    const character = asRecord(entry);
    if (!character || character.id !== characterId) continue;
    const stats = statsOf(character);
    return {
      hpCurrent: asNumber(stats?.current_hit_points),
      hpMax: asNumber(stats?.max_hit_points),
      fallen: stats?.vital_state === 'dead',
    };
  }
  return { hpCurrent: null, hpMax: null, fallen: false };
};

/**
 * #1741: a hero is the same premade when its template id is the one being started. A renamed
 * hero still matches. A hero made before #1741 has no template id and matches by its name.
 */
const isSameHero = (
  character: Record<string, unknown>,
  input: { starterTemplateId: string; heroName: string },
): boolean => {
  const templateId = character.starter_template_id;
  if (typeof templateId === 'string' && templateId.length > 0) {
    return templateId === input.starterTemplateId;
  }
  return character.name === input.heroName;
};

interface Bucket {
  name: string;
  sessionNumber: number;
  rank: number;
  rankUpdated: number;
  lastPlayedAt: string | null;
  lastPlayedMs: number;
  finished: boolean;
  latestSessionId: string | null;
}

/**
 * One row per saved hero. The latest session is the highest session number,
 * and the later update breaks a tie. Last played is the newest update on any
 * of that hero's sessions. Newest last-played row comes first.
 */
export const buildSavedPlaythroughs = (input: {
  sessions: readonly unknown[];
  characters: readonly unknown[];
  starterCampaignId: string;
  /** #1741: the premade the player is starting. Heroes match by the template they were copied from. */
  starterTemplateId: string;
  /** The premade's title. Only for heroes made before #1741, which carry no template id. */
  heroName: string;
  campaignId: string;
}): SavedPlaythrough[] => {
  const buckets = new Map<string, Bucket>();

  for (const entry of input.sessions) {
    const session = asRecord(entry);
    if (!session || session.starter_campaign_id !== input.starterCampaignId) continue;
    if (session.status !== 'active' && session.status !== 'completed') continue;
    const characterId = session.character_id;
    if (typeof characterId !== 'string' || characterId.length === 0) continue;
    const character = asRecord(session.character);
    if (!character || !isSameHero(character, input)) continue;

    const sessionNumber = asNumber(session.session_number);
    const rank = sessionNumber ?? 0;
    const updated = asTime(session.updated_at);
    const current = buckets.get(characterId) ?? {
      name: typeof character.name === 'string' ? character.name : input.heroName,
      sessionNumber: sessionNumber ?? 1,
      rank: -1,
      rankUpdated: -1,
      lastPlayedAt: null,
      lastPlayedMs: -1,
      finished: false,
      latestSessionId: null,
    };

    if (updated && updated.ms >= current.lastPlayedMs) {
      current.lastPlayedMs = updated.ms;
      current.lastPlayedAt = updated.iso;
    }
    if (
      rank > current.rank ||
      (rank === current.rank && (updated?.ms ?? -1) >= current.rankUpdated)
    ) {
      current.rank = rank;
      current.rankUpdated = updated?.ms ?? -1;
      current.sessionNumber = sessionNumber ?? 1;
      current.finished = session.status === 'completed';
      current.latestSessionId = typeof session.id === 'string' ? session.id : null;
    }
    buckets.set(characterId, current);
  }

  const rows: SavedPlaythrough[] = [];
  for (const [characterId, bucket] of buckets) {
    const vitals = readVitals(input.characters, characterId);
    rows.push({
      characterId,
      campaignId: input.campaignId,
      name: bucket.name,
      hpCurrent: vitals.hpCurrent,
      hpMax: vitals.hpMax,
      sessionNumber: bucket.sessionNumber,
      lastPlayedAt: bucket.lastPlayedAt,
      finished: bucket.finished,
      fallen: vitals.fallen,
      latestSessionId: bucket.latestSessionId,
    });
  }

  rows.sort((a, b) => {
    const playedAt = (iso: string | null): number | null => {
      if (!iso) return null;
      const ms = Date.parse(iso);
      return Number.isNaN(ms) ? null : ms;
    };
    const aTime = playedAt(a.lastPlayedAt);
    const bTime = playedAt(b.lastPlayedAt);
    if (aTime === null && bTime === null) return 0;
    if (aTime === null) return 1;
    if (bTime === null) return -1;
    return bTime - aTime;
  });
  return rows;
};

/**
 * #2015: the saved playthroughs a premade start may continue. A hero whose latest session
 * finished the one-shot has no story left to continue: opening it again shows only the
 * completion screen. Such a row is left out here, so the start makes a new playthrough
 * from the template; the finished session itself stays in Saved games. The decision is the
 * session context read (`fetchSessionCompletionState`, the #1020/#1703 owner rule).
 */
export const withoutFinishedOneShots = async (
  rows: readonly SavedPlaythrough[],
): Promise<SavedPlaythrough[]> => {
  const kept: SavedPlaythrough[] = [];
  for (const row of rows) {
    if (row.finished && row.latestSessionId) {
      const completion = await userDataApi.fetchSessionCompletionState(row.latestSessionId);
      if (completion) continue;
    }
    kept.push(row);
  }
  return kept;
};

/**
 * #2080: a hero who has died is not a playthrough to continue. The session rows cannot tell: a
 * death in combat completes the session with no summary, a death outside combat leaves it `active`,
 * and neither row says who died. The single truth is the one the game screen gates on
 * (`fetchSessionFallenState`, the #2517 `vital_state` read in the session context), asked for each
 * hero's latest session. A failed read throws: the callers fail closed, because
 * resuming blind is how a fallen game opened twice for Hark.
 */
export const withoutFallenHeroes = async (
  rows: readonly SavedPlaythrough[],
): Promise<SavedPlaythrough[]> => {
  // One context read per hero, all at once: the answers are independent, and a row's place in the
  // result is its place in `rows`. Promise.all rejects on the first failed read, so the fail-closed
  // contract above holds exactly as it did with the reads in sequence.
  const fallen = await Promise.all(
    rows.map(async (row) =>
      row.latestSessionId
        ? Boolean(await userDataApi.fetchSessionFallenState(row.latestSessionId))
        : false,
    ),
  );
  return rows.filter((_, index) => !fallen[index]);
};

/**
 * The saved playthroughs a premade start may continue: no fallen hero (#2080) and no finished
 * one-shot (#2015). What is left is what "Play as" resumes, or lists in the picker. Both starts
 * (the explore page and the campaign picker's template pick) use this one rule.
 */
export const startablePlaythroughs = async (
  rows: readonly SavedPlaythrough[],
): Promise<SavedPlaythrough[]> => withoutFinishedOneShots(await withoutFallenHeroes(rows));

/** "last played 2 hours ago". A missing or unreadable time says unknown. */
export const relativeLastPlayed = (iso: string | null, now: number): string => {
  if (!iso) return 'last played unknown';
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return 'last played unknown';
  const minutes = Math.floor(Math.max(0, now - then) / 60000);
  if (minutes < 1) return 'last played just now';
  if (minutes < 60) {
    return `last played ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `last played ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  const days = Math.floor(hours / 24);
  return `last played ${days} ${days === 1 ? 'day' : 'days'} ago`;
};

export const playthroughLabel = (row: SavedPlaythrough, now: number): string => {
  const hp =
    row.hpCurrent !== null && row.hpMax !== null
      ? `HP ${row.hpCurrent}/${row.hpMax}`
      : 'HP unknown';
  const marks = [row.finished ? 'Finished' : null, row.fallen ? 'Fallen' : null]
    .filter((mark): mark is string => mark !== null)
    .join(' · ');
  const base = `${row.name} · ${hp} · Session ${row.sessionNumber} · ${relativeLastPlayed(row.lastPlayedAt, now)}`;
  return marks ? `${base} · ${marks}` : base;
};

/** Character list for HP and fallen. Missing client or a failed request leaves HP blank. */
export const loadPlaythroughCharacters = async (campaignId: string): Promise<unknown[]> => {
  if (typeof userDataApi.listCharacters !== 'function') return [];
  try {
    const rows: unknown = await userDataApi.listCharacters(campaignId);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
};
