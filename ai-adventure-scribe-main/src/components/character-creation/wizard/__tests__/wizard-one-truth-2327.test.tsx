/**
 * #2327: the wizard keeps one truth. The real wizard, its real steps, the real character context and
 * the real save. Only the sign-in, the toasts and the network are replaced.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NEW_HERO_BODY } from '../../../../../shared/test-fixtures/new-hero-retry-2327';

import type { Character } from '@/types/character';
import type { NavigateFunction } from 'react-router-dom';

import { wizardSteps } from '@/components/character-creation/wizard/constants';
import {
  getWizardDraftKey,
  WIZARD_DRAFT_VERSION,
  withRaceOfToday,
  writeWizardDraft,
} from '@/components/character-creation/wizard/wizard-draft';
import { validateStep } from '@/components/character-creation/wizard/wizard-validators';
import WizardContent from '@/components/character-creation/wizard/WizardContent';
import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { backgrounds } from '@/data/backgroundOptions';
import { classes } from '@/data/classes';
import { races } from '@/data/raceOptions';
import { transformCharacterData } from '@/utils/character/data-transformers';
import { raceLanguages } from '@/utils/character/race-languages';

const net = vi.hoisted(() => ({
  toasts: [] as Array<{ title: string; description: string }>,
  sent: [] as Array<{ path: string; body: Record<string, unknown> }>,
  /** What the server answers to a create; undefined loses the answer. */
  answer: undefined as Record<string, unknown> | undefined,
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
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => net.toastApi }));
vi.mock('@/services/character-background-generator', () => ({
  characterBackgroundGenerator: {
    generateCharacterBackground: async () => Promise.reject(new Error('off')),
  },
}));
vi.mock('@/lib/auth-gate', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  waitForAuth: async () => undefined,
}));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchWithAuth: async (path: string, options: { method?: string; body?: string } = {}) => {
    if (options.method !== 'POST') throw new TypeError('offline');
    net.sent.push({ path, body: JSON.parse(options.body ?? '{}') });
    if (path === '/v1/characters' && !net.answer) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(net.answer), { status: 200 });
  },
}));

let hero: Character;
let update: (payload: Partial<Character>) => void;
let go: NavigateFunction;
let draws = 0;
const Spy = (): null => {
  const { state, dispatch } = useCharacter();
  draws += 1;
  hero = state.character as Character;
  update = (payload) => dispatch({ type: 'UPDATE_CHARACTER', payload });
  go = useNavigate();
  return null;
};

const raceOf = (id: string, subrace?: string): Partial<Character> => {
  const race = races.find((entry) => entry.id === id);
  return { race, subrace: race?.subraces?.find((entry) => entry.id === subrace) ?? null };
};
const classOf = (id: string): Partial<Character> => ({
  class: classes.find((entry) => entry.id === id),
});
const backgroundOf = (id: string): Partial<Character> => ({
  background: backgrounds.find((entry) => entry.id === id),
});
const score = (value: number) => ({ score: value, modifier: 0, savingThrow: false });

const renderWizard = (): void => {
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
};
const wizardAt = async (label: string, picks: Partial<Character>): Promise<void> => {
  renderWizard();
  act(() =>
    update({
      name: NEW_HERO_BODY.name,
      gender: 'female',
      ...raceOf('human', 'standard-human'),
      ...classOf('fighter'),
      ...backgroundOf('acolyte'),
      abilityScores: {
        strength: score(10),
        dexterity: score(10),
        constitution: score(10),
        intelligence: score(10),
        wisdom: score(10),
        charisma: score(10),
      },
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
};
const press = async (name: string | RegExp): Promise<void> => {
  await act(async () => void fireEvent.click(screen.getAllByRole('button', { name })[0]));
};

beforeEach(() => {
  net.toasts.length = 0;
  net.sent.length = 0;
  net.answer = undefined;
  localStorage.clear();
});

const WIZARD_PICKS: Partial<Character> = {
  ...classOf('wizard'),
  cantrips: ['fire-bolt', 'light', 'mage-hand'],
  knownSpells: ['sleep', 'shield'],
  preparedSpells: ['Sleep'],
  preparedSpellIds: ['sleep'],
  equipment: ['Quarterstaff'],
  selectedEquipmentOptionIndex: 0,
  skillProficiencies: ['Insight', 'Religion', 'Arcana', 'History'],
  languages: ['Common', 'Elvish', 'Orc', 'Giant'],
};

describe('#2327 a changed choice takes its picks away', () => {
  it('a Wizard who becomes a Cleric keeps nothing of the Wizard', async () => {
    await wizardAt('Class', WIZARD_PICKS);
    await press('Select Cleric class');
    expect(hero).toMatchObject({
      class: { id: 'cleric' },
      cantrips: [],
      knownSpells: [],
      preparedSpells: [],
      preparedSpellIds: [],
      equipment: [],
      skillProficiencies: [],
      classFeatures: {},
      languages: ['Common', 'Elvish', 'Orc', 'Giant'],
    });
    expect(validateStep('Equipment', hero).isValid).toBe(false);
  });

  it('a Rogue who becomes a Fighter loses Expertise and the skills; a Fighter his style', async () => {
    await wizardAt('Class', {
      ...classOf('rogue'),
      skillProficiencies: ['Insight', 'Stealth', 'Acrobatics', 'Deception', 'Perception'],
      expertiseProficiencies: ['Stealth', 'Insight'],
    });
    await press('Select Fighter class');
    expect([hero.skillProficiencies, hero.expertiseProficiencies]).toEqual([[], []]);
    act(() =>
      update({
        classFeatures: { 'fighting-style': { choice: 'Archery: +2' }, 'second-wind': {} },
        fightingStyles: ['archery'],
      }),
    );
    await press('Select Rogue class');
    expect([hero.classFeatures, hero.fightingStyles]).toEqual([{}, []]);
  });

  it('a Druid who becomes a Bard does not keep Druidic', async () => {
    await wizardAt('Class', { ...classOf('druid'), languages: ['Common', 'Druidic', 'Orc'] });
    await press('Select Bard class');
    expect(hero.languages).toEqual(['Common', 'Orc']);
  });

  it('the same class again keeps every pick', async () => {
    await wizardAt('Class', WIZARD_PICKS);
    await press('Select Wizard class');
    expect(hero).toMatchObject({ ...WIZARD_PICKS, class: { id: 'wizard' } });
  });

  it('a changed race takes its skills, languages, cantrip and size away', async () => {
    await wizardAt('Race', {
      ...raceOf('elf', 'high-elf'),
      ...WIZARD_PICKS,
      skillProficiencies: ['Insight', 'Religion', 'Perception', 'Arcana', 'History'],
      height: 70,
      weight: 150,
    });
    await press('Select Dwarf race');
    expect(hero).toMatchObject({
      race: { id: 'dwarf' },
      subrace: null,
      cantrips: [],
      languages: [],
      skillProficiencies: ['Insight', 'Religion', 'Arcana', 'History'],
      knownSpells: ['sleep', 'shield'],
      height: undefined,
    });
  });

  it('another subrace takes the extra language away; the same race again keeps it', async () => {
    const languages = ['Common', 'Elvish', 'Orc', 'Giant', 'Gnomish'];
    await wizardAt('Race', { ...raceOf('elf', 'high-elf'), languages });
    await press('Select Elf race');
    await press('Select High Elf subrace');
    expect([hero.subrace?.id, hero.languages]).toEqual(['high-elf', languages]);
    await press('Select Elf race');
    await press('Select Wood Elf subrace');
    expect([hero.subrace?.id, hero.languages]).toEqual(['wood-elf', []]);
  });

  it('a changed background takes its skills, languages, traits and gear away', async () => {
    await wizardAt('Background', { ...WIZARD_PICKS, personalityTraits: ['Pious'], ideals: ['x'] });
    await press('Select Criminal background');
    expect(hero).toMatchObject({
      background: { id: 'criminal' },
      skillProficiencies: ['Arcana', 'History'],
      languages: [],
      personalityTraits: [],
      ideals: [],
      equipment: [],
      cantrips: WIZARD_PICKS.cantrips,
    });
  });
});

describe('#2327 what the race gives', () => {
  it.each([
    ['High Elf', raceOf('elf', 'high-elf'), 3],
    ['Standard Human', raceOf('human', 'standard-human'), 3],
    ['Wood Elf', raceOf('elf', 'wood-elf'), 2],
    ['Hill Dwarf', raceOf('dwarf', 'hill-dwarf'), 2],
  ])('a %s Acolyte picks the languages of both', async (_name, race, count) => {
    await wizardAt('Proficiencies & Languages', race);
    expect(screen.getByText(new RegExp(`Languages? \\(0/${count}\\)`))).toBeInTheDocument();
    const boxes = ['Abyssal', 'Celestial', 'Draconic'].slice(0, count);
    for (const skill of ['Athletics', 'Survival']) fireEvent.click(box(skill));
    for (const language of boxes.slice(1)) fireEvent.click(box(language));
    expect(validateStep('Proficiencies & Languages', hero).isValid).toBe(false);
    fireEvent.click(box(boxes[0]));
    expect(validateStep('Proficiencies & Languages', hero).isValid).toBe(true);
    expect(hero.languages).toEqual(expect.arrayContaining(boxes));
    expect(hero.languages?.some((language) => /choice/i.test(language))).toBe(false);
  });
  const box = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

  it.each((races.find((race) => race.id === 'elf')?.subraces ?? []).map((entry) => entry.id))(
    'the elf %s has Perception, beside the two skills of the class',
    async (subrace) => {
      await wizardAt('Proficiencies & Languages', raceOf('elf', subrace));
      expect(hero.skillProficiencies).toEqual(['Insight', 'Religion', 'Perception']);
      expect(validateStep('Proficiencies & Languages', hero).message).toMatch(/skill/);
    },
  );

  it('the Variant Human is not offered, and a saved one still loads', async () => {
    await wizardAt('Race', { race: null, subrace: null });
    await press('Select Human race');
    expect(screen.getByRole('button', { name: 'Select Standard Human subrace' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Select Variant Human subrace' }),
    ).not.toBeInTheDocument();
    const saved = { id: 'h', name: 'Old', race: 'Human', subrace: 'Variant Human', class: 'Bard' };
    expect(transformCharacterData(saved as never, {} as never, []).subrace?.name).toBe(
      'Variant Human',
    );
  });
});

describe('#2327 the Enhancements step', () => {
  it('draws itself once on a second visit, and the pick stays', async () => {
    const enhancementSelections = [{ optionId: 'x', value: 'Hums when nervous' }];
    await wizardAt('Enhancements', { enhancementSelections: enhancementSelections as never });
    await press('Continue');
    expect(await screen.findByText('Finalize Your Character')).toBeInTheDocument();
    await press('Previous');
    expect(screen.getAllByText('Character Enhancements').length).toBeGreaterThan(0);
    draws = 0;
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(draws).toBeLessThan(5);
    expect(hero.enhancementSelections).toEqual(enhancementSelections);
  });
});

describe('#2327 the save', () => {
  const READY: Partial<Character> = {
    skillProficiencies: ['Insight', 'Religion', 'Athletics', 'Survival'],
    languages: ['Common', 'Orc', 'Giant', 'Elvish'],
    equipment: ['Longsword'],
    classFeatures: { 'fighting-style': { choice: 'Defense: x' }, 'second-wind': {} },
  };
  const saves = (): Array<Record<string, unknown>> =>
    net.sent.filter((entry) => entry.path === '/v1/characters').map((entry) => entry.body);
  /** The fields of the fixture that the server test sends. */
  const wire = (body: Record<string, unknown>) =>
    Object.fromEntries(Object.keys(NEW_HERO_BODY).map((key) => [key, body[key]]));

  it('a second press after a lost answer names the same hero', async () => {
    await wizardAt('Finalization', READY);
    await press(/Complete Character/);
    await waitFor(() => expect(net.toasts.at(-1)?.title).toBe('Save Error'));
    const id = saves()[0].hero_id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    // The server made the hero the first time.
    net.answer = { ...saves()[0], id, already_saved: true };
    await press(/Complete Character/);
    await waitFor(() => expect(net.toasts.map((toast) => toast.title)).toContain('Success!'));
    expect(saves().map((body) => body.hero_id)).toEqual([id, id]);
    expect(saves().map(wire)).toEqual([NEW_HERO_BODY, NEW_HERO_BODY]);
    expect(net.toasts.map((toast) => toast.title)).not.toContain('An earlier try was saved');
  });

  const titles = (): string[] => net.toasts.map((toast) => toast.title);
  it.each<[string, () => Partial<Character>]>([
    ['name', () => ({ name: 'Mira' })],
    [
      'Strength',
      () => ({ abilityScores: { ...hero.abilityScores!, strength: score(15) } }), // eslint-disable-line @typescript-eslint/no-non-null-assertion
    ],
    ['gear', () => ({ equipment: ['Greatsword'] })],
    ['known spells', () => ({ knownSpells: ['sleep'] })],
    ['prepared spells', () => ({ preparedSpellIds: ['sleep'] })],
    ['languages', () => ({ languages: ['Common', 'Orc', 'Giant', 'Dwarvish'] })],
    ['gender', () => ({ gender: 'male' })],
  ])(
    'a changed %s after the lost answer is told, and can still be saved',
    async (_what, change) => {
      await wizardAt('Finalization', READY);
      await press(/Complete Character/);
      await waitFor(() => expect(titles()).toContain('Save Error'));
      const id = saves()[0].hero_id;
      // Each try can lose its answer; the note of the first change stays.
      act(() => update(change()));
      await press(/Complete Character/);
      await waitFor(() => expect(saves()).toHaveLength(2));
      await waitFor(() =>
        expect(titles().filter((title) => title === 'Save Error')).toHaveLength(2),
      );
      net.answer = { ...saves()[0], id, already_saved: true };
      await press(/Complete Character/);
      await waitFor(() => expect(titles()).toContain('An earlier try was saved'));
      expect(titles()).not.toContain('Success!');
      expect(net.sent.filter((entry) => entry.path !== '/v1/characters')).toEqual([]);
      expect(saves().map((body) => body.hero_id)).toEqual([id, id, id]);

      // The player is still in the wizard, and the next press saves the hero on the screen.
      net.answer = { id: 'second' };
      await press(/Complete Character/);
      await waitFor(() => expect(titles()).toContain('Success!'));
      expect(saves()[3].hero_id).not.toBe(id);
      expect({ ...saves()[3], hero_id: 0, updated_at: 0 }).toEqual({
        ...saves()[1],
        hero_id: 0,
        updated_at: 0,
      });
    },
  );

  const everyRace = races.flatMap((race) =>
    (race.subraces?.length ? race.subraces : [undefined]).map(
      (subrace) => [subrace?.name ?? race.name, race.id, subrace?.id] as const,
    ),
  );
  /** Save, lose the answer, load the page again and resume the draft at the last step. */
  const lostAnswerThenReload = async (race: string, subrace?: string): Promise<unknown> => {
    const picks = raceOf(race, subrace);
    const { fixed } = raceLanguages(picks as Character);
    const racialSkillChoices = race === 'half-elf' ? ['Stealth', 'Arcana'] : [];
    await wizardAt('Finalization', {
      ...READY,
      ...picks,
      racialSkillChoices,
      skillProficiencies: [
        ...new Set([
          ...(READY.skillProficiencies ?? []),
          ...(picks.race?.skillProficiencies ?? []),
          ...racialSkillChoices,
          'History',
        ]),
      ],
      languages: [...new Set([...fixed, 'Abyssal', 'Infernal', 'Undercommon', 'Primordial'])],
      // The wizard does not save a High Elf without the cantrip of the race.
      cantrips: subrace === 'high-elf' ? ['light'] : [],
    });
    await press(/Complete Character/);
    await waitFor(() => expect(titles()).toContain('Save Error'));
    const id = String(saves()[0].hero_id);
    const draft = (): string => localStorage.getItem(getWizardDraftKey('user-1')) ?? '';
    await waitFor(() => expect(draft()).toContain(id), { timeout: 3000 });
    cleanup();
    renderWizard();
    await press(/Resume/);
    await screen.findByText('Finalize Your Character');
    net.answer = { ...saves()[0], id, already_saved: true };
    return id;
  };

  it.each(everyRace)('%s: a reload with no change gives one hero', async (_name, race, subrace) => {
    const id = await lostAnswerThenReload(race, subrace);
    await press(/Complete Character/);
    await waitFor(() => expect(titles()).toContain('Success!'));
    expect(titles()).not.toContain('An earlier try was saved');
    expect(saves().map((body) => body.hero_id)).toEqual([id, id]);
  });

  it('a real change after the reload is told', async () => {
    await lostAnswerThenReload('dwarf', 'hill-dwarf');
    act(() => update({ equipment: ['Greatsword'] }));
    await press(/Complete Character/);
    await waitFor(() => expect(titles()).toContain('An earlier try was saved'));
    expect(titles()).not.toContain('Success!');
  });

  it('the draft keeps the id, so a reload before the second press does not lose it', async () => {
    await wizardAt('Finalization', READY);
    await press(/Complete Character/);
    await waitFor(() => expect(saves()).toHaveLength(1));
    await waitFor(
      () => expect(Object.values({ ...localStorage }).join()).toContain(String(saves()[0].hero_id)),
      { timeout: 3000 },
    );
  });

  it('an old Elf draft past the step gets Perception, and picks the new language', async () => {
    const elf = raceOf('elf', 'high-elf');
    const character = {
      ...hero,
      name: 'Old Elf',
      gender: 'female',
      ...elf,
      // The copy of the race from before.
      race: { ...elf.race, skillProficiencies: undefined },
      subrace: { ...elf.subrace, languages: undefined },
      ...classOf('fighter'),
      ...backgroundOf('acolyte'),
      skillProficiencies: ['Insight', 'Religion', 'Athletics', 'Survival'],
      languages: ['Common', 'Elvish', 'Orc', 'Giant'],
    } as unknown as Character;
    const now = withRaceOfToday(character);
    writeWizardDraft(getWizardDraftKey('user-1'), {
      version: WIZARD_DRAFT_VERSION,
      character,
      step: 14,
      campaignId: null,
      updatedAt: new Date().toISOString(),
    });
    renderWizard();
    await press(/Resume/);
    expect(await screen.findByText(/Languages? \(2\/3\)/)).toBeInTheDocument();
    expect(net.toasts.at(-1)?.description).toBe('Please complete your language selections');
    expect(hero.skillProficiencies).toEqual(expect.arrayContaining(['Perception', 'Athletics']));
    // A hero with no race yet, or with nothing new, stays as he was.
    expect(withRaceOfToday({ name: 'x' } as Character)).toEqual({ name: 'x' });
    expect(withRaceOfToday(now)).toEqual(now);
  });

  it('the sheet reads the gender back', () => {
    const row = { id: 'h', ...NEW_HERO_BODY };
    expect(transformCharacterData(row as never, {} as never, []).gender).toBe('female');
  });
});

it.each([
  ['Zoë', true],
  ['D’Arc', true],
  ["O'Brien", true],
  ['Jean-Luc', true],
  ['x'.repeat(40), true],
  ['x'.repeat(41), false],
  ['Agent 47', false],
  ['-Mira', false],
  ['', false],
])('#2327 the name %j is right: %s', (name, right) => {
  expect(validateStep('Basic Info', { name }).isValid).toBe(right);
});
