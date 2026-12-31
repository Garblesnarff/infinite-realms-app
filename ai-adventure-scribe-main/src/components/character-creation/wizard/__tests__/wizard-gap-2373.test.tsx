/**
 * #2373: Continue without a subrace said so at the bottom of the page, two screens below the
 * subraces. Each step now says it at the choice and brings it into view. The real wizard and its
 * real steps; only the sign-in, the toasts and the network are replaced.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Character } from '@/types/character';
import type { NavigateFunction } from 'react-router-dom';

import { wizardSteps } from '@/components/character-creation/wizard/constants';
import WizardContent from '@/components/character-creation/wizard/WizardContent';
import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { backgrounds } from '@/data/backgroundOptions';
import { classes } from '@/data/classes';
import { races } from '@/data/raceOptions';

const net = vi.hoisted(() => ({
  toastApi: { toast: (): void => undefined },
  scroll: { scrollToTop: () => {}, scrollToNavigation: () => {} },
  auth: { user: { id: 'user-1' } },
  campaign: { state: { campaign: null } },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => net.auth }));
vi.mock('@/contexts/CampaignContext', () => ({ useCampaign: () => net.campaign }));
vi.mock('@/hooks/use-auto-scroll', () => ({ useAutoScroll: () => net.scroll }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => net.toastApi }));
vi.mock('@/lib/auth-gate', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  waitForAuth: async () => undefined,
}));
vi.mock('@/services/auth/TokenService', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getAccessToken: () => 'token',
}));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchWithAuth: async () => {
    throw new TypeError('offline');
  },
}));

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

let hero: Character;
let update: (payload: Partial<Character>) => void;
let go: NavigateFunction;
const Spy = (): null => {
  const { state, dispatch } = useCharacter();
  hero = state.character as Character;
  update = (payload) => dispatch({ type: 'UPDATE_CHARACTER', payload });
  go = useNavigate();
  return null;
};
const race = (id: string) => races.find((entry) => entry.id === id);
const heroClass = (id: string) => classes.find((entry) => entry.id === id);

/** The wizard on this step, with only these picks. */
const at = async (label: string, picks: Record<string, unknown>): Promise<void> => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/app/characters/new?step=0']}>
        <CharacterProvider>
          <Spy />
          <WizardContent />
        </CharacterProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  act(() => update({ name: 'Mira', ...picks } as Partial<Character>));
  const step = wizardSteps
    .filter((entry) => !entry.skipCondition?.(hero))
    .findIndex((entry) => entry.label === label);
  await act(async () => go(`/app/characters/new?step=${step}`));
  await waitFor(() => expect(screen.queryByText('Loading Spells...')).not.toBeInTheDocument());
};
const pressContinue = async (): Promise<void> => {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Continue' })));
};
const acolyte = backgrounds.find((entry) => entry.id === 'acolyte');

describe('Continue on a step with a gap (#2373)', { timeout: 15_000 }, () => {
  const into = vi.fn<(element: Element) => void>();
  const before = Element.prototype.scrollIntoView;
  beforeEach(() => {
    localStorage.clear();
    into.mockReset();
    Element.prototype.scrollIntoView = function scroll(this: Element) {
      into(this);
    };
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = before;
  });

  /** Step, what is missing, its words, the first thing to press, and the picks that are there. */
  const GAPS: [string, string, string, string, Record<string, unknown>][] = [
    ['Race', 'race', 'Please select a race', '[aria-label="Select Elf race"]', {}],
    ['Race', 'subrace', 'a subrace', '[aria-label="Select Elf race"]', { race: race('elf') }],
    ['Subrace', 'subrace', 'a subrace', '[role=button]', { race: race('elf') }],
    ['Physical', 'gender', 'Please select a gender', '#male', {}],
    ['Physical', 'age', 'Please enter an age', '[type=number]', { gender: 'female' }],
    ['Class', 'class', 'Please select a class', '[role=button]', {}],
    [
      'Class Features',
      'fighting style',
      'your class feature selections',
      '[role=radio]',
      { class: heroClass('fighter') },
    ],
    ['Background', 'background', 'a background', '[aria-label="Select Acolyte background"]', {}],
    [
      'Proficiencies & Languages',
      'skills',
      'skill proficiency',
      '[role=checkbox]',
      { class: heroClass('cleric'), background: acolyte },
    ],
    ['Spells', 'cantrips', '3 more cantrips', '[role=tablist]', { class: heroClass('cleric') }],
    [
      'Equipment',
      'gear',
      'choose your starting equipment',
      '[role=button]',
      { class: heroClass('cleric') },
    ],
  ];
  it.each(GAPS)(
    '%s without %s: says "%s" above the choice',
    async (label, _gap, words, choice, picks) => {
      await at(label, picks);
      expect(screen.queryByText(new RegExp(words))).not.toBeInTheDocument();
      await pressContinue();

      const line = screen.getAllByRole('alert').find((entry) => entry.textContent?.includes(words));
      expect(into).toHaveBeenCalledWith(line);
      const below = [...document.querySelectorAll(choice)].filter(
        (entry) => line!.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(below.length).toBeGreaterThan(0);
    },
  );

  it('without a name: says it at the name', async () => {
    await at('Basic Info', { name: '' });
    await pressContinue();
    expect(into).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').closest('div')).toContainElement(
      screen.getByLabelText(/Name/),
    );
  });

  it('a second press brings it back into view; the choice takes the line away', async () => {
    await at('Physical', {});
    await pressContinue();
    await pressContinue();
    expect(into).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('radio', { name: 'Male' }));
    // The next gap is named, and the page does not jump: nobody pressed Continue.
    expect(screen.getByRole('alert')).toHaveTextContent('Please enter an age');
    expect(into).toHaveBeenCalledTimes(2);
    act(() => update({ age: 30 }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('sent back from the last step: the page goes to the gap, not to the top', async () => {
    const top = vi.spyOn(net.scroll, 'scrollToTop');
    await at('Finalization', { class: heroClass('cleric') });
    top.mockClear();
    await act(
      async () => void fireEvent.click(screen.getByRole('button', { name: 'Complete Character' })),
    );
    const line = await screen.findByText(/3 more cantrips/);
    expect(into).toHaveBeenCalledWith(line.closest('[role=alert]'));
    expect(top).not.toHaveBeenCalled();
    top.mockRestore();
  });

  it('a race with subraces that was left open says which card to press', async () => {
    await at('Race', { race: race('elf') });
    await pressContinue();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Please select a subrace for your character. Press Elf to see the subraces.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Select Elf race' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Please select a subrace');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Press Elf');
  });
});
