/**
 * #2313: another person signs in, in another tab, while the wizard is open, and the player stays on
 * the page. The real wizard, the real token check and the real save; the network is replaced.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import type { Character } from '@/types/character';

import { wizardSteps } from '@/components/character-creation/wizard/constants';
import { getWizardDraftKey } from '@/components/character-creation/wizard/wizard-draft';
import WizardContent from '@/components/character-creation/wizard/WizardContent';
import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { backgrounds } from '@/data/backgroundOptions';
import { classes } from '@/data/classes';
import { races } from '@/data/raceOptions';

const net = vi.hoisted(() => ({
  sent: [] as string[],
  auth: { user: { id: 'user-1', email: 'first@example.test' } },
  toast: { toast: () => undefined },
  scroll: { scrollToTop: () => {}, scrollToNavigation: () => {} },
  campaign: { state: { campaign: null } },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => net.auth }));
vi.mock('@/contexts/CampaignContext', () => ({ useCampaign: () => net.campaign }));
vi.mock('@/hooks/use-auto-scroll', () => ({ useAutoScroll: () => net.scroll }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => net.toast }));
vi.mock('@/lib/auth-gate', async (original) => ({
  ...(await original<object>()),
  waitForAuth: async () => undefined,
}));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<object>()),
  fetchWithAuth: async (path: string, options: { method?: string } = {}) => {
    if (options.method === 'POST') net.sent.push(path);
    throw new TypeError('Failed to fetch');
  },
}));

const EXPIRES = Date.now() / 1000 + 300;
const tokenOf = (sub: string): string => `h.${btoa(JSON.stringify({ sub, exp: EXPIRES }))}.s`;
const signIn = (token: string | null): void => {
  if (token) localStorage.setItem('workos_access_token', token);
  else localStorage.removeItem('workos_access_token');
};

let update: (payload: Partial<Character>) => void;
const Spy = (): null => {
  const { dispatch } = useCharacter();
  update = (payload) => dispatch({ type: 'UPDATE_CHARACTER', payload });
  return null;
};
const score = { score: 10, modifier: 0, savingThrow: false };
const race = races.find((entry) => entry.id === 'human');

const wizardAtTheEnd = async (): Promise<void> => {
  const picks: Partial<Character> = {
    name: 'Mira',
    gender: 'female',
    race,
    subrace: race?.subraces?.find((entry) => entry.id === 'standard-human') ?? null,
    class: classes.find((entry) => entry.id === 'fighter'),
    background: backgrounds.find((entry) => entry.id === 'acolyte'),
    abilityScores: {
      strength: score,
      dexterity: score,
      constitution: score,
      intelligence: score,
      wisdom: score,
      charisma: score,
    },
    skillProficiencies: ['Insight', 'Religion', 'Athletics', 'Survival'],
    languages: ['Common', 'Orc', 'Giant', 'Elvish'],
    equipment: ['Longsword'],
    classFeatures: { 'fighting-style': { choice: 'Defense: x' }, 'second-wind': {} },
  };
  const step = wizardSteps
    .filter((entry) => !entry.skipCondition?.(picks as Character))
    .findIndex((entry) => entry.label === 'Finalization');
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[`/app/characters/new?step=${step}`]}>
        <CharacterProvider>
          <Spy />
          <WizardContent />
        </CharacterProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  act(() => update(picks));
  await screen.findByText('Finalize Your Character');
};
const create = (): Promise<void> =>
  act(async () => void fireEvent.click(screen.getByRole('button', { name: /Complete Character/ })));

beforeEach(() => {
  net.sent.length = 0;
  localStorage.clear();
  sessionStorage.clear();
});

it('the hero is not saved to the other account, and the page says whose he is', async () => {
  signIn(tokenOf('user-1'));
  await wizardAtTheEnd();
  signIn(tokenOf('user-2'));
  await create();

  expect(screen.getByRole('alertdialog')).toHaveTextContent('Another account is signed in now');
  expect(screen.getByRole('alertdialog')).toHaveTextContent('made with first@example.test');
  expect(net.sent).toEqual([]);
  // The draft waits for the first account.
  await waitFor(
    () => expect(localStorage.getItem(getWizardDraftKey('user-1'))).toContain('"Mira"'),
    { timeout: 3000 },
  );
  expect(localStorage.getItem(getWizardDraftKey('user-2'))).toBeNull();

  // The first account signs in again: Create works.
  fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  signIn(tokenOf('user-1'));
  await create();
  await waitFor(() => expect(net.sent).toContain('/v1/characters'));
});

it.each([
  ['Sign in again', '/v1/auth/login?returnTo=', null],
  ['Go on with the other account', '/app', tokenOf('user-2')],
])('%s leaves the page without a second question', async (name, url, tokenLeft) => {
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign });
  try {
    signIn(tokenOf('user-1'));
    await wizardAtTheEnd();
    signIn(tokenOf('user-2'));
    await create();
    fireEvent.click(screen.getByRole('button', { name }));
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign.mock.calls[0][0]).toContain(url);
    // "Sign in again" must not start with the other account still in the browser.
    expect(localStorage.getItem('workos_access_token')).toBe(tokenLeft);
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each<[string, string | null]>([
  ['the same account', tokenOf('user-1')],
  ['a token that does not say who', 'opaque-token'],
  ['no token', null],
])('%s: Create goes on as before', async (_name, token) => {
  signIn(token);
  await wizardAtTheEnd();
  await create();
  await waitFor(() => expect(net.sent).toContain('/v1/characters'));
  expect(screen.queryByText('Another account is signed in now')).toBeNull();
});
