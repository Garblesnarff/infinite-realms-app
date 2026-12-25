import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CombatActionBarLive } from '../CombatActionBar';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { askPlayerForAttackDie } from '@/services/combat/player-attack-roll';

const pcWire = {
  position: { x: 1, y: 1, sceneId: 'scene-1' },
  id: 'pc-1',
  characterId: 'char-pc-1',
  name: 'Veteran',
  participantType: 'player',
  initiative: 15,
  initiativeModifier: 0,
  turnOrder: 0,
  isActive: true,
  armorClass: 15,
  maxHp: 20,
  speed: 30,
  actionUsed: false,
  bonusActionUsed: false,
  reactionUsed: false,
  status: {
    currentHp: 20,
    maxHp: 20,
    tempHp: 0,
    isConscious: true,
    deathSavesSuccesses: 0,
    deathSavesFailures: 0,
  },
  vitalState: 'standing',
  conditions: [],
  monsterAttack: null,
};

const slug = (
  id: string,
  name: string,
  hp: number,
  maxHp: number,
  turnOrder: number,
): Record<string, unknown> => ({
  position: { x: 2, y: 2, sceneId: 'scene-1' },
  id,
  characterId: null,
  name,
  participantType: 'monster',
  initiative: 10,
  initiativeModifier: 0,
  turnOrder,
  isActive: true,
  armorClass: 12,
  maxHp,
  speed: 30,
  actionUsed: false,
  bonusActionUsed: false,
  reactionUsed: false,
  status: {
    currentHp: hp,
    maxHp,
    tempHp: 0,
    isConscious: true,
    deathSavesSuccesses: 0,
    deathSavesFailures: 0,
  },
  vitalState: 'standing',
  conditions: [],
  monsterAttack: null,
});

const buildEncounter = (actionUsed = false): ReturnType<typeof mapAuthoritativeCombat> =>
  mapAuthoritativeCombat({
    encounter: {
      id: 'enc-1',
      sessionId: 'sess-1',
      status: 'active',
      currentRound: 1,
      currentTurnOrder: 0,
      startedAt: '2026-10-05T23:43:11.584Z',
    },
    participants: [
      { ...pcWire, actionUsed },
      slug('slug-1', 'Slug-Thing 1', 3, 9, 1),
      slug('slug-2', 'Slug-Thing 2', 9, 9, 2),
      slug('slug-3', 'Slug-Thing 3', 9, 9, 3),
    ],
  } as never);

// Producer: server-bun/src/services/combat/combat-intent-service.ts getLegalCombatActions -> buildCombatWeaponOptions in server-bun/src/services/combat/combat-weapon-options.ts
// (getLegalCombatActions also always emits Dash/Dodge/Disengage; weaponId is the equipment row id there).
const legalPayload = {
  encounterId: 'enc-1',
  version: 1,
  actorId: 'pc-1',
  actions: [
    {
      type: 'attack',
      label: 'Attack with Crossbow, light',
      weaponId: 'crossbow-light',
      targetIds: ['slug-1', 'slug-2', 'slug-3'],
    },
    {
      type: 'attack',
      label: 'Attack with Longsword',
      weaponId: 'longsword',
      targetIds: ['slug-1', 'slug-2', 'slug-3'],
    },
    { type: 'dash', label: 'Dash' },
    { type: 'dodge', label: 'Dodge' },
    { type: 'disengage', label: 'Disengage' },
    { type: 'end_turn', label: 'End turn' },
  ],
};

let currentLegalPayload = legalPayload;

const combatHolder = vi.hoisted(() => ({
  current: undefined as
    | {
        state: { isInCombat: boolean; activeEncounter: ReturnType<typeof buildEncounter> | null };
        refreshCombatState: () => void;
      }
    | undefined,
}));
const pack = vi.hoisted(() => ({
  inventory: [] as Array<{ id: string; name: string }>,
  cantrips: [] as Array<Record<string, unknown>>,
  known: [] as Array<Record<string, unknown>>,
  spellcasting: null as Record<string, unknown> | null,
  attacks: [] as Array<{ id: string; name: string; bonus: string; damage: string }>,
}));
const CROSSBOW = { id: 'crossbow-light', name: 'Crossbow, light', bonus: '+4', damage: '1d8' };
const LONGSWORD = { id: 'longsword', name: 'Longsword', bonus: '+5', damage: '1d8+3' };

vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => combatHolder.current,
  useOptionalCombat: () => combatHolder.current,
}));
vi.mock('../overhaul/useOverhaulViewModel', () => ({
  useOverhaulViewModel: () => ({
    character: {
      spells: { cantrips: pack.cantrips, known: pack.known, prepared: [] },
      spellcasting: pack.spellcasting,
      inventory: pack.inventory,
      attacks: pack.attacks,
    },
  }),
}));
const mapHolder = vi.hoisted(() => ({
  map: null as null | { entities: unknown[]; width: number; height: number; cells: unknown[] },
}));
vi.mock('../../tactical/TacticalMapProvider', () => ({
  useTacticalMapContext: () => mapHolder.map && { map: mapHolder.map },
}));
vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({})),
  isSessionEnded: vi.fn(() => false),
  loadCachedSession: vi.fn(() => null),
  markSessionEnded: vi.fn(),
  persistSession: vi.fn(),
  refreshAccessTokenOnce: vi.fn(),
  SESSION_ENDED_MESSAGE: 'Your sign-in expired — sign in again; your game is saved',
  TokenRefreshTransportError: class TokenRefreshTransportError extends Error {},
}));
vi.mock('@/services/combat/player-attack-roll', () => ({ askPlayerForAttackDie: vi.fn() }));

// Real combat-action-executor intentionally NOT mocked: it builds the posted request.

const recorded: Array<{ url: string; method: string; body: unknown }> = [];

const defaultProps = {
  turnInFlight: false,
  onSendMessage: vi.fn().mockResolvedValue(undefined),
  onSendText: vi.fn().mockResolvedValue(undefined),
  onMove: vi.fn().mockResolvedValue(undefined),
};

beforeEach(() => {
  mapHolder.map = null;
  recorded.length = 0;
  currentLegalPayload = legalPayload;
  combatHolder.current = undefined;
  pack.inventory = [];
  pack.cantrips = [];
  pack.known = [];
  pack.spellcasting = null;
  pack.attacks = [CROSSBOW, LONGSWORD];
  vi.clearAllMocks();
  vi.mocked(askPlayerForAttackDie).mockResolvedValue({
    d20: 14,
    d20Rolls: [14, 14],
    autoRolled: false,
    movementOnly: false,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input);
      const method = (init?.method ?? 'GET').toUpperCase();
      let body: unknown = null;
      if (init?.body && typeof init.body === 'string') {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = init.body;
        }
      }
      recorded.push({ url, method, body });
      if (url.includes('/legal-actions'))
        return { ok: true, status: 200, json: async () => currentLegalPayload } as Response;
      if (url.includes('/tactical-map'))
        return {
          ok: true,
          status: 200,
          json: async () => ({ entities: [{ id: 'pc-1', movementRemaining: 5 }] }),
        } as Response;
      return { ok: true, status: 200, json: async () => ({ result: {} }) } as Response;
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** #153: the Move hint shows the distance to the nearest foe, through the real live bar and hook. */
const moveHint = (): string => screen.getByRole('button', { name: /^Move/ }).textContent ?? '';
const tacticalMap = (foes: Array<{ id: string; x: number; y: number }>) => ({
  id: 'map-1',
  width: 20,
  height: 20,
  cells: [],
  entities: [
    {
      id: 'pc-1',
      type: 'pc',
      name: 'Veteran',
      x: 1,
      y: 1,
      size: 'medium',
      speedFeet: 30,
      movementRemaining: 30,
    },
    ...foes.map((foe) => ({
      ...foe,
      type: 'monster',
      name: `Foe ${foe.id}`,
      size: 'medium',
      speedFeet: 30,
      movementRemaining: 30,
    })),
  ],
});

describe('Move hint shows the nearest foe (#153)', () => {
  it('shows the distance to the nearest foe in feet, not the movement budget', async () => {
    combatHolder.current = {
      state: { isInCombat: true, activeEncounter: buildEncounter() },
      refreshCombatState: vi.fn(),
    };
    // Hero at (1,1). Nearest foe at (4,3): Chebyshev 3 squares = 15 ft.
    mapHolder.map = tacticalMap([
      { id: 'slug-1', x: 4, y: 3 },
      { id: 'slug-2', x: 9, y: 9 },
    ]);
    render(<CombatActionBarLive {...defaultProps} />);
    await waitFor(() => expect(moveHint()).toContain('15 ft to Slug-Thing 1'));
    expect(moveHint()).not.toContain('30 ft');
  });

  it('shows no distance when no foe is on the map', async () => {
    combatHolder.current = {
      state: { isInCombat: true, activeEncounter: buildEncounter() },
      refreshCombatState: vi.fn(),
    };
    mapHolder.map = tacticalMap([]);
    render(<CombatActionBarLive {...defaultProps} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /^Move/ })).toBeInTheDocument());
    expect(moveHint()).not.toMatch(/ft/);
  });
});

/**
 * #2133: a disabled Attack says why. The engine leaves an attack that cannot be made out of the
 * list and gives no reason, so the bar reads it from the combat state and the board.
 */
describe('A disabled Attack says why (#2133)', () => {
  const withoutAttack = (...gone: string[]): typeof legalPayload => ({
    ...legalPayload,
    actions: legalPayload.actions.filter((action) => !['attack', ...gone].includes(action.type)),
  });
  const attackText = (): string =>
    screen.getByRole('button', { name: /^Attack/ }).textContent ?? '';
  const start = (actionUsed: boolean, foe: { x: number; y: number }): void => {
    combatHolder.current = {
      state: { isInCombat: true, activeEncounter: buildEncounter(actionUsed) },
      refreshCombatState: vi.fn(),
    };
    mapHolder.map = tacticalMap([{ id: 'slug-1', ...foe }]);
  };

  it('says that no foe is in reach with a melee weapon and a far foe', async () => {
    currentLegalPayload = withoutAttack();
    pack.attacks = [LONGSWORD];
    start(false, { x: 12, y: 1 });
    render(<CombatActionBarLive {...defaultProps} />);
    await waitFor(() => expect(attackText()).toBe('AttackNo foe in reach'));
    expect(screen.getByRole('button', { name: /^Attack/ })).toBeDisabled();
  });

  // The foe can be inside the range and behind a wall, so distance is not the known cause.
  it.each([
    ['a bow', [CROSSBOW]],
    ['a bow beside the sword', [LONGSWORD, CROSSBOW]],
    ['a weapon to throw', [{ ...LONGSWORD, id: 'handaxe', name: 'Handaxe' }]],
    ['a net', [{ ...LONGSWORD, id: 'net', name: 'Net' }]],
    ['a reach weapon', [{ ...LONGSWORD, id: 'glaive', name: 'Glaive' }]],
    ['an unknown weapon', [{ ...LONGSWORD, id: 'bone-rattler', name: 'Bone Rattler' }]],
    ['no weapon on the sheet', []],
    ['a full sheet list that can hide a bow', Array.from({ length: 6 }, () => LONGSWORD)],
  ])('stays general with %s and a foe 20 ft away', async (_case, attacks) => {
    currentLegalPayload = withoutAttack();
    pack.attacks = attacks;
    start(false, { x: 5, y: 1 });
    render(<CombatActionBarLive {...defaultProps} />);
    await waitFor(() => expect(attackText()).toBe('AttackNo target now'));
  });

  it('stays general with a melee weapon and a foe beside the hero', async () => {
    currentLegalPayload = withoutAttack();
    pack.attacks = [LONGSWORD];
    start(false, { x: 2, y: 1 });
    render(<CombatActionBarLive {...defaultProps} />);
    await waitFor(() => expect(attackText()).toBe('AttackNo target now'));
  });

  it('says "Action used" after a Dash, with a foe near or far', async () => {
    currentLegalPayload = withoutAttack('dash', 'dodge', 'disengage');
    start(true, { x: 2, y: 1 });
    render(<CombatActionBarLive {...defaultProps} />);
    await waitFor(() => expect(attackText()).toBe('AttackAction used'));
  });

  it('gives no reason while an attack is left, as after the first swing of Extra Attack', async () => {
    start(true, { x: 2, y: 1 });
    render(<CombatActionBarLive {...defaultProps} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /^Attack/ })).toBeEnabled());
    expect(attackText()).not.toMatch(/Action used|No foe|No target/);
  });

  it('does not say "Action used" while an attack is left and the pushed foe is far (#2236)', async () => {
    currentLegalPayload = withoutAttack('dash', 'dodge', 'disengage');
    pack.attacks = [LONGSWORD];
    start(true, { x: 12, y: 1 });
    const hero = combatHolder.current.state.activeEncounter.participants[0] as {
      attackSwingsRemaining?: number;
    };
    hero.attackSwingsRemaining = 1;
    render(<CombatActionBarLive {...defaultProps} />);
    await waitFor(() => expect(attackText()).toBe('AttackNo foe in reach'));
  });

  it('gives no reason while a turn is in flight', async () => {
    currentLegalPayload = withoutAttack();
    start(false, { x: 12, y: 1 });
    render(<CombatActionBarLive {...defaultProps} turnInFlight />);
    await waitFor(() => expect(recorded.some(({ url }) => url.includes('legal'))).toBe(true));
    await waitFor(() => expect(attackText()).toBe('Attack'));
  });
});
