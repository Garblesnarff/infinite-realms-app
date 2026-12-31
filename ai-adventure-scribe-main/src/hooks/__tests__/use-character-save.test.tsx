/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable max-lines */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, act, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../lib/logger', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: vi.fn(),
}));

vi.mock('@/services/character-background-generator', () => ({
  characterBackgroundGenerator: {
    generateCharacterBackground: vi.fn(),
  },
}));

vi.mock('@/services/characterSpellApi', () => ({
  characterSpellService: {
    saveCharacterSpells: vi.fn(),
  },
}));

vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    createCharacter: vi.fn(),
    updateCharacter: vi.fn(),
    updateCharacterStats: vi.fn(),
  },
}));

vi.mock('@/utils/spell-id-mapping', () => ({
  convertSpellIdsToDatabase: vi.fn(() => []),
}));

import { useCharacterSave } from '../use-character-save';

import type { AbilityScores, Character } from '@/types/character';

import { useAuth } from '@/contexts/AuthContext';
import { useCampaign } from '@/contexts/CampaignContext';
import { useToast } from '@/hooks/use-toast';
import { ApiClientError } from '@/infrastructure/api/rest-client';
import { characterBackgroundGenerator } from '@/services/character-background-generator';
import { characterSpellService } from '@/services/characterSpellApi';
import { userDataApi } from '@/services/user-data-api';
import { convertSpellIdsToDatabase } from '@/utils/spell-id-mapping';

const makeAbilityScores = (constitution: number, dexterity = 10): AbilityScores => ({
  strength: { score: 10, modifier: 0, savingThrow: false },
  dexterity: {
    score: dexterity,
    modifier: Math.floor((dexterity - 10) / 2),
    savingThrow: false,
  },
  constitution: {
    score: constitution,
    modifier: Math.floor((constitution - 10) / 2),
    savingThrow: false,
  },
  intelligence: { score: 10, modifier: 0, savingThrow: false },
  wisdom: { score: 10, modifier: 0, savingThrow: false },
  charisma: { score: 10, modifier: 0, savingThrow: false },
});

const makeCharacter = (overrides: Record<string, unknown> = {}): Character =>
  ({
    id: 'character-1',
    name: 'Sheet Hero',
    level: 1,
    class: { name: 'Wizard' },
    abilityScores: makeAbilityScores(10),
    ...overrides,
  }) as unknown as Character;

const expectedAbilityPayload = (constitution: number): Record<string, number> => ({
  strength: 10,
  dexterity: 10,
  constitution,
  intelligence: 10,
  wisdom: 10,
  charisma: 10,
});

describe('useCharacterSave', () => {
  let queryClient: QueryClient;
  const mockToast = vi.fn();
  const mockInvalidateQueries = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.invalidateQueries = mockInvalidateQueries;

    (useToast as any).mockReturnValue({ toast: mockToast });
    (useAuth as any).mockReturnValue({ user: { id: 'user-123' } });
    (useCampaign as any).mockReturnValue({ state: { campaign: { id: 'campaign-123' } } });
    (convertSpellIdsToDatabase as any).mockReturnValue([]);
    (userDataApi.createCharacter as any).mockResolvedValue({ id: 'new-character-id' });
    (userDataApi.updateCharacter as any).mockResolvedValue({});
    (userDataApi.updateCharacterStats as any).mockResolvedValue(undefined);
    (characterBackgroundGenerator.generateCharacterBackground as any).mockResolvedValue(
      'generated-url',
    );
  });

  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  const save = async (
    character: Character,
    options?: { generateBackgroundImage?: boolean },
  ): Promise<Character | null> => {
    const { result } = renderHook(() => useCharacterSave(), { wrapper });
    let savedCharacter: Character | null = null;
    await act(async () => {
      savedCharacter = await result.current.saveCharacter(character, options);
    });
    return savedCharacter;
  };

  // Restored pre-existing create/update coverage.
  it('should save a new character through the authenticated API', async () => {
    const character = makeCharacter({
      id: undefined,
      name: 'New Hero',
      inventory: [{ itemId: 'item-1' }],
      cantrips: ['mage-hand'],
    });

    (convertSpellIdsToDatabase as any).mockReturnValue(['spell-uuid']);
    (characterSpellService.saveCharacterSpells as any).mockResolvedValue({});
    (characterBackgroundGenerator.generateCharacterBackground as any).mockResolvedValue(
      'image-url',
    );

    const savedCharacter = await save(character);

    expect(userDataApi.createCharacter).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'New Hero', stats: expect.any(Object) }),
    );
    expect(savedCharacter?.id).toBe('new-character-id');
    expect(mockInvalidateQueries).toHaveBeenCalled();
    expect(characterSpellService.saveCharacterSpells).toHaveBeenCalled();

    await waitFor(() => {
      expect(characterBackgroundGenerator.generateCharacterBackground).toHaveBeenCalled();
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Character Background Generated',
        }),
      );
    });
  });

  it('should update an existing character successfully', async () => {
    const savedCharacter = await save(
      makeCharacter({
        id: 'existing-id',
        name: 'Updated Hero',
        abilityScores: makeAbilityScores(12),
        inventory: [{ itemId: 'Longsword', itemType: 'weapon', quantity: 1, equipped: true }],
      }),
    );

    expect(userDataApi.updateCharacter).toHaveBeenCalledWith(
      'existing-id',
      expect.objectContaining({
        name: 'Updated Hero',
        equipment: [expect.objectContaining({ item_name: 'Longsword' })],
      }),
    );
    expect(userDataApi.updateCharacterStats).toHaveBeenCalledWith(
      'existing-id',
      expect.any(Object),
    );
    expect(savedCharacter?.name).toBe('Updated Hero');
    expect(mockInvalidateQueries).toHaveBeenCalled();
  });

  // HP/AC payload-shape coverage: the client sends ability scores only (#620);
  // the server computes HP and AC on the upsert.
  it('sends ability scores only when a level-2 character saves a sheet edit', async () => {
    const character = makeCharacter({
      id: 'existing-id',
      name: 'Renamed Veteran',
      level: 2,
      abilityScores: makeAbilityScores(12),
      character_stats: { max_hit_points: 30, current_hit_points: 17 },
    });

    await save(character);

    expect(userDataApi.updateCharacterStats).toHaveBeenCalledWith(
      'existing-id',
      expectedAbilityPayload(12),
    );
  });

  it('should handle API error when saving new character', async () => {
    (userDataApi.createCharacter as any).mockRejectedValue(new Error('API Failed'));

    const savedCharacter = await save(makeCharacter({ id: undefined, name: 'New Hero' }));

    expect(savedCharacter).toBeNull();
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Save Error',
        description: expect.stringContaining('API Failed'),
      }),
    );
  });

  it('should handle update error for existing character', async () => {
    (userDataApi.updateCharacter as any).mockRejectedValue(new Error('Update Failed'));

    const savedCharacter = await save(makeCharacter({ id: 'existing-id', name: 'Updated Hero' }));

    expect(savedCharacter).toBeNull();
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Save Error',
        description: expect.stringContaining('Update Failed'),
      }),
    );
  });

  it('should continue if stats save fails during update', async () => {
    const character = makeCharacter({
      id: 'existing-id',
      name: 'Updated Hero',
      inventory: [{ itemId: 'item-1' }],
    });

    (userDataApi.updateCharacterStats as any).mockResolvedValueOnce({
      error: { message: 'Stats failed' },
    });

    const savedCharacter = await save(character);

    expect(savedCharacter).not.toBeNull();
    expect(savedCharacter?.name).toBe('Updated Hero');
    expect(mockToast).not.toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Save Error',
      }),
    );
  });

  it('should surface an atomic character and equipment save failure during update', async () => {
    const character = makeCharacter({
      id: 'existing-id',
      name: 'Updated Hero',
      inventory: [{ itemId: 'item-1' }],
    });

    (userDataApi.updateCharacter as any).mockRejectedValueOnce(new Error('Equipment save failed'));

    const savedCharacter = await save(character);

    expect(savedCharacter).toBeNull();
    expect(userDataApi.updateCharacter).toHaveBeenCalledWith(
      'existing-id',
      expect.objectContaining({ equipment: [expect.objectContaining({ item_name: 'item-1' })] }),
    );
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Save Error',
        description: expect.stringContaining('Equipment save failed'),
      }),
    );
  });

  it('should handle spell save failure gracefully for existing character', async () => {
    const character = makeCharacter({
      id: 'existing-id',
      name: 'Hero',
      knownSpells: ['magic-missile'],
    });

    (convertSpellIdsToDatabase as any).mockReturnValue(['spell-uuid']);
    (characterSpellService.saveCharacterSpells as any).mockRejectedValue(
      new Error('Spell save failed'),
    );

    const savedCharacter = await save(character);

    expect(savedCharacter).not.toBeNull();
  });

  it('should skip spell save if no valid spell mappings found', async () => {
    const character = makeCharacter({
      id: 'existing-id',
      name: 'Hero',
      knownSpells: ['magic-missile'],
    });

    (convertSpellIdsToDatabase as any).mockReturnValue([]);

    const savedCharacter = await save(character);

    expect(savedCharacter).not.toBeNull();
    expect(characterSpellService.saveCharacterSpells).not.toHaveBeenCalled();
  });

  it('should handle spell save failure with toast for new character', async () => {
    const character = makeCharacter({
      id: undefined,
      name: 'New Hero',
      knownSpells: ['magic-missile'],
    });

    (userDataApi.createCharacter as any).mockResolvedValue({ id: 'new-id' });
    (convertSpellIdsToDatabase as any).mockReturnValue(['spell-uuid']);
    (characterSpellService.saveCharacterSpells as any).mockRejectedValue(
      new Error('Spell save failed'),
    );

    const savedCharacter = await save(character);

    expect(savedCharacter).not.toBeNull();
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Partial Save Success',
        variant: 'destructive',
      }),
    );
  });

  it('should handle background image generation failure', async () => {
    const character = makeCharacter({ id: undefined, name: 'New Hero' });
    (characterBackgroundGenerator.generateCharacterBackground as any).mockRejectedValue(
      Object.assign(new ApiClientError('API 502: No image data', 502, true), { counted: false }),
    );

    await save(character);

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Your hero is saved, without a card picture',
          description: 'No picture this time. Nothing was counted.',
        }),
      );
    });
    // #2373: no stand-in is asked for, and none is saved as the hero's picture.
    expect(characterBackgroundGenerator.generateCharacterBackground).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ fallbackToDefault: false }),
    );
    expect(userDataApi.updateCharacter).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ background_image: expect.anything() }),
    );
  });

  it('should use existing image as reference for background generation', async () => {
    const character = makeCharacter({
      id: undefined,
      name: 'New Hero',
      image_url: 'ref-url',
    });

    await save(character);

    await waitFor(() => {
      expect(characterBackgroundGenerator.generateCharacterBackground).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ referenceImageUrl: 'ref-url' }),
      );
    });
  });

  it('should handle background image database update failure', async () => {
    const character = makeCharacter({ id: undefined, name: 'New Hero' });
    (characterBackgroundGenerator.generateCharacterBackground as any).mockResolvedValue(
      'image-url',
    );
    (userDataApi.updateCharacter as any).mockRejectedValue(new Error('DB Update Failed'));

    await save(character);

    await waitFor(() => {
      expect(characterBackgroundGenerator.generateCharacterBackground).toHaveBeenCalled();
      expect(mockToast).not.toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Character Background Generated',
        }),
      );
    });
  });

  // #210 QA-026: the Finalization toggle opts out of the automatic backdrop.
  it('should skip background image generation when the toggle is off', async () => {
    const character = makeCharacter({ id: undefined, name: 'New Hero' });

    await save(character, { generateBackgroundImage: false });

    await waitFor(() => {
      expect(userDataApi.createCharacter).toHaveBeenCalled();
    });
    expect(characterBackgroundGenerator.generateCharacterBackground).not.toHaveBeenCalled();
  });

  it('generates a background image by default for a new character', async () => {
    const character = makeCharacter({ id: undefined, name: 'New Hero' });

    await save(character);

    await waitFor(() => {
      expect(characterBackgroundGenerator.generateCharacterBackground).toHaveBeenCalled();
    });
  });

  // HP payload-shape coverage uses the production transformer and real class formula.
  it('sends ability scores only for a level-1 sheet edit; the server re-derives HP', async () => {
    await save(
      makeCharacter({
        id: 'level-one-full',
        abilityScores: makeAbilityScores(14),
        character_stats: { max_hit_points: 6, current_hit_points: 6 },
      }),
    );

    expect(userDataApi.updateCharacterStats).toHaveBeenCalledWith(
      'level-one-full',
      expectedAbilityPayload(14),
    );
  });

  it('sends ability scores only for a wounded level-1 character; the server caps current HP', async () => {
    await save(
      makeCharacter({
        id: 'level-one-wounded',
        abilityScores: makeAbilityScores(8),
        character_stats: { max_hit_points: 8, current_hit_points: 7 },
      }),
    );

    expect(userDataApi.updateCharacterStats).toHaveBeenCalledWith(
      'level-one-wounded',
      expectedAbilityPayload(8),
    );
  });

  it('sends ability scores only when a full level-1 row gets a lower maximum', async () => {
    await save(
      makeCharacter({
        id: 'level-one-full-decrease',
        abilityScores: makeAbilityScores(8),
        character_stats: { max_hit_points: 8, current_hit_points: 8 },
      }),
    );

    expect(userDataApi.updateCharacterStats).toHaveBeenCalledWith(
      'level-one-full-decrease',
      expectedAbilityPayload(8),
    );
  });

  it('omits HP and AC keys from a level-2 sheet update', async () => {
    await save(
      makeCharacter({
        id: 'level-two',
        level: 2,
        abilityScores: makeAbilityScores(14),
        character_stats: { max_hit_points: 30, current_hit_points: 17 },
      }),
    );

    expect(userDataApi.updateCharacterStats).toHaveBeenCalledWith(
      'level-two',
      expectedAbilityPayload(14),
    );
  });

  it('sends ability scores only when a level-1 character has no stats row', async () => {
    await save(
      makeCharacter({
        id: 'level-one-no-stats',
        abilityScores: makeAbilityScores(14),
        character_stats: [],
      }),
    );

    expect(userDataApi.updateCharacterStats).toHaveBeenCalledWith(
      'level-one-no-stats',
      expectedAbilityPayload(14),
    );
  });

  it('sends ability scores only (no HP or AC) when creating a character', async () => {
    await save(
      makeCharacter({
        id: undefined,
        name: 'New Wizard',
        abilityScores: makeAbilityScores(14),
      }),
    );

    expect(userDataApi.createCharacter).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New Wizard',
        stats: {
          strength: 10,
          dexterity: 10,
          constitution: 14,
          intelligence: 10,
          wisdom: 10,
          charisma: 10,
        },
      }),
    );
  });
});
