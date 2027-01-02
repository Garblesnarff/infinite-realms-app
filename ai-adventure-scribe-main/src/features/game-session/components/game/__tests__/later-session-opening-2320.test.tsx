/**
 * #2320: the opening of a later session is written, but its save fails. The game screen, the opening
 * hook, the history and the save queue are real; the server is a list of rows that keeps one
 * recap and one opening for each session, and counts a turn for each DM call.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import GameContent from '../GameContent';

import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { useOpeningFailure } from '@/hooks/opening-failure';

type Row = Record<string, unknown> & {
  id: string;
  message: string;
  context: Record<string, unknown>;
};
const server = vi.hoisted(() => ({
  rows: [] as Row[],
  /** Fails a save that holds the opening scene. */
  saveError: null as (() => Error) | null,
  written: 0,
  memories: [] as string[],
  sessionNumber: 2,
}));

const RECAP =
  'Previously, on your adventure in The Gilded Lantern, Mira found the map under the mill.';
const scene = (n: number): string =>
  `Scene ${n}: rain runs down the shutters of the Gilded Lantern as Mira wakes in the loft.`;

vi.mock('@/contexts/AuthContext', () => {
  const auth = { user: { id: 'user-1' } };
  return { useAuth: () => auth };
});
vi.mock('@/contexts/CampaignContext', () => {
  const campaign = { state: { campaign: { id: 'camp-1', name: 'Lantern' } }, dispatch: vi.fn() };
  return { useCampaign: () => campaign, useOptionalCampaign: () => campaign };
});
vi.mock('@/contexts/CharacterContext', () => {
  const hero = {
    state: { character: { id: 'hero-1', name: 'Mira', level: 2 } },
    dispatch: vi.fn(),
  };
  return { useCharacter: () => hero, useOptionalCharacter: () => hero };
});
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({ state: { isInCombat: false, activeEncounter: null } }),
}));
vi.mock('@/contexts/MemoryContext', () => {
  const memory = {
    createMemory: async ({ content }: { content: string }) => void server.memories.push(content),
  };
  return { useMemoryContext: () => memory };
});
vi.mock('@/services/character-loader', () => ({
  characterLoaderService: { loadCharacterWithSpells: async () => ({ id: 'hero-1', name: 'Mira' }) },
}));
vi.mock('@/services/ai-service', () => ({
  AIService: {
    generateOpeningMessage: async () => {
      server.written += 1;
      return { text: scene(server.written), options: [] };
    },
  },
}));
vi.mock('@/services/session-trackers', () => ({ fetchSessionTrackers: async () => [] }));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<object>()),
  fetchWithAuth: async () =>
    new Response(JSON.stringify({ result: { data: { previouslyOn: RECAP } } })),
}));
vi.mock('@/services/user-data-api', () => ({
  isTerminalDefeatError: () => false,
  userDataApi: {
    getCampaign: async () => ({ id: 'camp-1', name: 'Lantern', user_id: 'user-1' }),
    getCharacter: async () => ({ id: 'hero-1', name: 'Mira', level: 2 }),
    getSession: async () => ({ id: 'session-2', status: 'active' }),
    getStoryBefore: async () => ({ scene: null, recap: RECAP, lines: [] }),
    listSessions: async () => [],
    listMemories: async () => [],
    fetchSessionFallenState: async () => null,
    fetchSessionCompletionState: async () => null,
    reportClientFailure: vi.fn(),
    listSessionMessages: async () => ({ messages: [...server.rows], total: server.rows.length }),
    saveSessionMessages: async (_id: string, body: Row | Row[]) => {
      const rows = Array.isArray(body) ? body : [body];
      if (server.saveError && rows.some((row) => row.context.initial_greeting)) {
        throw server.saveError();
      }
      for (const row of rows) {
        const mark = ['initial_greeting', 'previously_on'].find((key) => row.context[key]);
        if (mark && server.rows.some((stored) => stored.context[mark])) continue;
        server.rows.push({ ...row, sequence_number: server.rows.length + 1 });
      }
      return { messages: rows };
    },
  },
}));
vi.mock('@/hooks/use-game-session', () => ({
  useGameSession: () => ({
    sessionId: 'session-2',
    // The server counts each stored row as a turn.
    sessionData: {
      id: 'session-2',
      campaign_id: 'camp-1',
      character_id: 'hero-1',
      session_number: server.sessionNumber,
      turn_count: loadedTurnCount,
    },
    sessionState: 'active',
    startedSessionId: null,
    updateGameSessionState: vi.fn(),
  }),
}));
let loadedTurnCount = 0;
vi.mock('@/hooks/use-session-story-socket', () => ({ useSessionStorySocket: () => () => {} }));
vi.mock('@/webmcp/use-companion-scene', () => ({ useCompanionScene: () => ({ data: null }) }));
vi.mock('@/hooks/use-stale-client-check', () => ({ useStaleClientCheck: vi.fn() }));
vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaigns: () => ({ campaigns: [], isLoading: false }),
}));
vi.mock('@/hooks/use-combat-ai-integration', () => ({
  useCombatAIIntegration: () => ({ isInCombat: false }),
}));
vi.mock('@/features/game-session/hooks/use-deferred-combat-summary', () => ({
  useDeferredCombatSummary: vi.fn(),
}));
vi.mock('@/features/game-session/hooks/use-publish-show-target-numbers', () => ({
  usePublishShowTargetNumbers: vi.fn(),
}));
vi.mock('../game-content/use-session-rest-gate', () => ({
  useSessionRestGate: () => ({ showPrompt: false }),
}));
vi.mock('../game-content/use-game-rails', () => ({ useGameRails: () => ({}) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

/** The start screen as `GameMainContent` draws it: the reason and "Try again" over the story. */
function Screen({
  isGeneratingGreeting,
  onRetryGreeting,
}: {
  isGeneratingGreeting: boolean;
  onRetryGreeting: () => void;
}): React.ReactElement {
  const reason = useOpeningFailure();
  const { messages } = useMessageContext();
  return (
    <div>
      <ul>
        {messages.map((message) => (
          <li key={message.id}>{message.text}</li>
        ))}
      </ul>
      {isGeneratingGreeting && <p data-testid="start-screen">{reason ?? 'starting'}</p>}
      {isGeneratingGreeting && reason && <button onClick={onRetryGreeting}>Try again</button>}
    </div>
  );
}
vi.mock('../game-content', () => ({
  GameLoadingOverlay: () => null,
  GameLayout: (props: Parameters<typeof Screen>[0]) => <Screen {...props} />,
}));
vi.mock('../GameProviders', () => ({
  default: ({ sessionId, children }: { sessionId: string; children: React.ReactNode }) => (
    <MessageProvider sessionId={sessionId}>{children}</MessageProvider>
  ),
}));

function openGame(): ReturnType<typeof render> {
  loadedTurnCount = server.rows.length;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/game/camp-1?character=hero-1']}>
        <Routes>
          <Route path="/game/:id" element={<GameContent />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const story = (): Array<string | null> =>
  screen.queryAllByRole('listitem').map((row) => row.textContent);
const stored = (): string[] => server.rows.map((row) => row.message);
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

const noConnection = (): Error => new TypeError('Failed to fetch');

beforeEach(() => {
  server.rows = [];
  server.saveError = null;
  server.written = 0;
  server.memories = [];
  server.sessionNumber = 2;
  window.sessionStorage.clear();
});
afterEach(() => vi.clearAllMocks());

test('the save fails: the player reads why, and Try again saves the scene that was written', async () => {
  server.saveError = noConnection;
  openGame();
  await waitFor(() =>
    expect(screen.getByTestId('start-screen')).toHaveTextContent('The connection was lost.'),
  );
  // The recap alone would look like a session that has started.
  expect(stored()).toEqual([]);

  server.saveError = null;
  const button = screen.getByRole('button', { name: 'Try again' });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(story()).toEqual([RECAP, scene(1)]));
  await waitFor(() => expect(screen.queryByTestId('start-screen')).toBeNull());
  await settle();
  expect(stored()).toEqual([RECAP, scene(1)]);
  expect(server.written).toBe(1);
  expect(server.memories.filter((memory) => memory.startsWith('Opening Scene:'))).toHaveLength(1);
});

test.each([2, 1])(
  'session %i: a reload after the failed save shows the same scene, and no turn is paid again',
  async (sessionNumber) => {
    server.sessionNumber = sessionNumber;
    server.saveError = noConnection;
    const first = openGame();
    await screen.findByRole('button', { name: 'Try again' });
    first.unmount();

    // Still no connection: the page says so and keeps the scene.
    const second = openGame();
    await screen.findByRole('button', { name: 'Try again' });
    second.unmount();

    server.saveError = null;
    openGame();
    const whole = sessionNumber === 1 ? [scene(1)] : [RECAP, scene(1)];
    await waitFor(() => expect(story()).toEqual(whole));
    await waitFor(() => expect(screen.queryByTestId('start-screen')).toBeNull());
    await settle();
    expect(stored()).toEqual(whole);
    expect(server.written).toBe(1);
    expect(server.memories.filter((memory) => memory.startsWith('Opening Scene:'))).toHaveLength(1);
    expect(window.sessionStorage).toHaveLength(0);
  },
);

test('another tab saved its opening first: that one is kept, and Try again adds nothing', async () => {
  server.saveError = noConnection;
  openGame();
  await screen.findByRole('button', { name: 'Try again' });
  server.rows = [
    { id: 'a', message: RECAP, speaker_type: 'dm', context: { previously_on: true } },
    { id: 'b', message: 'The other tab.', speaker_type: 'dm', context: { initial_greeting: true } },
  ];
  server.saveError = null;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(story()).toEqual([RECAP, 'The other tab.']));
  await settle();
  expect(stored()).toEqual([RECAP, 'The other tab.']);
  expect(server.written).toBe(1);
});

test('a server that is away for a moment does not trouble the player', async () => {
  let failures = 2;
  server.saveError = () => {
    failures -= 1;
    if (failures === 0) server.saveError = null;
    return Object.assign(new Error('Internal Server Error (500)'), { status: 500 });
  };
  openGame();
  await waitFor(() => expect(story()).toEqual([RECAP, scene(1)]), { timeout: 6000 });
  expect(screen.queryByRole('button')).toBeNull();
  expect(server.written).toBe(1);
}, 10_000);
