import { render, screen } from '@testing-library/react';
import React, { createRef, type JSX } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatMessage } from '@/types/game';

import { MessageListContainer } from '@/features/game-session/components/chat/message-list/MessageListContainer';
import {
  campaignIdFromGamePath,
  getVoiceCastNpcs,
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

const transcript = (): JSX.Element => {
  const scrollRef = createRef<HTMLDivElement>();
  return (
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
    </div>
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
    rememberVoiceCast('campaign-1', [{ character: 'Mara', npc_id: 'npc-1', voice_id: 'fena' }]);

    render(transcript());

    expect(screen.getByRole('region', { name: 'Cast' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Mara voice' })).toBeInTheDocument();
  });

  it('shows campaign A, then nothing on B until B is cast', () => {
    window.history.pushState({}, '', '/game/campaign-a');
    rememberVoiceCast('campaign-a', [{ character: 'Mara', npc_id: 'npc-1', voice_id: 'fena' }]);
    const view = render(transcript());

    expect(screen.getByRole('region', { name: 'Mara voice' })).toBeInTheDocument();

    window.history.pushState({}, '', '/game/campaign-b');
    view.rerender(transcript());

    expect(getVoiceCastNpcs('campaign-a')).toEqual([
      { npcId: 'npc-1', name: 'Mara', voiceId: 'fena' },
    ]);
    expect(screen.queryByRole('region', { name: 'Cast' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Mara voice' })).not.toBeInTheDocument();

    rememberVoiceCast('campaign-b', [{ character: 'Owen', npc_id: 'npc-2', voice_id: 'oxley' }]);
    view.rerender(transcript());

    expect(screen.getByRole('region', { name: 'Owen voice' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Mara voice' })).not.toBeInTheDocument();
  });

  it('clears the cast when the list unmounts', () => {
    window.history.pushState({}, '', '/game/campaign-a');
    rememberVoiceCast('campaign-a', [{ character: 'Mara', npc_id: 'npc-1', voice_id: 'fena' }]);
    const view = render(transcript());

    view.unmount();

    expect(getVoiceCastNpcs('campaign-a')).toEqual([]);
  });

  it('does not mount the card off the game route', () => {
    rememberVoiceCast('campaign-1', [{ character: 'Mara', npc_id: 'npc-1', voice_id: 'fena' }]);

    render(transcript());

    expect(screen.queryByRole('region', { name: 'Cast' })).not.toBeInTheDocument();
  });
});
