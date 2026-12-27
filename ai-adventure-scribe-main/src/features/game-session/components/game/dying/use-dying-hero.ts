import { lastDeathSaveWords } from './death-save-words';

import type { CombatEncounter, CombatParticipant } from '@/types/combat';

import { useOptionalCombat } from '@/contexts/CombatContext';
import { lastDeathSaveOutcome } from '@/services/combat/death-save-turn';

export interface DyingHero {
  encounter: CombatEncounter | null;
  player: CombatParticipant | undefined;
  successes: number;
  failures: number;
  /** "Last roll: 7. Failed. 2 of 3.", or null before the first save. */
  lastSave: string | null;
}

/** The player's hero in the running fight, and the death saves so far. */
export function useDyingHero(): DyingHero {
  const combat = useOptionalCombat();
  const encounter =
    combat?.state.isInCombat && combat.state.activeEncounter?.phase === 'active'
      ? combat.state.activeEncounter
      : null;
  const player = encounter?.participants.find(
    (participant) => participant.participantType === 'player',
  );
  // #906: the tally the engine printed on this player's last death-save card. The snapshot
  // catches up on the next refresh; until then the pips agree with the card on screen.
  const printedTally = player ? combat?.state.deathSaveTallies?.[player.id] : undefined;
  const successes = printedTally?.successes ?? player?.deathSaves.successes ?? 0;
  const failures = printedTally?.failures ?? player?.deathSaves.failures ?? 0;
  const lastSave = encounter
    ? lastDeathSaveWords(lastDeathSaveOutcome(encounter.id), { successes, failures })
    : null;
  return { encounter, player, successes, failures, lastSave };
}
