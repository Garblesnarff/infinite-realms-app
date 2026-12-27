import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../shared/test-fixtures/dying-participant-wire';

import type { Page } from '@playwright/test';

/**
 * #1973: the fight Hark played at 1920x959, as the active-combat read serves it. Every
 * participant is built from the real producer's wire shape (`dying-participant-wire.ts`, held to
 * `getCombatState` by the real-database suite): the warlock at 4/10 and two enemies, all still in
 * the fight (`isActive: true`), with the warlock's turn up.
 */
export const FIGHT_SESSION = 'fight-layout-session';
export const FIGHT_HERO_ID = 'fixture-pact-bound';
export const STORY_MAP_CAMPAIGN = 'fight-layout-campaign';

const participant = (
  id: string,
  name: string,
  participantType: 'player' | 'monster',
  initiative: number,
  hp: { current: number; max: number },
  x: number,
  y: number,
) => ({
  ...DYING_SCHOLAR_PARTICIPANT,
  id,
  name,
  participantType,
  characterId: participantType === 'player' ? FIGHT_HERO_ID : null,
  initiative,
  turnOrder: participantType === 'player' ? 0 : initiative,
  isActive: true,
  maxHp: hp.max,
  position: { ...DYING_SCHOLAR_PARTICIPANT.position, x, y },
  status: {
    ...DYING_SCHOLAR_PARTICIPANT.status,
    participantId: id,
    currentHp: hp.current,
    maxHp: hp.max,
    isConscious: true,
    deathSavesFailures: 0,
  },
  vitalState: 'standing',
});

export const combat = {
  // currentTurnOrder 0 is the warlock's turn (turnOrder 0).
  encounter: { ...DYING_SCHOLAR_ENCOUNTER, sessionId: FIGHT_SESSION, currentRound: 1 },
  participants: [
    participant('hero', 'The Pact-Bound', 'player', 16, { current: 4, max: 10 }, 2, 3),
    participant('gaunt-1', 'The Gaunt Figure 1', 'monster', 12, { current: 6, max: 11 }, 8, 2),
    participant('gaunt-2', 'The Gaunt Figure 2', 'monster', 9, { current: 11, max: 11 }, 8, 5),
  ],
};

const floor = () => ({
  terrain: 'floor',
  blocksMovement: false,
  blocksSight: false,
  cover: 0,
  elevation: 0,
});
const entity = (id: string, name: string, type: 'pc' | 'monster', x: number, y: number) => ({
  id,
  name,
  x,
  y,
  size: 'medium',
  type,
  speedFeet: 30,
  movementRemaining: 30,
});
const map = {
  id: 'board',
  sessionId: FIGHT_SESSION,
  width: 12,
  height: 8,
  round: 1,
  sceneDescription: 'A basalt ledge over the chasm',
  cells: Array.from({ length: 8 }, () => Array.from({ length: 12 }, floor)),
  entities: [
    entity('hero', 'The Pact-Bound', 'pc', 2, 3),
    entity('gaunt-1', 'The Gaunt Figure 1', 'monster', 8, 2),
    entity('gaunt-2', 'The Gaunt Figure 2', 'monster', 8, 5),
  ],
};

/** #2402: the same fight with the warlock at 0 hit points on their turn, one save failed. */
const dyingCombat = {
  ...combat,
  participants: combat.participants.map((row) =>
    row.id === 'hero'
      ? {
          ...row,
          status: { ...row.status, currentHp: 0, isConscious: false, deathSavesFailures: 1 },
          vitalState: DYING_SCHOLAR_PARTICIPANT.vitalState,
        }
      : row,
  ),
};

export async function stubFight(page: Page, { dying = false } = {}): Promise<void> {
  await page.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith(`/combat/sessions/${FIGHT_SESSION}/active`))
      return json({ combat: dying ? dyingCombat : combat });
    if (path.endsWith('/tactical-map')) return json({ map });
    if (path.endsWith('/messages')) return json({ messages: [], total: 0 });
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
}
