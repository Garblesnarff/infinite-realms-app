/**
 * #2413: a saved draft past the class step holds a subclass that the server refuses. Resume goes to
 * the class step, with the reason. The real wizard and draft.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { wizardSteps } from '../constants';
import { getWizardDraftKey, writeWizardDraft } from '../wizard-draft';

import type { Character } from '@/types/character';

import WizardContent from '@/components/character-creation/wizard/WizardContent';
import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { classes } from '@/data/classes';

const net = vi.hoisted(() => {
  const toast = vi.fn();
  return {
    toast,
    toastApi: { toast },
    scroll: { scrollToTop: () => {}, scrollToNavigation: () => {} },
    auth: { user: { id: 'user-1' } },
    campaign: { state: { campaign: null } },
  };
});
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

let hero: Character;
const Spy = (): null => {
  hero = useCharacter().state.character as Character;
  return null;
};

describe('an old draft with a subclass the game does not have (#2413)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('Resume on the last step goes to the class step and says why', async () => {
    const character = {
      name: 'Mira',
      class: classes.find((entry) => entry.id === 'cleric'),
      classFeatures: {
        'divine-domain': { name: 'Divine Domain', description: '', choice: 'Light Domain: old' },
      },
    } as unknown as Character;
    const steps = wizardSteps.filter((entry) => !entry.skipCondition?.(character));
    const last = steps.length - 1;
    writeWizardDraft(getWizardDraftKey('user-1', null), {
      version: 3,
      step: last,
      campaignId: null,
      updatedAt: new Date().toISOString(),
      character,
    });
    window.history.replaceState(null, '', `/app/characters/new?step=${last}`);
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
    fireEvent.click(await screen.findByRole('button', { name: /resume/i }));
    await waitFor(() => expect(screen.getByText('Your Class Features')).toBeInTheDocument());
    expect(net.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        description:
          'A Cleric in this game takes Life Domain, not Light Domain. Read it, then go on.',
      }),
    );
    await waitFor(() =>
      expect(JSON.stringify(hero.classFeatures)).toContain('"choice":"Life Domain: '),
    );
  });
});
