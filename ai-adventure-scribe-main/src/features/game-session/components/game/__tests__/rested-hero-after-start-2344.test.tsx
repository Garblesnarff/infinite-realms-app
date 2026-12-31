/**
 * #2344: the start of a session rests a hero who joins a new adventure, on the server. The page reads
 * the hero beside the start, so it kept 9 of 36 until a reload. The real page, session hooks, hero
 * loader and opening; only the network and the model are replaced.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import React, { StrictMode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import GameContent from '../GameContent';

import { CampaignProvider } from '@/contexts/CampaignContext';
import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { AIService } from '@/services/ai-service';
import { getCharacterSheetHitPoints } from '@/utils/character/character-sheet-hit-points';

type Row = Record<string, unknown>;

/** `GET /v1/characters/:id`, as far as the sheet shows what a rest changes. */
const heroRow = (hitPoints: number, slots: number, usedDice: number, gold: number) => ({
  stats: { max_hit_points: 36, current_hit_points: hitPoints },
  spell_slots: { 1: { max: 4, current: slots } },
  hit_dice: [{ id: 'd', class_name: 'Cleric', die_type: 'd8', total_dice: 4, used_dice: usedDice }],
  gold_pieces: gold,
});
const TIRED = heroRow(9, 0, 3, 12);
const RESTED = heroRow(36, 4, 1, 15);

const net = vi.hoisted(() => ({
  sessions: [] as Array<Record<string, unknown>>,
  rested: false,
  starts: 0,
  /** One entry for each read of the hero by the page's loader, in the order of the requests. */
  heroReads: [] as Array<{ hitPoints: unknown; answer: () => void; refuse: () => void }>,
  holdHero: false,
  answerStart: null as null | (() => void),
  holdStart: false,
}));

vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<object>()),
  fetchWithAuth: async (path: string, init: { method?: string; body?: string } = {}) => {
    const url = path.split('?')[0];
    const json = (body: unknown, status = 200): Response =>
      new Response(JSON.stringify(body), { status });
    const context = (id: string): Row => ({
      ...net.sessions.find((row) => row.id === id),
      character: { id: 'hero', name: 'Ilse', character_stats: [{ vital_state: 'standing' }] },
      campaign: { id: 'camp', name: 'The Mill Road' },
    });

    if (url === '/v1/sessions' && init.method === 'POST') {
      net.starts += 1;
      if (net.holdStart) await new Promise<void>((resolve) => (net.answerStart = resolve));
      // The real server rests the hero before it answers, at the first session of the pair
      // (SessionService.createSession). Here each start does, so that each way in is seen.
      net.rested = true;
      const row = { id: `new-${net.starts}`, status: 'active', ...JSON.parse(init.body ?? '{}') };
      net.sessions.unshift(row);
      return json(row, 201);
    }
    if (url === '/v1/sessions') return json(net.sessions);
    if (url === '/v1/sessions/resumable') return json([]);
    if (url.endsWith('/messages')) return json({ messages: [], total: 0, hasMore: false });
    if (url.endsWith('/context')) return json(context(url.split('/')[3]));
    if (url.startsWith('/v1/sessions/')) return json(context(url.split('/')[3]));
    if (url === '/v1/campaigns/camp') return json({ id: 'camp', name: 'The Mill Road' });
    if (url === '/v1/characters/hero') {
      const hero = { id: 'hero', name: 'Ilse', class: 'Cleric', level: 4 };
      const row = { ...hero, ...(net.rested ? RESTED : TIRED) };
      const status = await new Promise<number>((resolve) => {
        net.heroReads.push({
          hitPoints: row.stats.current_hit_points,
          answer: () => resolve(200),
          refuse: () => resolve(503),
        });
        if (!net.holdHero) resolve(200);
      });
      return status === 200 ? json(row) : json({ error: 'Unavailable' }, status);
    }
    return json(url.endsWith('/equipment') ? [] : { error: 'Not found' }, 200);
  },
}));
vi.mock('@/lib/auth-gate', async (original) => ({
  ...(await original<object>()),
  waitForAuth: async () => undefined,
}));
const auth = vi.hoisted(() => ({ user: { id: 'user-1' } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));
vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaigns: () => ({ campaigns: [], isLoading: false }),
}));
vi.mock('@/lib/logger', () => {
  const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { default: logger, logger };
});
vi.mock('@/utils/error-handler', () => ({ handleAsyncError: vi.fn() }));
vi.mock('../GameProviders', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({ state: { isInCombat: false, activeEncounter: null } }),
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ createMemory: vi.fn() }),
}));
const messages = vi.hoisted(() => ({ isLoading: false, messages: [], sendMessage: vi.fn() }));
vi.mock('@/contexts/MessageContext', () => ({ useMessageContext: () => messages }));
vi.mock('@/features/game-session/hooks/use-deferred-combat-summary', () => ({
  useDeferredCombatSummary: vi.fn(),
}));
vi.mock('@/hooks/use-combat-ai-integration', () => ({
  useCombatAIIntegration: () => ({ isInCombat: false }),
}));
vi.mock('@/hooks/use-stale-client-check', () => ({ useStaleClientCheck: vi.fn() }));

/** Every hero that the open game showed, so that a flash of the old one is seen too. */
const shown: string[] = [];
const Sheet = (): React.ReactElement => {
  const { character } = useCharacter().state;
  const { current, maximum } = character
    ? getCharacterSheetHitPoints(character)
    : { current: null, maximum: null };
  const line = [
    `${current}/${maximum}`,
    `slots ${character?.spellSlots?.[1]?.current}`,
    `dice ${(character?.hitDice as Row | undefined)?.remaining}`,
    `gold ${character?.currency?.gp}`,
  ].join(', ');
  shown.push(line);
  return <output data-testid="sheet">{line}</output>;
};
vi.mock('../game-content', () => ({
  GameLoadingOverlay: () => <div>Loading</div>,
  GameLayout: () => <Sheet />,
}));

const FULL = '36/36, slots 4, dice 3, gold 15';
const OLD = '9/36, slots 0, dice 1, gold 12';
const endedSession = {
  id: 'old',
  campaign_id: 'camp',
  character_id: 'hero',
  session_number: 1,
  status: 'completed',
};

const open = (query: string): void => {
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[`/app/game/camp?character=hero${query}`]}>
        <CampaignProvider>
          <CharacterProvider>
            <Routes>
              <Route path="/app/game/:id" element={<GameContent />} />
            </Routes>
          </CharacterProvider>
        </CampaignProvider>
      </MemoryRouter>
    </StrictMode>,
  );
};
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
const answer = async (reads: typeof net.heroReads): Promise<void> => {
  reads.forEach((read) => read.answer());
  await settle();
};

describe('the hero of a session that this page started (#2344)', () => {
  const opening = vi.spyOn(AIService, 'generateOpeningMessage');

  beforeEach(() => {
    Object.assign(net, { rested: false, starts: 0, holdHero: false, holdStart: false });
    net.sessions = [];
    net.heroReads = [];
    net.answerStart = null;
    shown.length = 0;
    opening.mockReset();
    opening.mockResolvedValue({
      text: 'The mill wheel turns, and the miller looks up as you come in. '.repeat(2),
    });
  });

  it.each([
    ['first session', '', []],
    ['new session, start over, own hero', '&new=true', []],
    ['next session', '&continue=1', [endedSession]],
  ])('is shown as the start left him: %s', async (_name, query, sessions) => {
    net.sessions = [...sessions];
    open(query);
    await waitFor(() => expect(screen.getByTestId('sheet')).toHaveTextContent(FULL));
    await settle();
    expect(new Set(shown)).toEqual(new Set([FULL]));

    // The first request to the DM carries the same hero.
    await waitFor(() => expect(opening).toHaveBeenCalled());
    const sent = opening.mock.calls[0][0].context.characterDetails as typeof RESTED;
    expect(sent.stats.current_hit_points).toBe(36);
  });

  it.each(['start first', 'old hero last', 'old hero between'])(
    'is right in every order of the answers: %s',
    async (order) => {
      net.holdHero = true;
      net.holdStart = true;
      open('&new=true');
      await waitFor(() => expect(net.answerStart).not.toBeNull());
      const old = [...net.heroReads];
      expect(old.map((read) => read.hitPoints)).toContain(9);

      if (order === 'old hero between') await answer(old);
      net.answerStart?.();
      await waitFor(() => expect(net.heroReads.length).toBeGreaterThan(old.length));
      expect(screen.queryByTestId('sheet')).toBeNull();
      if (order === 'start first') await answer(old);
      expect(screen.queryByTestId('sheet')).toBeNull();
      await answer(net.heroReads.slice(old.length));
      if (order === 'old hero last') await answer(old);

      net.holdHero = false;
      await answer(net.heroReads);
      expect(screen.getByTestId('sheet')).toHaveTextContent(FULL);
      expect(new Set(shown)).toEqual(new Set([FULL]));
    },
  );

  it('does not open the game with the old hero when the second read fails', async () => {
    net.holdHero = true;
    open('&new=true');
    await waitFor(() => expect(net.heroReads.some((read) => read.hitPoints === 36)).toBe(true));
    net.heroReads.forEach((read) => (read.hitPoints === 36 ? read.refuse() : read.answer()));
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(shown).toEqual([]);
  });

  it('reads the hero no more than before when a running session is opened', async () => {
    net.sessions = [{ ...endedSession, status: 'active', turn_count: 3 }];
    open('');
    await waitFor(() => expect(screen.getByTestId('sheet')).toHaveTextContent(OLD));
    await settle();
    expect(net.starts).toBe(0);
    // StrictMode runs the effect of the first mount twice.
    expect(net.heroReads).toHaveLength(2);
  });
});
