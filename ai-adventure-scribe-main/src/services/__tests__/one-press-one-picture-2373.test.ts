/**
 * #2373: what one press costs, for each way that the page asks for a picture. Only `fetch` is a
 * stand-in, so the calls that are counted here are the calls that the server gets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/auth/TokenService', async (importOriginal) =>
  (await import('@/test/token-service-mock')).createTokenServiceMock(importOriginal, {
    getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer jwt' })),
    loadCachedSession: vi.fn(() => null),
    persistSession: vi.fn(),
    refreshAccessTokenOnce: vi.fn(),
  }),
);
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: async (path: string) => ({ data: { path }, error: null }),
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `https://cdn.example.com/${path}` },
        }),
      }),
    },
  },
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn() }));

import { campaignImageGenerator } from '@/services/campaign-image-generator';
import { characterBackgroundGenerator } from '@/services/character-background-generator';
import { characterImageGenerator } from '@/services/character-image-generator';
import { canRetryAfter, pictureTrouble } from '@/services/picture-request';
import { generateSceneImage } from '@/services/scene-image-generator';

const HERO = { name: 'Ilse', race: 'Elf', class: 'Wizard', description: 'A quiet elf' };
const WAYS: Array<[string, () => Promise<unknown>]> = [
  ['the avatar', () => characterImageGenerator.generateAvatarImage(HERO)],
  [
    'the design sheet',
    () => characterImageGenerator.generateCharacterImage(HERO, { style: 'character-sheet' }),
  ],
  [
    'the card background',
    () =>
      characterBackgroundGenerator.generateCharacterBackground(
        { name: 'Ilse', race: { name: 'Elf' }, class: { name: 'Wizard' } } as never,
        { fallbackToDefault: false },
      ),
  ],
  [
    'the campaign picture',
    () =>
      campaignImageGenerator.generateCampaignImage({ name: 'Bells' }, { fallbackToDefault: false }),
  ],
  ['the scene', () => generateSceneImage({ sceneText: 'A clock stops.' })],
];

const answer = (status: number, body: unknown) => () =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
const NO_PICTURE = answer(502, { error: 'No image data in provider response', counted: false });
const PICTURE = answer(200, { image: 'AAAA' });
const DAY_OVER = answer(402, { error: 'AI quota exceeded', remaining: 0, counted: false });
const TOO_MANY_FAILED = answer(429, { error: 'Too many pictures failed today', counted: false });

const server = vi.fn();

/** Runs one press to its end, without the wait before the second call. */
const press = async (ask: () => Promise<unknown>): Promise<unknown> => {
  const outcome = ask().then(
    () => 'picture',
    (error: unknown) => error,
  );
  await vi.runAllTimersAsync();
  return outcome;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  server.mockReset();
  vi.stubGlobal('fetch', server);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(WAYS)('one press for %s', (_, ask) => {
  it('asks two times at most, and says that nothing was counted', async () => {
    server.mockImplementation(NO_PICTURE);
    const trouble = pictureTrouble(await press(ask));
    expect(server).toHaveBeenCalledTimes(2);
    expect(trouble).toEqual({
      text: 'No picture this time. Nothing was counted.',
      canRetry: true,
    });
  });

  it('takes the picture of the second call', async () => {
    server.mockImplementationOnce(NO_PICTURE).mockImplementationOnce(PICTURE);
    expect(await press(ask)).toBe('picture');
    expect(server).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['free', 'today. You get new ones at TIME. Legend has 2 a day.'],
    ['pro', 'today. You get new ones at TIME.'],
    [undefined, 'today. You get new ones at TIME.'],
  ])('names the number of Legend to a Free player only: %s (#2393)', async (plan, words) => {
    server.mockImplementation(answer(402, { error: 'AI quota exceeded', plan, counted: false }));
    const { text, canRetry } = pictureTrouble(await press(ask));
    expect(text.replace(/at \d+:\d+.[AP]M/, 'at TIME')).toBe(
      `You have used all your pictures for ${words}`,
    );
    expect(canRetry).toBe(false);
    expect(canRetryAfter(text)).toBe(false);
  });

  it.each([
    ['the pictures of the day are used', DAY_OVER, /^You have used all your pictures for today/],
    [
      'too many calls failed today',
      TOO_MANY_FAILED,
      /Nothing was counted. You can try again after/,
    ],
  ])('asks once when %s, and offers no retry', async (_why, reply, words) => {
    server.mockImplementation(reply);
    const trouble = pictureTrouble(await press(ask));
    expect(server).toHaveBeenCalledTimes(1);
    expect(trouble.canRetry).toBe(false);
    expect(canRetryAfter(trouble.text)).toBe(false);
    expect(trouble.text).toMatch(words);
    expect(trouble.text).not.toMatch(/API|402|429|quota/i);
  });

  it.each([
    ['a lost connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a gateway that gave up', answer(504, '<html>')],
  ])('asks once after %s: the picture can still come and count', async (_why, reply) => {
    server.mockImplementation(reply);
    const trouble = pictureTrouble(await press(ask));
    expect(server).toHaveBeenCalledTimes(1);
    expect(trouble.text).not.toMatch(/Nothing was counted/);
  });
});

it('a refusal at the door is not counted: too many requests in a minute', async () => {
  server.mockImplementation(answer(429, { error: 'Too many requests' }));
  const trouble = pictureTrouble(await press(WAYS[0][1]));
  expect(server).toHaveBeenCalledTimes(1);
  expect(trouble).toEqual({
    text: 'That was too fast. Nothing was counted. Wait a minute, then try again.',
    canRetry: true,
  });
});
