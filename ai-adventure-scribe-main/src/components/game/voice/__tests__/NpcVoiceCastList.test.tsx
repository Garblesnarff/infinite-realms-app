import { render, screen } from '@testing-library/react';
import React, { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatMessage } from '@/types/game';

import { MessageListContainer } from '@/features/game-session/components/chat/message-list/MessageListContainer';
import {
  campaignIdFromGamePath,
  rememberVoiceCast,
  resetVoiceCastForTests,
  voiceCastNpcsFromSegments,
} from '@/services/voice/npc-voice-cast-list';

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

vi.mock('@/features/game-session/components/chat/message-list/use-message-dice-rolls', () => ({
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
vi.mock('@/features/game-session/components/chat/message-list/MessageRenderer', () => ({
  MessageRenderer: ({ message }: { message: ChatMessage }) => <div>{message.text}</div>,
}));

const renderTranscript = (): void => {
  const scrollRef = createRef<HTMLDivElement>();
  render(
    <div ref={scrollRef}>
      <MessageListContainer
        messages={[]}
        messagesRef={scrollRef}
        expandedMessages={new Set()}
        setExpandedMessages={vi.fn()}
        imageByMessage={{}}
        generatingFor={new Set()}
        genErrorByMessage={{}}
        onGenerateScene={vi.fn().mockResolvedValue(undefined)}
        onOptionSelect={vi.fn().mockResolvedValue(undefined)}
        onSendMessage={vi.fn().mockResolvedValue(undefined)}
        sessionId="session-1"
      />
    </div>,
  );
};

describe('NPC voice cast list (#729)', () => {
  const path = window.location.pathname;

  afterEach(() => {
    window.history.pushState({}, '', path);
    resetVoiceCastForTests();
  });

  it('keeps one row per NPC the cast returned and drops the muted player', () => {
    expect(campaignIdFromGamePath('/game/campaign-1')).toBe('campaign-1');
    expect(campaignIdFromGamePath('/campaigns/campaign-1')).toBeNull();
    expect(
      voiceCastNpcsFromSegments([
        { character: 'Mara', npc_id: 'npc-1', voice_id: 'fena' },
        { character: 'Mara', npc_id: 'npc-1', voice_id: 'serena' },
        { character: 'You', npc_id: 'hero', voice_id: 'thomas', voice_muted: true },
        { character: 'Narrator', voice_id: 'narrator' },
      ]),
    ).toEqual([{ npcId: 'npc-1', name: 'Mara', voiceId: 'serena' }]);
  });

  it('mounts a voice card on the transcript for each cast NPC', () => {
    window.history.pushState({}, '', '/game/campaign-1');
    rememberVoiceCast([{ character: 'Mara', npc_id: 'npc-1', voice_id: 'fena' }]);

    renderTranscript();

    expect(screen.getByRole('region', { name: 'Cast' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Mara voice' })).toBeInTheDocument();
  });

  it('does not mount the card off the game route', () => {
    rememberVoiceCast([{ character: 'Mara', npc_id: 'npc-1', voice_id: 'fena' }]);

    renderTranscript();

    expect(screen.queryByRole('region', { name: 'Cast' })).not.toBeInTheDocument();
  });
});
