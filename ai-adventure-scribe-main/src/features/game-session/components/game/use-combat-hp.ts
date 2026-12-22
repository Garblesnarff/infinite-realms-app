import { useEffect, useState } from 'react';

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

/**
 * Fetches a character's active-combat HP status through the authenticated server route.
 *
 * This used to query combat tables and subscribe to Postgres changes with the browser anon
 * key. Combat status is now polled from server-bun so the table revoke can happen after the
 * code deploy without leaving a client-side realtime dependency behind.
 */
export function useCombatHP(characterId: string | undefined): CombatHP | null {
  const [combatHP, setCombatHP] = useState<CombatHP | null>(null);

  useEffect(() => {
    if (!characterId) {
      setCombatHP(null);
      return;
    }

    let cancelled = false;
    // #2133: one end of turn sends several events, so several reads can be open at once. A read
    // that started before the newest HP on screen is old news, however late it lands.
    let started = 0;
    let shown = 0;

    const fetchCombatStatus = async (): Promise<void> => {
      const read = ++started;
      try {
        const status = await userDataApi.getCharacterCombatStatus(characterId);
        if (cancelled || read < shown) return;
        shown = read;
        setCombatHP(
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
        if (cancelled) return;
        if (error instanceof SessionExpiredError) {
          // The session ended: stop polling instead of sending 401s
          // until unmount. Other failures keep retrying on the interval.
          clearInterval(interval);
          setCombatHP(null);
          return;
        }
        if (read >= shown) {
          shown = read;
          setCombatHP(null);
        }
        logger.error('[useCombatHP] Failed to fetch combat status:', error);
      }
    };

    void fetchCombatStatus();
    const interval = setInterval(() => void fetchCombatStatus(), COMBAT_STATUS_POLL_MS);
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
      setCombatHP(eventHP);
    };
    window.addEventListener('combat-state-updated', onCombatState);

    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener('combat-state-updated', onCombatState);
    };
  }, [characterId]);

  return combatHP;
}
