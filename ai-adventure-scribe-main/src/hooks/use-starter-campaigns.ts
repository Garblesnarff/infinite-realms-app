/**
 * Hook for fetching starter campaigns
 *
 * Provides access to published, complete starter campaigns for the launch page
 * and campaign detail views.
 */

import { useCallback, useEffect, useState, useMemo } from 'react';

import { isStoryOfAdventure } from '../../shared/adventure-copy';

import { supabase } from '@/integrations/supabase/client';

export interface StarterCampaign {
  id: string;
  slug: string;
  title: string;
  tagline: string | null;
  genre: string[];
  tone: string[];
  difficulty: string;
  levelRange: string | null;
  estimatedSessions: string | null;
  premise: string;
  creativeBrief: string | null;
  overview: string | null;
  isComplete: boolean;
  isPublished: boolean;
  isFeatured: boolean;
  coverImageUrl: string | null;
  bannerImageUrl: string | null;
}

interface UseStarterCampaignsResult {
  campaigns: StarterCampaign[];
  featuredCampaigns: StarterCampaign[];
  isLoading: boolean;
  error: Error | null;
  /** Runs the load again, for a Retry button after an error. */
  retry: () => void;
}

interface UseStarterCampaignResult {
  campaign: StarterCampaign | null;
  isLoading: boolean;
  error: Error | null;
  /** Runs the read again, for a Try again button after an error. */
  retry: () => void;
}

/**
 * Map database row to StarterCampaign interface
 */
function mapCampaignRow(row: Record<string, unknown>): StarterCampaign {
  return {
    id: row.id as string,
    slug: row.slug as string,
    title: row.title as string,
    tagline: row.tagline as string | null,
    genre: (row.genre as string[]) || [],
    tone: (row.tone as string[]) || [],
    difficulty: row.difficulty as string,
    levelRange: row.level_range as string | null,
    estimatedSessions: row.estimated_sessions as string | null,
    premise: row.premise as string,
    creativeBrief: row.creative_brief as string | null,
    overview: row.overview as string | null,
    isComplete: row.is_complete as boolean,
    isPublished: row.is_published as boolean,
    isFeatured: row.is_featured as boolean,
    coverImageUrl: row.cover_image_url as string | null,
    bannerImageUrl: row.banner_image_url as string | null,
  };
}

export interface StarterCampaignsOptions {
  /** One entry per attempt, in ms. Omit to wait for the request with no bound. */
  attemptTimeoutsMs?: readonly number[];
}

/** One request for the published starter campaigns. A null timeout waits with no bound. */
async function requestStarterCampaignRows(
  timeoutMs: number | null,
): Promise<Record<string, unknown>[]> {
  const controller = timeoutMs === null ? null : new AbortController();
  const timer =
    controller && timeoutMs !== null ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const query = supabase
    .from('starter_campaigns')
    .select(
      'id, slug, title, tagline, genre, tone, difficulty, level_range, estimated_sessions, premise, overview, is_complete, is_published, is_featured, cover_image_url, banner_image_url',
    )
    .eq('is_published', true)
    .eq('is_complete', true)
    .order('title');
  try {
    const { data, error: queryError } = await (controller
      ? query.abortSignal(controller.signal)
      : query);
    if (queryError) {
      throw new Error(queryError.message);
    }
    return (data || []) as Record<string, unknown>[];
  } catch (err) {
    if (controller?.signal.aborted) {
      throw new Error('The campaign list took too long to load');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Fetch all published starter campaigns. With `attemptTimeoutsMs`, each attempt is bounded and
 * one attempt is made per entry; after the last failure `error` is set. `retry` runs the load
 * again. Without it, one unbounded request, as before (#1776).
 */
export function useStarterCampaigns(
  options: StarterCampaignsOptions = {},
): UseStarterCampaignsResult {
  const [campaigns, setCampaigns] = useState<StarterCampaign[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A string key, so an inline array does not restart the load on every render.
  const boundKey = options.attemptTimeoutsMs?.join(',') ?? '';

  useEffect(() => {
    let live = true;
    const timeouts: (number | null)[] = boundKey ? boundKey.split(',').map(Number) : [null];
    async function loadCampaigns(): Promise<void> {
      let lastError: Error = new Error('Failed to fetch campaigns');
      for (const timeoutMs of timeouts) {
        try {
          const rows = await requestStarterCampaignRows(timeoutMs);
          if (live) {
            setCampaigns(rows.map(mapCampaignRow));
            setError(null);
            setIsLoading(false);
          }
          return;
        } catch (err) {
          lastError = err instanceof Error ? err : new Error('Failed to fetch campaigns');
        }
      }
      if (live) {
        setError(lastError);
        setIsLoading(false);
      }
    }

    setIsLoading(true);
    setError(null);
    void loadCampaigns();
    return () => {
      live = false;
    };
  }, [attempt, boundKey]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const featuredCampaigns = useMemo(() => campaigns.filter((c) => c.isFeatured), [campaigns]);

  return useMemo(
    () => ({ campaigns, featuredCampaigns, isLoading, error, retry }),
    [campaigns, featuredCampaigns, isLoading, error, retry],
  );
}

/**
 * The page of the shipped adventure that this campaign is a copy of, or null: none, or not read. The
 * server has the same rule (`starterLinkOfCampaign`): the title alone is not enough (#2326).
 */
export async function starterSlugOfCopy(campaign: {
  name: string;
  description?: string | null;
}): Promise<string | null> {
  try {
    const { data } = await supabase
      .from('starter_campaigns')
      .select('slug, premise')
      .eq('title', campaign.name)
      .eq('is_published', true)
      .eq('is_complete', true);
    const copied = ((data ?? []) as Array<{ slug: string; premise: string }>).filter((starter) =>
      isStoryOfAdventure(campaign.description, starter.premise),
    );
    return copied.length === 1 ? copied[0].slug : null;
  } catch {
    return null;
  }
}

/**
 * Fetch a single starter campaign by slug
 */
export function useStarterCampaign(slug: string | undefined): UseStarterCampaignResult {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{
    slug: string;
    attempt: number;
    campaign: StarterCampaign | null;
    error: Error | null;
  } | null>(null);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!slug) return;
    const asked = { slug, attempt };
    let live = true;

    async function fetchCampaign(): Promise<void> {
      try {
        const { data, error: queryError } = await supabase
          .from('starter_campaigns')
          .select(
            'id, slug, title, tagline, genre, tone, difficulty, level_range, estimated_sessions, premise, creative_brief, overview, is_complete, is_published, is_featured, cover_image_url, banner_image_url',
          )
          .eq('slug', asked.slug)
          .eq('is_published', true)
          .eq('is_complete', true)
          .single();

        // PGRST116: not found
        if (queryError && queryError.code !== 'PGRST116') {
          throw new Error(queryError.message);
        }
        const campaign = queryError ? null : mapCampaignRow(data);
        if (live) setAnswer({ ...asked, campaign, error: null });
      } catch (err) {
        if (!live) return;
        const error = err instanceof Error ? err : new Error('Failed to fetch campaign');
        setAnswer({ ...asked, campaign: null, error });
      }
    }

    void fetchCampaign();
    return () => {
      live = false;
    };
  }, [slug, attempt]);

  // The page stays mounted from one adventure to the next: the answer for the last one is not an
  // answer for this one (#2344).
  const current = slug && answer?.slug === slug && answer.attempt === attempt ? answer : null;
  const isLoading = Boolean(slug) && !current;
  const campaign = current?.campaign ?? null;
  const error = current?.error ?? null;

  return useMemo(
    () => ({ campaign, isLoading, error, retry }),
    [campaign, isLoading, error, retry],
  );
}
