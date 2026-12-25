/**
 * #2327: no hero leaves the wizard without his spells. The real wizard, its real steps, the real
 * character context and the real save. Only the sign-in, the toasts and the network are replaced:
 * the class lists come from the local catalog, and the save requests are recorded.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Character } from '@/types/character';
import type { NavigateFunction } from 'react-router-dom';

import { wizardSteps } from '@/components/character-creation/wizard/constants';
import WizardContent from '@/components/character-creation/wizard/WizardContent';
import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { backgrounds } from '@/data/backgroundOptions';
import { classes } from '@/data/classes';
import { races } from '@/data/raceOptions';

const net = vi.hoisted(() => ({
  toasts: [] as Array<{ title: string; description: string }>,
  sent: [] as Array<{ path: string; body: Record<string, unknown> }>,
  toastApi: { toast: (_: unknown): void => undefined },
  scroll: { scrollToTop: () => {}, scrollToNavigation: () => {} },
  auth: { user: { id: 'user-1' } },
  campaign: { state: { campaign: null } },
}));
net.toastApi.toast = (toast) => void net.toasts.push(toast as never);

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
  fetchWithAuth: async (path: string, options: { method?: string; body?: string } = {}) => {
    if (options.method !== 'POST') throw new TypeError('offline');
    net.sent.push({ path, body: JSON.parse(options.body ?? '{}') });
    return new Response(JSON.stringify({ id: 'hero-1', success: true }), { status: 201 });
  },
}));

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

const score = (value: number) => ({ score: value, modifier: 0, savingThrow: false });

/** The wizard with every other step filled in, at the step with this label. */
const wizardAt = async (
  label: string,
  {
    className,
    race = 'Human',
    subrace = 'Standard Human',
    ...picks
  }: { className: string } & {
    race?: string;
    subrace?: string;
  } & Partial<Omit<Character, 'race' | 'subrace'>>,
): Promise<void> => {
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
  const heroRace = races.find((entry) => entry.name === race);
  const heroClass = classes.find((entry) => entry.name === className);
  act(() =>
    update({
      name: 'Mira',
      race: heroRace,
      subrace: heroRace?.subraces?.find((entry) => entry.name === subrace) ?? null,
      class: heroClass,
      background: backgrounds.find((entry) => entry.id === 'acolyte'),
      abilityScores: {
        strength: score(10),
        dexterity: score(10),
        constitution: score(10),
        intelligence: score(10),
        wisdom: score(10),
        charisma: score(10),
      },
      skillProficiencies: ['Insight'],
      languages: ['Common'],
      equipment: ['Dagger'],
      ...picks,
    }),
  );
  await openStep(label);
};
const openStep = async (label: string): Promise<void> => {
  const step = wizardSteps
    .filter((entry) => !entry.skipCondition?.(hero))
    .findIndex((entry) => entry.label === label);
  await act(async () => go(`/app/characters/new?step=${step}`));
  await waitFor(() => expect(screen.queryByText('Loading Spells...')).not.toBeInTheDocument());
};
const press = async (name: string | RegExp): Promise<void> => {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name })));
};
const openTab = (name: RegExp): void => {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
};
const spellBox = (name: string): HTMLElement =>
  screen
    .getAllByRole('checkbox')
    .find((box) => box.tagName !== 'BUTTON' && within(box).queryByText(name)) as HTMLElement;
/** The box of one spell on the Advanced Spellcasting step. */
const pickBox = (name: string): HTMLElement =>
  within(screen.getByText(name).closest('.border') as HTMLElement).getByRole('checkbox');
const togglePick = async (name: string): Promise<void> => {
  await act(async () => void fireEvent.click(pickBox(name)));
};
const complaint = (): string | undefined =>
  net.toasts.filter((toast) => toast.title === 'Please Complete This Step').at(-1)?.description;

beforeEach(() => {
  net.toasts.length = 0;
  net.sent.length = 0;
  localStorage.clear();
});

describe('#2327 the spell steps of the wizard', () => {
  const CANTRIPS = 'Pick on the Cantrips tab.';
  const SPELLS = 'Pick on the 1st Level tab.';
  it.each([
    ['Barbarian', undefined],
    ['Bard', `You need 2 more cantrips. ${CANTRIPS} You need 4 more spells. ${SPELLS}`],
    ['Cleric', `You need 3 more cantrips. ${CANTRIPS}`],
    ['Druid', `You need 2 more cantrips. ${CANTRIPS}`],
    ['Fighter', undefined],
    ['Monk', undefined],
    ['Paladin', undefined],
    ['Ranger', undefined],
    ['Rogue', undefined],
    ['Sorcerer', `You need 4 more cantrips. ${CANTRIPS} You need 2 more spells. ${SPELLS}`],
    ['Warlock', `You need 2 more cantrips. ${CANTRIPS} You need 2 more spells. ${SPELLS}`],
    ['Wizard', `You need 3 more cantrips. ${CANTRIPS} You need 6 more spells. ${SPELLS}`],
  ])('a %s with no picks: Continue says what is missing', async (className, sentence) => {
    await wizardAt('Spells', { className });
    await press('Continue');
    expect(complaint()).toBe(sentence);
    const stays = screen.queryByText(/Choose Your Starting Spells|No Spells to Select/) !== null;
    expect(stays).toBe(sentence !== undefined);
  });

  it('Continue works when the count is right', async () => {
    await wizardAt('Spells', {
      className: 'Sorcerer',
      cantrips: ['fire-bolt', 'light', 'mending', 'message'],
      knownSpells: ['shield'],
    });
    await press('Continue');
    expect(complaint()).toBe(`You need 1 more spell. ${SPELLS}`);
    openTab(/1st Level/);
    fireEvent.click(spellBox('Sleep'));
    await press('Continue');
    expect(screen.queryByText('Choose Your Starting Spells')).not.toBeInTheDocument();
  });

  it('a High Elf picks one cantrip on the Racial tab, and no list calls it wrong', async () => {
    await wizardAt('Spells', {
      className: 'Cleric',
      race: 'Elf',
      subrace: 'High Elf',
      cantrips: ['guidance', 'light', 'mending'],
    });
    await press('Continue');
    expect(complaint()).toBe(
      'You need 1 more cantrip. One of your 4 comes from your race: pick it on the Racial tab.',
    );
    openTab(/Racial/);
    fireEvent.click(spellBox('Acid Splash'));
    await waitFor(() => expect(screen.getByText(/Spell selection is valid/)).toBeInTheDocument());
    expect(screen.queryByText(/not available as a cantrip/)).not.toBeInTheDocument();
    expect(hero.cantrips).toEqual(['guidance', 'light', 'mending', 'acid-splash']);
  });

  it('a High Elf Fighter is asked for the cantrip too', async () => {
    await wizardAt('Spells', { className: 'Fighter', race: 'Elf', subrace: 'High Elf' });
    await press('Continue');
    expect(complaint()).toBe('You need 1 cantrip. Pick it on the Racial tab.');
  });

  it('a Drow has Dancing Lights already and cannot spend a class pick on it', async () => {
    await wizardAt('Spells', { className: 'Bard', race: 'Elf', subrace: 'Drow (Dark Elf)' });
    expect(spellBox('Blade Ward')).toBeDefined();
    expect(spellBox('Dancing Lights')).toBeUndefined();
    openTab(/Racial/);
    expect(spellBox('Dancing Lights')).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(spellBox('Dancing Lights'));
    expect(hero.cantrips).toEqual(['dancing-lights']);
  });

  it('the picks of another class do not stay in the count', async () => {
    await wizardAt('Spells', {
      className: 'Cleric',
      cantrips: ['fire-bolt', 'light', 'ray-of-frost'],
      knownSpells: ['magic-missile', 'shield'],
    });
    expect([hero.cantrips, hero.knownSpells]).toEqual([['light'], []]);
    await press('Continue');
    expect(complaint()).toBe(`You need 2 more cantrips. ${CANTRIPS}`);
  });

  it('a Warlock changes his picks on the Pact Magic step, and the save has the last ones', async () => {
    await wizardAt('Advanced Spellcasting', {
      className: 'Warlock',
      cantrips: ['eldritch-blast', 'mage-hand'],
      knownSpells: ['hex', 'arms-of-hadar'],
    });
    await togglePick('Hex');
    await press('Continue');
    expect(complaint()).toBe('Please select 2 pact magic spells for your Warlock');
    await togglePick('Hellish Rebuke');
    expect(hero.knownSpells).toEqual(['arms-of-hadar', 'hellish-rebuke']);

    await openStep('Finalization');
    await press(/Complete Character/);
    await waitFor(() => expect(net.sent).toHaveLength(2));
    expect(net.sent[0].body.known_spells).toBe('arms-of-hadar,hellish-rebuke');
    expect(net.sent[1].path).toBe('/v1/characters/hero-1/spells');
    expect(net.sent[1].body.spells).toHaveLength(4);
  });

  it('a prepared spell that is taken off is not saved, and a second visit shows the picks', async () => {
    // Wisdom 10 and +1 from the race: one spell.
    await wizardAt('Advanced Spellcasting', {
      className: 'Druid',
      cantrips: ['guidance', 'mending'],
    });
    await togglePick('Entangle');
    expect(hero.preparedSpells).toEqual(['Entangle']);
    await openStep('Equipment');
    await openStep('Advanced Spellcasting');
    expect(pickBox('Entangle')).toHaveAttribute('aria-checked', 'true');
    await togglePick('Entangle');
    expect(hero.preparedSpells).toEqual([]);
    await press('Continue');
    expect(complaint()).toBe('Please prepare 1 spell for your Druid');
  });

  it('an old draft at the last step goes back to the spell step and is not saved', async () => {
    await wizardAt('Finalization', { className: 'Sorcerer', cantrips: [], knownSpells: [] });
    await press(/Complete Character/);
    expect(await screen.findByText('Choose Your Starting Spells')).toBeInTheDocument();
    expect(net.toasts.at(-1)?.title).not.toBe('Success!');
    expect(net.toasts.map((toast) => toast.title)).toContain('Your spells are not complete');
    expect(net.sent).toEqual([]);
  });
});
