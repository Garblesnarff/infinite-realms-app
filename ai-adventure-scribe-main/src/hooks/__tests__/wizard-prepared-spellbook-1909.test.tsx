/**
 * #1909 item 5: a Wizard's spell save sends `spells` as cantrips + spellbook only, so a prepared
 * spell outside the book reaches the server as outside it (the server then refuses it).
 * The real `convertSpellIdsToDatabase` runs; only the network calls are mocked. The server test
 * in server-bun/src/routes/v1/__tests__/spell-catalog-seed.real-db.test.ts posts the same `wire`.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WIZARD_PREPARED_OUTSIDE_SPELLBOOK_1909 } from '../../../shared/test-fixtures/wizard-prepared-outside-spellbook-1909';
import { useCharacterSave } from '../use-character-save';

import type { Character } from '@/types/character';

import { characterSpellService } from '@/services/characterSpellApi';

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user-1909' } }) }));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: { id: 'campaign-1909' } } }),
}));
vi.mock('@/services/character-background-generator', () => ({
  characterBackgroundGenerator: { generateCharacterBackground: vi.fn() },
}));
vi.mock('@/services/characterSpellApi', () => ({
  characterSpellService: { saveCharacterSpells: vi.fn() },
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    createCharacter: vi.fn(),
    updateCharacter: vi.fn(async () => ({})),
    updateCharacterStats: vi.fn(async () => undefined),
  },
}));

const score = { score: 10, modifier: 0, savingThrow: false };

describe('Wizard spell save body (#1909)', () => {
  beforeEach(() => {
    vi.mocked(characterSpellService.saveCharacterSpells).mockReset();
    vi.mocked(characterSpellService.saveCharacterSpells).mockResolvedValue({
      success: true,
      message: 'Saved',
    } as never);
  });

  it('sends cantrips + spellbook as spells, without the prepared spell outside the book', async () => {
    const fixture = WIZARD_PREPARED_OUTSIDE_SPELLBOOK_1909;
    const character = {
      id: 'character-1909',
      name: 'Book Wizard',
      level: 1,
      abilityScores: {
        strength: score,
        dexterity: score,
        constitution: score,
        intelligence: score,
        wisdom: score,
        charisma: score,
      },
      ...fixture.character,
      cantrips: [...fixture.character.cantrips],
      knownSpells: [...fixture.character.knownSpells],
      preparedSpellIds: [...fixture.character.preparedSpellIds],
    } as unknown as Character;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useCharacterSave(), { wrapper });
    await act(async () => {
      await result.current.saveCharacter(character);
    });

    expect(characterSpellService.saveCharacterSpells).toHaveBeenCalledTimes(1);
    expect(characterSpellService.saveCharacterSpells).toHaveBeenCalledWith(
      'character-1909',
      fixture.wire,
    );
  });
});
