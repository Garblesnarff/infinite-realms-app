/**
 * #2336: what the DM is asked for the opening of a session. Real: the greeting hook, the AI service,
 * the prompt builders and the API client. Only the sign-in and the network are replaced.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LAST_SCENE,
  RECAP,
  STORY_BEFORE_NO_RECAP,
  STORY_BEFORE_WITH_RECAP,
} from '../../../../shared/test-fixtures/next-session-2336';

import { useInitialGreeting } from '@/hooks/use-initial-greeting';

const net = vi.hoisted(() => ({
  prompts: [] as string[],
  asked: [] as string[],
  /** The answer of `story-before`; 'old server' does not know the route. */
  before: null as unknown,
}));

vi.mock('@/lib/auth-gate', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  waitForAuth: async () => undefined,
}));
vi.mock('@/services/auth/TokenService', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getAccessToken: () => 'token',
}));

const HERO = { id: 'hero-1', name: 'Mara', race: 'Human', class: 'Fighter', level: 1 };
const CAMPAIGN = {
  id: 'campaign-1',
  name: 'The Mill Road',
  description: 'A captain hides a debt.',
};

const answer = (url: string, init?: RequestInit): unknown => {
  if (url.includes('/v1/llm/generate')) {
    net.prompts.push(JSON.parse(String(init?.body)).prompt as string);
    return { text: JSON.stringify({ text: 'The rain has not stopped. '.repeat(20), options: [] }) };
  }
  if (url.includes('/story-before')) {
    net.asked.push(url);
    return { story: net.before };
  }
  if (url.includes('/messages')) return { messages: [], total: 0 };
  if (url.endsWith('/loadout')) return { weapons: [], armor: [], armorClass: 11 };
  if (url.includes('equipment')) return [];
  if (url.includes('/v1/characters/')) return HERO;
  if (url.includes('/v1/campaigns/')) return CAMPAIGN;
  if (url.includes('/v1/memories')) return [];
  if (url.includes('/scene-state')) return { scene_state: null };
  return {};
};

// The AI service answers a second request for the same session within 2 seconds from the first one.
let sessions = 0;
/** The opening request of a session. */
const openingOf = async (session: Record<string, unknown>): Promise<string> => {
  const sessionId = `session-${(sessions += 1)}`;
  renderHook(() =>
    useInitialGreeting({
      sessionId,
      sessionData: { turn_count: 0, starter_campaign_id: null, ...session },
      characterId: HERO.id,
      campaignId: CAMPAIGN.id,
      messages: [],
      onGreetingGenerated: async () => undefined,
    }),
  );
  await waitFor(() => expect(net.prompts).toHaveLength(1), { timeout: 5000 });
  return net.prompts[0];
};

beforeEach(() => {
  net.prompts.length = 0;
  net.asked.length = 0;
  net.before = null;
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url instanceof Request ? url.url : url);
    const lost = path.includes('/story-before') && net.before === 'old server';
    return new Response(JSON.stringify(answer(path, init)), { status: lost ? 404 : 200 });
  });
});

const SAME_WAY = /the same campaign must open the same way/;
const FIRST_REQUEST = resolve(
  __dirname,
  '../../../../shared/test-fixtures/first-session-opening-request.txt',
);

describe('#2336 the opening request', () => {
  it('a first session: the request is the one of before #2336, byte for byte', async () => {
    const prompt = await openingOf({ session_number: 1 });
    // The file is the request that the code of b0dc4e91e made in this same test.
    expect(prompt).toBe(readFileSync(FIRST_REQUEST, 'utf8'));
    expect(net.asked).toEqual([]);
  });

  const linesIn = (prompt: string): string | undefined =>
    /<last_lines_of_the_last_session>\n([^]*?)\n<\/last_lines/.exec(prompt)?.[1];
  /** What a later session has in place of the campaign's own opening. */
  const expectNextSession = (prompt: string): void => {
    expect(prompt).not.toMatch(SAME_WAY);
    expect(prompt).not.toContain('CAMPAIGN OPENING - FIRST MESSAGE');
    expect(prompt).not.toContain('established first location');
    expect(prompt).not.toContain('Begin the adventure.');
    expect(prompt).toContain('<title>NEXT SESSION - THE STORY GOES ON</title>');
    expect(prompt).toContain('do not go back to its first location');
    expect(prompt).toMatch(
      /No roll and no result of a roll in this first page, unless\nthe last lines wait/,
    );
    expect(prompt).toContain('Continue the adventure from the end of the last session.');
  };

  it('the next session without a recap: the last scene and the last 12 lines', async () => {
    net.before = STORY_BEFORE_NO_RECAP;
    const prompt = await openingOf({ session_number: 2 });
    expect(net.asked).toEqual([
      expect.stringContaining(`/v1/sessions/session-${sessions}/story-before`),
    ]);
    expectNextSession(prompt);
    expect(prompt).toContain(`<last_scene>\n${LAST_SCENE}\n</last_scene>`);
    const lines = linesIn(prompt);
    expect(lines?.split('\n\n')).toEqual(
      STORY_BEFORE_NO_RECAP.lines.map(
        ({ speaker, text }) => `${speaker === 'player' ? 'Player' : 'DM'}: ${text}`,
      ),
    );
    expect(prompt).not.toContain('<previous_session_recap>');
    // Everything else is the request of a first session.
    const rest = (text: string): string[] => text.split('\n').filter((line) => line.trim());
    const before = new Set(rest(readFileSync(FIRST_REQUEST, 'utf8')));
    const added = rest(prompt).filter((line) => !before.has(line)).length;
    expect(added).toBeLessThan(40);
  });

  it('the next session with a recap: the recap, the last scene, then the last 6 lines', async () => {
    net.before = STORY_BEFORE_WITH_RECAP;
    const prompt = await openingOf({ session_number: 2 });
    expectNextSession(prompt);
    expect(prompt).toContain(`<previous_session_recap>\n${RECAP}`);
    expect(prompt).toContain(LAST_SCENE);
    expect(prompt.indexOf('</last_lines_of')).toBeGreaterThan(prompt.indexOf(RECAP));
    const lines = linesIn(prompt)?.split('\n\n');
    expect(lines).toHaveLength(6);
    expect(lines?.at(-1)).toBe(`DM: ${STORY_BEFORE_WITH_RECAP.lines.at(-1)?.text}`);
    expect(prompt).toContain('they win over any recap and over the scene text.');
  });

  it.each([
    [null, 12, 8_100],
    [RECAP, 6, 4_100],
  ])(
    'long lines are cut (recap: %s): the newest stay, with their end',
    async (recap, count, most) => {
      const long = (n: number): string => `start-${n} ${'x'.repeat(6_000)} end-${n}`;
      net.before = {
        scene: LAST_SCENE,
        recap,
        lines: Array.from({ length: count }, (_, n) => ({ speaker: 'dm', text: long(n) })),
      };
      const prompt = await openingOf({ session_number: 2 });
      const lines = linesIn(prompt);
      expect(lines?.length).toBeLessThan(most);
      expect(lines).toContain(`end-${count - 1}`);
      expect(lines).not.toContain(`start-${count - 1}`);
      expect(lines).not.toContain('end-0');
    },
  );

  it('a later number that the server calls a start from the beginning opens the campaign', async () => {
    const prompt = await openingOf({ session_number: 2 });
    expect(prompt).toBe(readFileSync(FIRST_REQUEST, 'utf8'));
  });

  it('a server from before this route, during a deploy: the opening still goes on, from the scene of the session', async () => {
    net.before = 'old server';
    const prompt = await openingOf({ session_number: 2, current_scene_description: LAST_SCENE });
    expectNextSession(prompt);
    expect(prompt).toContain(LAST_SCENE);
  });
});
