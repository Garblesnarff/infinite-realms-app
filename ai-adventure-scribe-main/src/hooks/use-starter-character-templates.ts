/**
 * Hook for fetching starter character templates
 *
 * Provides access to pre-built character templates for starter campaigns.
 * These templates allow users to quickly start playing with pre-made characters
 * that are adapted to fit each campaign's theme and setting.
 */

import { useCallback, useEffect, useState, useMemo } from 'react';

import { listStartableHeroRows } from '@/features/campaign/start-heroes';
import { normalizeAbilityScores } from '@/services/character/ability-score-normalization';
import { userDataApi } from '@/services/user-data-api';

export interface StarterCharacterTemplate {
  id: string;
  starterCampaignId: string;
  templateKey: string;
  name: string;
  tagline: string | null;
  race: string;
  subrace: string | null;
  class: string;
  subclass: string | null;
  background: string | null;
  level: number;
  abilityScores: {
    strength: number;
    dexterity: number;
    constitution: number;
    intelligence: number;
    wisdom: number;
    charisma: number;
  };
  personality: {
    traits?: string[];
    ideals?: string[];
    bonds?: string[];
    flaws?: string[];
  };
  skills: string[];
  languages: string[];
  equipment: string[];
  adaptedBackstory: string | null;
  campaignHook: string | null;
  portraitUrl: string | null;
  cardImageUrl: string | null;
  portraitPrompt: string | null;
  displayOrder: number;
  /** Optional authored spell preferences preserved for the shared starter seeder. */
  spells?: {
    cantrips?: string[];
    knownSpells?: string[];
    preparedSpells?: string[];
  } | null;
  cantrips?: string[] | null;
  knownSpells?: string[] | null;
  preparedSpells?: string[] | null;
}

interface UseStarterCharacterTemplatesResult {
  templates: StarterCharacterTemplate[];
  isLoading: boolean;
  error: Error | null;
  retry: () => void;
}

/**
 * Map database row to StarterCharacterTemplate interface
 */
function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : undefined;
}

function mapAuthoredSpellLists(value: unknown): StarterCharacterTemplate['spells'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const lists = {
    cantrips: stringArray(raw.cantrips),
    knownSpells: stringArray(raw.knownSpells ?? raw.known_spells),
    preparedSpells: stringArray(raw.preparedSpells ?? raw.prepared_spells),
  };
  return Object.values(lists).some((list) => list !== undefined) ? lists : undefined;
}

export function mapTemplateRow(row: Record<string, unknown>): StarterCharacterTemplate {
  const abilityScores = normalizeAbilityScores(row.ability_scores, {
    templateName: row.name as string,
    templateClass: row.class as string,
  });
  const personality = (row.personality as Record<string, string[]>) || {};

  return {
    id: row.id as string,
    starterCampaignId: row.starter_campaign_id as string,
    templateKey: row.template_key as string,
    name: row.name as string,
    tagline: row.tagline as string | null,
    race: row.race as string,
    subrace: row.subrace as string | null,
    class: row.class as string,
    subclass: (row.subclass as string | null) ?? null,
    background: row.background as string | null,
    level: (row.level as number) || 1,
    abilityScores,
    personality: {
      traits: personality.traits || [],
      ideals: personality.ideals || [],
      bonds: personality.bonds || [],
      flaws: personality.flaws || [],
    },
    skills: (row.skills as string[]) || [],
    languages: (row.languages as string[]) || [],
    equipment: (row.equipment as string[]) || [],
    adaptedBackstory: row.adapted_backstory as string | null,
    campaignHook: row.campaign_hook as string | null,
    portraitUrl: row.portrait_url as string | null,
    cardImageUrl: row.card_image_url as string | null,
    portraitPrompt: row.portrait_prompt as string | null,
    displayOrder: (row.display_order as number) || 0,
    spells: mapAuthoredSpellLists(row.spells),
    cantrips: stringArray(row.cantrips),
    knownSpells: stringArray(row.knownSpells ?? row.known_spells),
    preparedSpells: stringArray(row.preparedSpells ?? row.prepared_spells),
  };
}

const NO_TEMPLATES: StarterCharacterTemplate[] = [];

/**
 * Fetch character templates for a specific starter campaign
 *
 * @param campaignId - The starter campaign ID (e.g., 'abyssal-descent')
 * @returns Object containing templates array, loading state, and error
 */
export function useStarterCharacterTemplates(
  campaignId: string | undefined,
): UseStarterCharacterTemplatesResult {
  const [requestVersion, setRequestVersion] = useState(0);
  const [answer, setAnswer] = useState<{
    campaignId: string;
    version: number;
    templates: StarterCharacterTemplate[];
    error: Error | null;
  } | null>(null);
  const retry = useCallback(() => setRequestVersion((version) => version + 1), []);

  useEffect(() => {
    if (!campaignId) return;
    const asked = { campaignId, version: requestVersion };
    let live = true;

    async function fetchTemplates(): Promise<void> {
      try {
        const data = await listStartableHeroRows(asked.campaignId);
        const mapped = data.flatMap((row) => {
          try {
            return [mapTemplateRow(row)];
          } catch {
            // mapTemplateRow reports the malformed row; keep valid templates renderable.
            return [];
          }
        });
        if (live) setAnswer({ ...asked, templates: mapped, error: null });
      } catch (err) {
        if (!live) return;
        setAnswer({
          ...asked,
          templates: NO_TEMPLATES,
          error: err instanceof Error ? err : new Error('Failed to fetch character templates'),
        });
      }
    }

    void fetchTemplates();
    return () => {
      live = false;
    };
  }, [campaignId, requestVersion]);

  // Read from the answer, not from a flag that an effect sets: in the render where the campaign
  // arrives no request has started yet, and "not loading, no heroes" there made the campaign page
  // throw away the hero chosen before sign-in (#2344).
  const ofCampaign = campaignId && answer?.campaignId === campaignId ? answer : null;
  const isLoading = Boolean(campaignId) && ofCampaign?.version !== requestVersion;
  const templates = ofCampaign?.templates ?? NO_TEMPLATES;
  const error = isLoading ? null : (ofCampaign?.error ?? null);

  return useMemo(
    () => ({ templates, isLoading, error, retry }),
    [templates, isLoading, error, retry],
  );
}

/**
 * Fetch a single character template by ID
 *
 * @param templateId - The UUID of the template
 * @returns Object containing template, loading state, and error
 */
export function useStarterCharacterTemplate(templateId: string | undefined): {
  template: StarterCharacterTemplate | null;
  isLoading: boolean;
  error: Error | null;
} {
  const [template, setTemplate] = useState<StarterCharacterTemplate | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!templateId) {
      setTemplate(null);
      setIsLoading(false);
      return;
    }

    async function fetchTemplate(): Promise<void> {
      try {
        const data = await userDataApi.getStarterCharacterTemplate(templateId!);
        setTemplate(data ? mapTemplateRow(data) : null);
      } catch (err) {
        setError(err instanceof Error ? err : new Error('Failed to fetch character template'));
      } finally {
        setIsLoading(false);
      }
    }

    fetchTemplate();
  }, [templateId]);

  return useMemo(() => ({ template, isLoading, error }), [template, isLoading, error]);
}
