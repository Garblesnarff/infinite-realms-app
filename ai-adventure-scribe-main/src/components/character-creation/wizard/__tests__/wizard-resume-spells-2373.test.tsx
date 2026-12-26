/**
 * #2373: a draft that is resumed on the Spells step kept no cantrips and no spells. The real wizard,
 * its real steps and the real draft; only the sign-in, the toasts and the network are replaced.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getWizardDraftKey, readWizardDraft, writeWizardDraft } from '../wizard-draft';

import type { Character } from '@/types/character';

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
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchWithAuth: async () => {
    throw new TypeError('offline');
  },
}));

const KEY = getWizardDraftKey('user-1', null);
const SPELLS_STEP = 10;
const score = (value: number) => ({ score: value, modifier: 0, savingThrow: false });

let hero: Character;
/** The cantrips of the hero at each render, so a loss that is repaired later shows too. */
let seen: number[];
const Spy = (): null => {
  hero = useCharacter().state.character as Character;
  seen.push(hero.cantrips?.length ?? 0);
  return null;
};

const saveDraft = (className: string, picks: Partial<Character>): void => {
  const race = races.find((entry) => entry.name === 'Elf');
  writeWizardDraft(KEY, {
    version: 3,
    step: SPELLS_STEP,
    campaignId: null,
    updatedAt: new Date().toISOString(),
    character: {
      name: 'Mira',
      race,
      subrace: race?.subraces?.find((entry) => entry.name === 'High Elf') ?? null,
      class: classes.find((entry) => entry.name === className),
      background: backgrounds.find((entry) => entry.id === 'acolyte'),
      abilityScores: {
        strength: score(10),
        dexterity: score(10),
        constitution: score(10),
        intelligence: score(10),
        wisdom: score(10),
        charisma: score(10),
      },
      skillProficiencies: ['Insight', 'Religion', 'Perception', 'Arcana', 'History', 'Medicine'],
      languages: ['Common', 'Elvish', 'Dwarvish', 'Giant', 'Orc'],
      ...picks,
    } as Character,
  });
};

/** Presses Resume as a browser does: React works when it wants, not in one `act` batch. */
const resumeFrom = async (step: number): Promise<void> => {
  window.history.replaceState(null, '', `/app/characters/new?step=${step}`);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrowserRouter>
        <CharacterProvider>
          <Spy />
          <WizardContent />
        </CharacterProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
  const resume = await screen.findByRole('button', { name: /resume/i });
  seen = [];
  resume.click();
  await waitFor(() => expect(screen.getByText('Choose Your Starting Spells')).toBeInTheDocument());
  // Longer than the 500 ms before the draft is written again.
  await new Promise((resolve) => setTimeout(resolve, 700));
};

describe('a draft that is resumed on the Spells step (#2373)', () => {
  const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = flags.IS_REACT_ACT_ENVIRONMENT;
  beforeEach(() => {
    localStorage.clear();
    seen = [];
  });
  afterEach(() => {
    cleanup();
    flags.IS_REACT_ACT_ENVIRONMENT = before;
  });

  // 9 is where the Spells step stands while the wizard is still empty: it is open under the question.
  it.each([
    ['Cleric', 0, ['guidance', 'light', 'mending', 'fire-bolt'], []],
    ['Cleric', 9, ['guidance', 'light', 'mending', 'fire-bolt'], []],
    ['Wizard', 0, ['fire-bolt', 'light', 'mending', 'message'], ['shield', 'sleep']],
    ['Wizard', 9, ['fire-bolt', 'light', 'mending', 'message'], ['shield', 'sleep']],
  ])(
    'keeps the picks of a %s, opened at step %i',
    async (className, step, cantrips, knownSpells) => {
      saveDraft(className, { cantrips, knownSpells });
      flags.IS_REACT_ACT_ENVIRONMENT = false;
      await resumeFrom(step);
      expect(hero.cantrips).toEqual(cantrips);
      expect(hero.knownSpells).toEqual(knownSpells);
      expect(Math.min(...seen)).toBe(cantrips.length);
      expect(readWizardDraft(KEY)?.character.cantrips).toEqual(cantrips);
    },
  );
});
