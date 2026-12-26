import { useCallback, useEffect, useSyncExternalStore } from 'react';

import type { AuthoritativeCombatPayload } from '@/contexts/combat/authoritative-combat-state';

import { SessionExpiredError } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

export interface CombatHP {
  current_hp: number;
  max_hp: number;
  temp_hp: number;
  is_conscious: boolean;
}

const COMBAT_STATUS_POLL_MS = 5_000;

/**
 * Besides `combat-state-updated`: a story change at the end of a turn, and the session socket back
 * after a drop (the events it missed are lost).
 */
const READ_AGAIN_EVENTS = ['character-state-updated', 'session-socket-reconnected'] as const;

/** The character's HP as a `combat_state_updated` event carries it, or null when it does not. */
function combatHPFromEvent(event: Event, characterId: string): CombatHP | null {
  const detail = (event as CustomEvent<{ combat?: AuthoritativeCombatPayload } | null>).detail;
  const status = detail?.combat?.participants.find(
    (participant) => participant.characterId === characterId,
  )?.status;
  if (!status) return null;
  return {
    current_hp: status.currentHp,
    max_hp: status.maxHp,
    temp_hp: status.tempHp,
    is_conscious: status.isConscious,
  };
}

/** One character's combat HP, read once for every component that shows it (#2344). */
interface CombatHPSource {
  subscribe: (listener: () => void) => () => void;
  read: () => CombatHP | null;
  /** The page's own fight started or ended: read now. The first call only records it. */
  noteFight: (encounterId: string | null) => void;
}

function createSource(characterId: string, onIdle: () => void): CombatHPSource {
  const listeners = new Set<() => void>();
  let hp: CombatHP | null = null;
  let encounterId: string | null | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  // #2133: one end of turn sends several events, so several reads can be open at once. A read
  // that started before the newest HP on screen is old news, however late it lands.
  let started = 0;
  let shown = 0;

  const show = (next: CombatHP | null): void => {
    if (next === hp) return;
    hp = next;
    listeners.forEach((listener) => listener());
  };
  /** #2344: the server answers null when no fight runs, so there is nothing to poll for. */
  const poll = (on: boolean): void => {
    if (on === (timer !== undefined)) return;
    if (on) timer = setInterval(() => void fetchCombatStatus(), COMBAT_STATUS_POLL_MS);
    else {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const fetchCombatStatus = async (): Promise<void> => {
    const read = ++started;
    try {
      const status = await userDataApi.getCharacterCombatStatus(characterId);
      if (listeners.size === 0 || read < shown) return;
      shown = read;
      poll(Boolean(status) || Boolean(encounterId));
      show(
        status
          ? {
              current_hp: status.current_hp,
              max_hp: status.max_hp,
              temp_hp: status.temp_hp,
              is_conscious: status.is_conscious,
            }
          : null,
      );
    } catch (error) {
      if (listeners.size === 0) return;
      if (error instanceof SessionExpiredError) {
        // The session ended: stop polling instead of sending 401s
        // until unmount. Other failures keep retrying on the interval.
        poll(false);
        show(null);
        return;
      }
      if (read >= shown) {
        shown = read;
        poll(true);
        show(null);
      }
      logger.error('[useCombatHP] Failed to fetch combat status:', error);
    }
  };

  // #1822: the engine's new HP comes with the combat state, so read it then. The poll above is
  // the fallback; without this, the header and the table panel showed the old HP for up to 5 s.
  // #2133: the socket's event carries that HP, so show it at once. An event without it (the pull
  // in use-authoritative-combat-sync) still asks the server.
  const onCombatState = (event: Event): void => {
    const eventHP = combatHPFromEvent(event, characterId);
    if (!eventHP) {
      void fetchCombatStatus();
      return;
    }
    shown = ++started;
    poll(true);
    show(eventHP);
  };
  const readAgain = (): void => void fetchCombatStatus();

  const open = (): void => {
    window.addEventListener('combat-state-updated', onCombatState);
    READ_AGAIN_EVENTS.forEach((name) => window.addEventListener(name, readAgain));
    void fetchCombatStatus();
  };
  const close = (): void => {
    window.removeEventListener('combat-state-updated', onCombatState);
    READ_AGAIN_EVENTS.forEach((name) => window.removeEventListener(name, readAgain));
    poll(false);
    onIdle();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) open();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) close();
      };
    },
    read: () => hp,
    noteFight: (next) => {
      if (next === encounterId) return;
      const first = encounterId === undefined;
      encounterId = next;
      if (!first) void fetchCombatStatus();
    },
  };
}

const sources = new Map<string, CombatHPSource>();

function sourceOf(characterId: string): CombatHPSource {
  const existing = sources.get(characterId);
  if (existing) return existing;
  const made = createSource(characterId, () => {
    if (sources.get(characterId) === made) sources.delete(characterId);
  });
  sources.set(characterId, made);
  return made;
}

/**
 * A character's HP in the fight that runs now, or null when there is none: then the stored sheet
 * HP is the one to show.
 *
 * This used to query combat tables and subscribe to Postgres changes with the browser anon
 * key. Combat status is now polled from server-bun so the table revoke can happen after the
 * code deploy without leaving a client-side realtime dependency behind.
 *
 * #2344: every component on the page shares one read, and it repeats only while a fight runs.
 * Five components with a timer each sent 48 requests a minute from an idle page; a Free player
 * has 60. `encounterId` is the page's own fight, when the caller knows it.
 */
export function useCombatHP(
  characterId: string | undefined,
  encounterId?: string | null,
): CombatHP | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      characterId ? sourceOf(characterId).subscribe(listener) : () => undefined,
    [characterId],
  );
  const read = useCallback(
    () => (characterId ? (sources.get(characterId)?.read() ?? null) : null),
    [characterId],
  );
  const combatHP = useSyncExternalStore(subscribe, read, read);
  // After the store hook: its subscription makes the source that this effect needs.
  useEffect(() => {
    if (characterId && encounterId !== undefined) sources.get(characterId)?.noteFight(encounterId);
  }, [characterId, encounterId]);
  return combatHP;
}
