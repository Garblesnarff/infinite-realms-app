import type { Spell } from '../types/character';

import { fetchWithAuth, SessionExpiredError } from '@/infrastructure/api/rest-client';
import { waitForAuth } from '@/lib/auth-gate';
import logger from '@/lib/logger';
import { getAccessToken } from '@/services/auth/TokenService';

export interface CharacterSpellData extends Spell {
  is_prepared: boolean;
  source_feature: string;
}

export interface CharacterSpellsResponse {
  character: {
    id: string;
    class: string;
    level: number;
  };
  cantrips: CharacterSpellData[];
  spells: CharacterSpellData[];
  total_spells: number;
}

export interface SaveSpellsRequest {
  spells: string[];
  className: string;
  // #2710: spell ids the user prepared; server writes isPrepared per spell.
  prepared?: string[];
}

export interface SaveSpellsResponse {
  success: boolean;
  message: string;
}

class CharacterSpellService {
  private async parseError(response: Response): Promise<string> {
    const fallback = 'Could not update your spells. Please try again.';
    if (response.status === 401) return 'Your session has expired. Please sign in again.';
    if (response.status >= 500) return fallback;

    const body = await response.json().catch(() => null);
    const rawMessage = body?.error || body?.message;

    return typeof rawMessage === 'string' ? rawMessage : fallback;
  }

  private async fetchWithAuth(url: string, options: RequestInit = {}): Promise<Response> {
    try {
      await waitForAuth();
      if (!getAccessToken()) {
        throw new Error('Your sign-in has expired. Please sign in again.');
      }
      const response = await fetchWithAuth(url, {
        ...options,
        retryBudgetMs: 0,
        headers: { 'Content-Type': 'application/json', ...options.headers },
      });

      if (!response.ok) {
        const message = await this.parseError(response);
        throw new Error(message);
      }

      return response;
    } catch (error) {
      logger.error('[CharacterSpellService] Authenticated request failed:', error);
      if (error instanceof SessionExpiredError) {
        throw new Error('Your session has expired. Please sign in again.');
      }
      throw error;
    }
  }

  async getCharacterSpells(characterId: string): Promise<CharacterSpellsResponse> {
    try {
      const response = await this.fetchWithAuth(`/v1/characters/${characterId}/spells`);
      return response.json();
    } catch (error) {
      logger.warn(
        `[CharacterSpellService] Failed to fetch spells for character ${characterId}:`,
        error,
      );

      if (error instanceof Error && error.message.includes('Character not found')) {
        return {
          character: {
            id: characterId,
            class: 'Unknown',
            level: 1,
          },
          cantrips: [],
          spells: [],
          total_spells: 0,
        };
      }

      throw error;
    }
  }

  async saveCharacterSpells(
    characterId: string,
    request: SaveSpellsRequest,
  ): Promise<SaveSpellsResponse> {
    const response = await this.fetchWithAuth(`/v1/characters/${characterId}/spells`, {
      method: 'POST',
      body: JSON.stringify(request),
    });

    return response.json();
  }

  async deleteCharacterSpell(characterId: string, spellId: string): Promise<void> {
    await this.fetchWithAuth(`/v1/characters/${characterId}/spells/${spellId}`, {
      method: 'DELETE',
    });
  }

  async updateSpellPreparation(
    characterId: string,
    spellId: string,
    isPrepared: boolean,
  ): Promise<void> {
    // The id can be a stored name with a slash ("Blindness/Deafness").
    const spell = encodeURIComponent(spellId);
    await this.fetchWithAuth(`/v1/characters/${characterId}/spells/${spell}/preparation`, {
      method: 'PATCH',
      body: JSON.stringify({ is_prepared: isPrepared }),
    });
  }
}

export const characterSpellService = new CharacterSpellService();
