/**
 * #2257: the campaign owner is every player in a solo campaign, so the sheet must not turn the
 * owner flag into game-master controls outside dev builds, and it feeds the log from the chat.
 */
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GameCombatSheet } from '../game-content/GameCombatSheet';

import type { ChatMessage } from '@/types/game';

import { TooltipProvider } from '@/components/ui/tooltip';
import { useCombatActions } from '@/hooks/use-combat-actions';

vi.mock('@/hooks/use-combat-actions', () => ({ useCombatActions: vi.fn() }));

const mocks = vi.hoisted(() => ({ encounter: null as unknown, messages: [] as unknown[] }));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({ state: { activeEncounter: mocks.encounter, isInCombat: true } }),
  // #1095: the sheet branches on the optional combat context.
  useOptionalCombat: () => ({ state: { activeEncounter: mocks.encounter, isInCombat: true } }),
}));
vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAssetImageUrl: () => null }),
}));
vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({ messages: mocks.messages }),
}));

const base = {
  conditions: [],
  deathSaves: { successes: 0, failures: 0, isStable: false },
  temporaryHitPoints: 0,
  armorClass: 12,
};
const pc = {
  ...base,
  id: 'pc',
  name: 'The Apprentice',
  participantType: 'player',
  characterId: 'c1',
  initiative: 6,
  currentHitPoints: 7,
  maxHitPoints: 7,
};
const gob = {
  ...base,
  id: 'gob',
  name: 'Goblin Boss',
  participantType: 'monster',
  initiative: 15,
  currentHitPoints: 12,
  maxHitPoints: 12,
};

const GM_CONTROLS = /End current combat|Next Turn|Apply damage|Apply healing|Grapple|Cast Spell/i;

function renderSheet(showTracker = true): void {
  const encounter = {
    id: 'e',
    currentRound: 2,
    currentTurnParticipantId: 'gob',
    actions: [],
    participants: [gob, pc],
  };
  mocks.encounter = encounter;
  vi.mocked(useCombatActions).mockReturnValue({
    state: { showCombatLog: false },
    activeEncounter: encounter,
    isInCombat: true,
    playerParticipants: [pc],
    enemyParticipants: [gob],
    isPlayersTurn: false,
    selectedEnemy: null,
    setSelectedEnemy: vi.fn(),
    showCombatMode: true,
    actionValidation: null,
    reactionOpportunities: [],
    setReactionOpportunities: vi.fn(),
    localShowInitiativeTracker: true,
    setLocalShowInitiativeTracker: vi.fn(),
  } as never);
  render(
    <TooltipProvider>
      <GameCombatSheet
        showTracker={showTracker}
        setShowTracker={vi.fn()}
        sessionId="session-2257"
      />
    </TooltipProvider>,
  );
}

const controls = (): string[] =>
  screen
    .queryAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.textContent ?? '')
    .filter((name) => GM_CONTROLS.test(name));

describe('GameCombatSheet (#2257)', () => {
  beforeEach(() => {
    mocks.messages = [];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([true, false])('keeps the tracker read-only in either build (DEV=%s)', (dev) => {
    vi.stubEnv('DEV', dev);
    renderSheet();
    expect(controls()).toEqual([]);
    expect(screen.queryAllByLabelText(/Apply damage|Apply healing/i)).toHaveLength(0);
  });

  it('is full width below sm so it is not cut off at 390 px', () => {
    vi.stubEnv('DEV', false);
    renderSheet();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('w-full');
    expect(dialog.className).toContain('sm:w-[420px]');
    expect(dialog.className).toContain('sm:max-w-[480px]');
  });

  it('fills the log from the engine lines in the chat', () => {
    vi.stubEnv('DEV', false);
    mocks.messages = [
      { sender: 'dm', text: '⚙️ Engine: Goblin Boss attacks: HIT for 3.\nYou stagger.' },
      { sender: 'player', text: 'I swing back' },
      { sender: 'dm', text: '⚙️ Engine: The Apprentice attacks: MISS.\nThe blade whistles by.' },
    ] satisfies ChatMessage[];
    renderSheet();
    const entries = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(entries).toEqual(['The Apprentice attacks: MISS.', 'Goblin Boss attacks: HIT for 3.']);
    expect(screen.queryByText('Nothing has happened yet.')).toBeNull();
  });

  it('shows the lines of this fight only (#143)', () => {
    vi.stubEnv('DEV', false);
    mocks.messages = [
      { sender: 'system', text: '⚙️ Engine: Initiative — You: 9 + 0 = 9. Swarm: 4 + 0 = 4.' },
      { sender: 'dm', text: '⚙️ Engine: Swarm is defeated.\nSilence.' },
      {
        sender: 'system',
        text: '⚙️ Engine: Initiative — Goblin Boss: 15 + 0 = 15. You: 6 + 0 = 6.',
      },
      { sender: 'dm', text: '⚙️ Engine: Goblin Boss attacks: HIT for 3.\nYou stagger.' },
    ] satisfies ChatMessage[];
    renderSheet();
    expect(screen.getByText('Goblin Boss attacks: HIT for 3.')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText(/Swarm/)).toBeNull();
  });

  it('says nothing has happened when the chat has no engine lines', () => {
    vi.stubEnv('DEV', false);
    mocks.messages = [{ sender: 'dm', text: 'Roll for initiative.' }] satisfies ChatMessage[];
    renderSheet();
    expect(screen.getByText('Nothing has happened yet.')).toBeInTheDocument();
  });
});
