import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MessageList } from '../MessageList';

import {
  requestCombatEntryConfirmation,
  settlePendingCombatEntryConfirmation,
} from '@/services/combat/combat-entry-confirmation-bridge';

vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({
    messages: [],
    sendMessage: vi.fn().mockResolvedValue(undefined),
    hasMore: false,
    loadMore: vi.fn(),
    isFetchingMore: false,
  }),
}));

vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null } }),
  useOptionalCharacter: () => undefined,
}));

vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
  useOptionalCampaign: () => undefined,
}));

vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAssetImageUrl: vi.fn().mockReturnValue(null) }),
}));

vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({
    state: { activeEncounter: null },
    refreshCombatState: vi.fn(),
  }),
}));

vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    state: { diceRollQueue: { pendingRolls: [] } },
    processAiResponse: vi.fn(),
  }),
}));

vi.mock('react-router-dom', () => ({ useParams: () => ({ id: 'campaign-1' }) }));

vi.mock('../message-list/useImageGeneration', () => ({
  useImageGeneration: () => ({
    generatingFor: new Set(),
    imageByMessage: {},
    genErrorByMessage: {},
    handleGenerateScene: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../message-list/useScrollBehavior', () => ({ useScrollBehavior: vi.fn() }));

vi.mock('../message-list/use-message-dice-rolls', () => ({
  useMessageDiceRolls: () => ({
    currentRoll: null,
    batchProgress: null,
    rollRequest: null,
    handleManualResult: vi.fn(),
    handleCancelRoll: vi.fn(),
    lastRollRef: { current: null },
  }),
}));

vi.mock('@/hooks/combat/use-player-roll-host', () => ({ usePlayerRollHost: vi.fn() }));
vi.mock('../message-list/MessageRenderer', () => ({ MessageRenderer: () => null }));

const SPEC = {
  actorLabel: 'The Storyteller',
  combatantLabels: ['Vance'],
  initiativeRoll: null,
  initiativeModifier: 2,
};

describe('MessageList combat-entry reservation', () => {
  afterEach(() => {
    settlePendingCombatEntryConfirmation(false);
    vi.restoreAllMocks();
  });

  it('docks the confirmation in normal flow without reserving overlay padding', async () => {
    render(<MessageList sessionId="session-1" suppressEmptyState />);
    const messageList = screen.getByRole('log');

    await act(async () => {
      void requestCombatEntryConfirmation(SPEC);
    });

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Fight Vance?' })).toBeInTheDocument();
      expect(messageList.style.paddingBottom).toBe('');
    });

    act(() => {
      settlePendingCombatEntryConfirmation(false);
    });

    await waitFor(() => expect(messageList.style.paddingBottom).toBe(''));
  });
});
