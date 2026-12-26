/**
 * #1811: a hero at 0 hit points outside a fight is dying, and the page knows it.
 * Real: the character loader, its API client, the refresh hook, the character reducer, the message
 * handler with its send queue, and the message box. The server answers at `fetchWithAuth`.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchWithAuth, getAIResponse, sendMessage } = vi.hoisted(() => ({
  fetchWithAuth: vi.fn(),
  getAIResponse: vi.fn(),
  sendMessage: vi.fn(),
}));

vi.mock('@/infrastructure/api/rest-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RestClient>()),
  fetchWithAuth,
}));
vi.mock('@/services/auth/TokenService', async (importOriginal) =>
  (await import('@/test/token-service-mock')).createTokenServiceMock(importOriginal, {
    loadPendingInput: () => '',
    clearPendingInput: () => {},
    savePendingInput: () => {},
    getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    getAccessToken: () => 'test',
  }),
);
vi.mock('@/lib/auth-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  waitForAuth: async () => {},
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('@/hooks/use-ai-response', () => ({ useAIResponse: () => ({ getAIResponse }) }));
vi.mock('@/contexts/MessageContext', () => {
  const value = { messages: [], messagesReady: true, sendMessage, updateMessage: vi.fn() };
  return { useMessageContext: () => value };
});
vi.mock('@/contexts/GameContext', () => {
  const value = { processAiResponse: vi.fn(), state: { isInCombat: false } };
  return { useGame: () => value };
});
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../use-held-entry-recovery', async (importOriginal) => ({
  ...(await importOriginal<typeof HeldEntryRecovery>()),
  useHeldEntryRecovery: () => {},
}));
vi.mock('@/features/game-session/components/game/session/SessionValidator', () => ({
  useSessionValidator: () => async () => true,
}));
vi.mock('@/hooks/ai/combat-entry-hold', () => ({
  checkDeclaredAttack: async () => null,
  recentNarrationFrom: () => undefined,
}));

import { useCharacterRefreshOnCombatUpdate } from '../../use-character-refresh';
import { MessageHandler } from '../MessageHandler';

import type * as HeldEntryRecovery from '../use-held-entry-recovery';
import type * as RestClient from '@/infrastructure/api/rest-client';

import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { ChatInput } from '@/features/game-session/components/chat/ChatInput';

const HERO = '4b6ec35d-45eb-427b-b8db-7299a6dd4d77';

/** What the server holds. The routes below read and write it. */
let hero: { current_hit_points: number; vital_state: string };
let nextSave: { roll: number; vitalState: string; currentHitPoints: number; line: string };

const answer = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

const saves = (): number =>
  fetchWithAuth.mock.calls.filter(([url]) => String(url).endsWith('/death-save')).length;

function Page(): React.ReactElement {
  const { state, dispatch } = useCharacter();
  useCharacterRefreshOnCombatUpdate(HERO, 'user-1', dispatch);
  const stats = state.character?.character_stats;
  return (
    <>
      <output>{Array.isArray(stats) ? '' : (stats?.vital_state ?? 'not loaded')}</output>
      <MessageHandler
        sessionId="session-1"
        campaignId={null}
        characterId={HERO}
        turnCount={1}
        updateGameSessionState={async () => {}}
      >
        {({ handleSendMessage }) => (
          <ChatInput onSendMessage={handleSendMessage} isDisabled={false} />
        )}
      </MessageHandler>
    </>
  );
}

/** The session socket says that the story changed the hero. */
const heroChanged = async (now: string): Promise<void> => {
  act(() => void window.dispatchEvent(new CustomEvent('character-state-updated')));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(now));
};
const say = (words: string): Promise<void> =>
  userEvent.type(screen.getByRole('textbox'), `${words}{Enter}`);

describe('a hero dying outside a fight, through the real loader (#1811)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hero = { current_hit_points: 28, vital_state: 'standing' };
    nextSave = { roll: 12, vitalState: 'dying', currentHitPoints: 0, line: 'Success (1/3)' };
    sendMessage.mockResolvedValue(undefined);
    getAIResponse.mockResolvedValue({ text: 'The DM answers.' });
    fetchWithAuth.mockImplementation(async (url: string) => {
      if (url.endsWith('/death-save')) {
        if (hero.vital_state !== 'dying') {
          return answer({ error: 'Not dying', inCombat: false, vitalState: hero.vital_state }, 409);
        }
        hero = {
          current_hit_points: nextSave.currentHitPoints,
          vital_state: nextSave.vitalState,
        };
        return answer({
          ...nextSave,
          terminal: false,
          engineLines: [nextSave.line],
          engineCards: [],
        });
      }
      if (url.includes(`/v1/characters/${HERO}`) && !url.replace(/.*\/characters\/[^/]+/, '')) {
        return answer({
          id: HERO,
          name: 'The Veteran',
          class: 'Fighter',
          level: 3,
          stats: { strength: 16, max_hit_points: 28, armor_class: 18, speed: 30, ...hero },
        });
      }
      return answer([]);
    });
  });

  const open = async (): Promise<void> => {
    render(
      <CharacterProvider>
        <Page />
      </CharacterProvider>,
    );
    await heroChanged(hero.vital_state);
  };

  it('takes the first message after the fall as a death save, not as a DM turn', async () => {
    await open();
    hero = { current_hit_points: 0, vital_state: 'dying' };
    await heroChanged('dying');

    await say('I crawl to the door');
    await waitFor(() => expect(saves()).toBe(1));
    expect(getAIResponse).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Success (1/3)' }));
  });

  it.each([
    ['a natural 20 wakes him', { roll: 20, vitalState: 'standing', currentHitPoints: 1 }],
    [
      'the third success makes him stable',
      { roll: 14, vitalState: 'stabilized', currentHitPoints: 0 },
    ],
  ])('%s: the next message goes to the DM, and no more saves are rolled', async (_name, save) => {
    hero = { current_hit_points: 0, vital_state: 'dying' };
    await open();
    nextSave = { ...nextSave, ...save };
    await say('I hold on');
    await waitFor(() => expect(saves()).toBe(1));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(save.vitalState));

    await say('I look around');
    await waitFor(() => expect(getAIResponse).toHaveBeenCalledTimes(1));
    expect(saves()).toBe(1);
  });

  it('a healed hero talks to the DM again', async () => {
    hero = { current_hit_points: 0, vital_state: 'dying' };
    await open();
    hero = { current_hit_points: 7, vital_state: 'standing' };
    await heroChanged('standing');
    await say('I stand up');
    await waitFor(() => expect(getAIResponse).toHaveBeenCalledTimes(1));
    expect(saves()).toBe(0);
  });
});
