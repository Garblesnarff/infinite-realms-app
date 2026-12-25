import { useEffect, useSyncExternalStore } from 'react';

import { useStageComposerDraft } from '../chat/composer-draft';

/**
 * #1754: the plaque (GameMainContent's header portal), the left rail (GameLeftPanel) and the
 * phone sheet (GameMainContent) are separate trees, so the open map and a "Travel here"
 * request go through this one store, as map-move-mode.ts does for the fight board.
 */
interface StoryMapState {
  /** The player's campaign whose map is open, or null when closed. */
  campaignId: string | null;
  /** #1906: the hero whose places the open map shows; null for the server's default. */
  characterId: string | null;
  /** The text a "Travel here" asked for; the composer bridge stages it once. */
  travel: { id: number; text: string } | null;
}

let state: StoryMapState = { campaignId: null, characterId: null, travel: null };
let trigger: HTMLElement | null = null;
const listeners = new Set<() => void>();

const set = (next: Partial<StoryMapState>): void => {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Opens the map; `from` gets focus back on close (design §9: Escape returns to the plaque). */
export function openStoryMap(
  campaignId: string,
  from?: HTMLElement | null,
  characterId: string | null = null,
): void {
  trigger = from ?? null;
  set({ campaignId, characterId });
}

export function closeStoryMap(): void {
  if (state.campaignId === null) return;
  set({ campaignId: null, characterId: null });
  const target = trigger;
  trigger = null;
  if (!target) return;
  target.focus();
  // On a phone the plaque is hidden while the map is open (#2137), and a hidden control takes no
  // focus. Ask again after the map has left the page.
  if (document.activeElement !== target) requestAnimationFrame(() => target.focus());
}

/**
 * #1884: the campaign whose map this game session has (GameMainContent sets it), so the left
 * rail can offer the map without a new prop through GameLayout. Null for a campaign with no
 * map and outside a game.
 */
let sessionCampaignId: string | null = null;
/** #1906: the hero of this game session, so the rail asks for that hero's places. */
let sessionCharacterId: string | null = null;

export function setSessionStoryMapCampaign(
  campaignId: string | null,
  characterId: string | null = null,
): void {
  const hero = campaignId ? characterId : null;
  if (sessionCampaignId === campaignId && sessionCharacterId === hero) return;
  sessionCampaignId = campaignId;
  sessionCharacterId = hero;
  listeners.forEach((listener) => listener());
}

export function useSessionStoryMapCharacter(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => sessionCharacterId,
    () => null,
  );
}

export function useSessionStoryMapCampaign(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => sessionCampaignId,
    () => null,
  );
}

/** Asks the composer to send "I travel to <place>." (#2179). */
export function requestTravel(placeName: string): void {
  set({ travel: { id: (state.travel?.id ?? 0) + 1, text: `I travel to ${placeName}.` } });
}

export function useOpenStoryMapCampaign(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => state.campaignId,
    () => null,
  );
}

export function useOpenStoryMapCharacter(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => state.characterId,
    () => null,
  );
}

function useTravelRequest(): StoryMapState['travel'] {
  return useSyncExternalStore(
    subscribe,
    () => state.travel,
    () => null,
  );
}

/**
 * Rendered inside the ComposerDraftProvider: hands a travel request to the composer, which
 * sends it (ChatInput, #2179). `closeMap` is set where the map covers the story (the phone
 * sheet), so the player sees the turn.
 */
export function StoryMapTravelBridge({ closeMap = false }: { closeMap?: boolean }): null {
  const travel = useTravelRequest();
  const stage = useStageComposerDraft();
  useEffect(() => {
    if (!travel || !stage) return;
    stage(travel.text, true);
    set({ travel: null });
    if (closeMap) closeStoryMap();
  }, [travel, stage, closeMap]);
  return null;
}

/** Tests only: back to closed with no request. */
export function resetStoryMapState(): void {
  trigger = null;
  state = { campaignId: null, characterId: null, travel: null };
  sessionCampaignId = null;
  sessionCharacterId = null;
  listeners.forEach((listener) => listener());
}
