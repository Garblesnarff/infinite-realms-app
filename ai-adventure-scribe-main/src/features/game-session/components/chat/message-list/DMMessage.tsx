/* eslint-disable import/order */
import React, { useMemo, useEffect, useRef } from 'react';

import { formatNarrative } from './formatNarrative';
import { prepareChatDisplayText } from './prepare-chat-display-text';
import { MessageAssetDisplay } from './MessageAssetDisplay';
import { NpcRollSummary } from './NpcRollSummary';
import { SceneImageBand } from './SceneImageBand';
import { MessageVoicePlayer } from './MessageVoicePlayer';
import { NarrationSpeedControl } from './NarrationSpeedControl';
import { CombatRoundDivider } from './CombatRoundDivider';
import { HandoutCard } from '../../handouts/HandoutCard';
import { EngineLine } from './EngineLine';
import { parseEngineLine, type EngineRosterRow } from './engine-line-model';
import { EngineResultWithSeal } from '../../game/EngineResultWithSeal';
import { STORY_CLOCK_HELP } from '../../game/game-content/story-clock-help';
import { useShowTargetNumbers } from '../../../hooks/use-show-target-numbers';
import { useShowNPCRolls } from '@/features/settings/useShowNPCRolls';
import { slugForLookup } from '../../../../../../shared/slug-for-lookup';
import type { PictureTrouble } from '@/services/picture-request';
import type { ChatMessage } from '@/types/game';

import { Button } from '@/components/ui/button';
import { useCampaignAssetsContext } from '@/contexts/CampaignAssetsContext';
import { useOptionalCombat } from '@/contexts/CombatContext';
import { useSceneBackground, type AssetType } from '@/contexts/SceneBackgroundContext';
import { sceneCandidateTags } from './scene-place';
import {
  useSessionStoryMapCampaign,
  useSessionStoryMapCharacter,
} from '../../story-map/story-map-state';
import { useStoryMap } from '../../story-map/useStoryMap';
import { cn } from '@/lib/utils';
import { isEngineResultCard } from '@/services/combat/engine-result-card';
import { combatEngineBlocksFromContext, engineBlockDividerKey } from '@/utils/combat-engine-blocks';
import { resolveNarrationSegments } from '@/utils/narration-segments';

const NO_REFUSED_PAYMENTS: ChatMessage[] = [];

interface DMMessageProps {
  message: ChatMessage;
  messageId: string;
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
  displayContent: string;
  isExpanded: boolean;
  onToggleExpanded: () => void;
  imageUrl?: string;
  isGeneratingImage: boolean;
  imageError?: PictureTrouble;
  onGenerateImage: () => void;
  /** The divider key of the last engine block printed before this message (#2417). */
  previousEngineKey?: string;
  /**
   * The latest DM message actually rendered (#1026): the scene band's fallback
   * shows the current place above this reply. False for every other DM message,
   * even one that is last in its group — in an alternating transcript each DM
   * reply is the sole message of its group, so isLastInGroup cannot gate it.
   */
  isLatestDmMessage?: boolean;
  /** Payments the server refused in this reply's turn, shown above the prose (#2136). */
  refusedPayments?: ChatMessage[];
}

/**
 * DMMessage Component
 * Renders DM-specific message bubbles with navy styling (#88)
 * Integrates voice controls, image generation, and action options
 */
/**
 * The scene art a DM message shows above its text: the first tagged place, then the first tagged
 * scene that has an image. Null when the message names no image.
 */
function pickSceneArt(
  assetTags: Array<{ type: string; key: string }>,
  getAsset: (type: string, key: string) => { name: string; imageUrl: string | null } | null,
): { url: string; caption: string } | null {
  for (const type of ['location', 'scene']) {
    for (const tag of assetTags) {
      if (tag.type !== type) continue;
      const asset = getAsset(tag.type, tag.key);
      if (asset?.imageUrl) return { url: asset.imageUrl, caption: asset.name };
    }
  }
  return null;
}

export const DMMessage: React.FC<DMMessageProps> = React.memo(
  ({
    message,
    messageId,
    isFirstInGroup,
    isLastInGroup,
    displayContent,
    isExpanded,
    onToggleExpanded,
    imageUrl,
    isGeneratingImage,
    imageError,
    onGenerateImage,
    previousEngineKey,
    isLatestDmMessage = false,
    refusedPayments = NO_REFUSED_PAYMENTS,
  }) => {
    const { showTargetNumbers } = useShowTargetNumbers();
    const showNPCRolls = useShowNPCRolls();
    // The live encounter roster names slugs and says which side an actor is on (#87).
    const participants = useOptionalCombat()?.state?.activeEncounter?.participants;
    const roster = useMemo<EngineRosterRow[]>(
      () =>
        (participants ?? []).map((participant) => ({
          id: participant.id,
          name: participant.name,
          displayName: participant.displayName,
          participantType: participant.participantType,
          maxHitPoints: participant.maxHitPoints,
        })),
      [participants],
    );
    // Get campaign assets for displaying entity images
    const { getAsset, assets } = useCampaignAssetsContext();
    const { setSceneBackground, lastSceneArtUrl, lastSceneArtName } = useSceneBackground();
    const hasSetBackgroundRef = useRef(false);
    // #2135: the art this reply showed while it was the newest, so an older reply keeps it.
    const keptArtRef = useRef<{ url: string; caption: string } | null>(null);
    // The generated image URL that failed to load, so the Illustrate control comes back.
    const [brokenImageUrl, setBrokenImageUrl] = React.useState<string | null>(null);

    /**
     * ⚡ Bolt: Consolidate content processing into a single memoized block.
     * This avoids redundant regex execution and multiple memoization overheads.
     */
    const processed = useMemo(() => {
      // 1-2. Strip roll requests, visual prompts and asset tags; split off engine lines
      const { text, engineLines, assetTags } = prepareChatDisplayText(displayContent);
      const combatEngineBlocks = combatEngineBlocksFromContext(message.context);

      // 3. Format narrative structure (markdown-like emphasis, etc)
      const narrative = formatNarrative(text);

      return {
        ...narrative,
        assetTags,
        cleanContent: text,
        engineLines: combatEngineBlocks.length ? [] : engineLines,
        combatEngineBlocks,
      };
    }, [displayContent, message.context]);

    const {
      content,
      charCount,
      paragraphCount,
      assetTags,
      cleanContent,
      engineLines,
      combatEngineBlocks,
    } = processed;

    const locations = useMemo(() => assets.filter((asset) => asset.type === 'location'), [assets]);

    // #1953 item 4: the story map knows where this session's hero is (#1742, #1906). Only the
    // newest DM message asks for it. Outside a game session there is no map campaign, and the
    // band works as it did before the map.
    const mapCampaignId = useSessionStoryMapCampaign();
    const mapCharacterId = useSessionStoryMapCharacter();
    const storyMap = useStoryMap(isLatestDmMessage ? mapCampaignId : null, mapCharacterId);
    const mapPlaceName = isLatestDmMessage ? (storyMap.view?.current?.name ?? null) : null;
    const inMapSession = mapCampaignId !== null;
    // #2135: until the session's map answers, nothing is set or cleared.
    const mapPending = isLatestDmMessage && inMapSession && storyMap.status === 'loading';
    const mapPlaceTag = useMemo(() => {
      // The same name only: "The Heartwood" is not the art of "The Heartwood Basin" (#2135).
      const slug = mapPlaceName ? slugForLookup(mapPlaceName) : null;
      const place = slug ? locations.find((entry) => slugForLookup(entry.name) === slug) : null;
      return place ? [{ type: 'location', key: place.key }] : [];
    }, [mapPlaceName, locations]);

    // Shared candidate list for both the scene band and the background effect,
    // so the two cannot drift: explicit tags, then the official context
    // location, then a place named in the prose. The band puts the story map's
    // current place ahead of the last two for the newest message (below).
    const candidateTags = useMemo(
      () => sceneCandidateTags(assetTags, cleanContent, message.context?.location, locations),
      [assetTags, cleanContent, message.context?.location, locations],
    );

    // #2135: in a game session only the art of the hero's known place is scene art. A tag or a
    // prose mention of another place (asset-processor tags every name) does not show, and no art
    // shows when the place is not known or has none.
    const backgroundTags = useMemo(() => {
      if (!inMapSession) return candidateTags;
      const others = candidateTags.filter((tag) => tag.type !== 'location' && tag.type !== 'scene');
      return [...mapPlaceTag, ...others];
    }, [inMapSession, mapPlaceTag, candidateTags]);

    // Generated art on the last message of a group comes first. Then, in a game session, the
    // newest reply takes the hero's place and an older reply keeps what it showed while newest.
    // Without a session: the place or scene the DM tagged, then for the latest DM message the
    // last location-or-scene image the background effect set (#1026).
    let sceneArt: { url: string; caption: string } | null = null;
    if (inMapSession) {
      if (isLatestDmMessage && !mapPending) {
        keptArtRef.current = pickSceneArt(mapPlaceTag, getAsset);
      }
      sceneArt = keptArtRef.current;
    } else {
      sceneArt =
        pickSceneArt(candidateTags, getAsset) ??
        (isLatestDmMessage && lastSceneArtUrl
          ? { url: lastSceneArtUrl, caption: lastSceneArtName ?? 'Scene' }
          : null);
    }
    if (isLastInGroup && imageUrl) sceneArt = { url: imageUrl, caption: 'Scene' };

    // #1062: the server-attached tracker line, rendered from envelope
    // state — never from the DM's prose, which is where the bracket-line
    // leak came from. Shape-checked at render: a malformed context entry
    // drops out rather than printing a half line.
    const storyTrackers = useMemo(() => {
      const raw = message.context?.storyTrackers;
      if (!Array.isArray(raw)) return [];
      return raw.filter(
        (entry): entry is { name: string; value: number; limit: number } =>
          !!entry &&
          typeof entry === 'object' &&
          typeof (entry as { name?: unknown }).name === 'string' &&
          (entry as { name: string }).name.trim().length > 0 &&
          Number.isFinite((entry as { value?: unknown }).value) &&
          Number.isFinite((entry as { limit?: unknown }).limit) &&
          (entry as { limit: number }).limit > 0,
      );
    }, [message.context]);
    const storyClockLine = storyTrackers
      .map((tracker) => `${tracker.name} Clock: ${tracker.value}/${tracker.limit}`)
      .join(' · ');

    // Set scene background based on referenced assets (priority: location > scene > monster > npc)
    useEffect(() => {
      // Only the last message in a group sets the background. In a game session only the
      // newest reply does, and it may change it as the hero moves (#2135). Elsewhere each
      // message sets it once.
      if (!isLastInGroup) return;
      if (inMapSession) {
        if (!isLatestDmMessage || mapPending) return;
      } else if (hasSetBackgroundRef.current || backgroundTags.length === 0) {
        // A place with no chunk adds no candidate, so the previous image stays up.
        return;
      }

      // Priority order for background images
      const priorityOrder: AssetType[] = [
        'location',
        'scene',
        'monster',
        'npc',
        'item',
        'character',
      ];

      // Find the highest priority asset with an image
      let bestAsset = null;
      let bestPriority = Infinity;

      for (const tag of backgroundTags) {
        const asset = getAsset(tag.type, tag.key);
        if (asset?.imageUrl) {
          const priority = priorityOrder.indexOf(tag.type as AssetType);
          if (priority !== -1 && priority < bestPriority) {
            bestAsset = asset;
            bestPriority = priority;
          }
        }
      }

      if (bestAsset) {
        setSceneBackground(bestAsset.imageUrl, bestAsset.name, bestAsset.type as AssetType);
        hasSetBackgroundRef.current = true;
      } else if (inMapSession) {
        // Another place's picture must not stay.
        setSceneBackground(null, null, null);
      }
    }, [
      backgroundTags,
      getAsset,
      setSceneBackground,
      isLastInGroup,
      isLatestDmMessage,
      inMapSession,
      mapPending,
    ]);

    // The refusal takes the scroll mark from the prose, so the newest reply opens on it.
    const refusals =
      refusedPayments.length > 0 ? (
        <div
          data-latest-reply={isLatestDmMessage || undefined}
          data-testid="refused-payment"
          className="mb-2"
        >
          {refusedPayments.map((refusal) => (
            <EngineLine key={refusal.id ?? refusal.text} model={parseEngineLine(refusal.text)} />
          ))}
        </div>
      ) : null;

    // Don't render if content is empty after removing roll requests — unless the
    // engine still has a fact to show as a chip.
    if (
      (!cleanContent || cleanContent.length === 0 || !content) &&
      engineLines.length === 0 &&
      combatEngineBlocks.length === 0
    ) {
      return refusals;
    }
    const exceedsClampThreshold = charCount > 800 || paragraphCount > 4;
    // #2132: the newest reply is never folded; it folds once a newer one arrives.
    const canClamp = exceedsClampThreshold && !isLatestDmMessage;
    const shouldClamp = canClamp && !isExpanded;

    // #88: narration uses the ir-narr token (EB Garamond, italic per ticket 3).
    // `dm-narrative` stays alongside it: the #464 display path (FallenStoryLog's
    // chat-display test) selects on it, and inside `.ir-app` the two-class
    // `.ir-app .ir-narr` selector outranks the single-class `.dm-narrative`
    // (Inter) rule, so EB Garamond still governs in the app.
    // The bubble caps width at 72ch, so the old lg:78ch narrative cap is dead.
    const narrativeClass = cn(
      'dm-narrative ir-narr ir-ink-reveal ir-drop-cap [body.ir-table-look_&]:!text-[#2a1a0c] text-[16px] md:text-[17px] leading-[1.65] text-foreground hyphens-auto',
      'selection:bg-infinite-purple/20 selection:text-white break-words',
      shouldClamp && 'max-h-[22rem] overflow-hidden clamp-fade',
    );

    // The mood word is data for developers, not for players (#2256): it renders in dev builds only.
    const emotionLabel = import.meta.env.DEV ? message.context?.emotion : undefined;
    const hasContextMetadata = Boolean(emotionLabel || message.context?.location);
    const timestamp = message.timestamp
      ? new Date(message.timestamp).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZoneName: 'short',
        })
      : '';

    return (
      <div className="w-full">
        {combatEngineBlocks.map((block, blockIndex) => {
          const cards = Array.isArray(block.cards) ? block.cards.filter(isEngineResultCard) : [];
          // A line a card stands for is not printed twice; any other line keeps its row.
          const chipLines = block.lines.filter(
            (line) =>
              !cards.some((card) => line.includes(card.line) || card.covers?.includes(line)),
          );
          const key = engineBlockDividerKey(block);
          const previousKey = combatEngineBlocks
            .slice(0, blockIndex)
            .reduce<
              string | undefined
            >((last, earlier) => engineBlockDividerKey(earlier) ?? last, previousEngineKey);
          return (
            <section
              key={`combat-engine-${block.sequence}`}
              aria-label={`Combat engine round ${block.round}`}
              data-testid="combat-engine-block"
            >
              {block.actor && key !== previousKey && (
                <CombatRoundDivider round={block.round} actor={block.actor} />
              )}
              {cards.map((card, index) => (
                <EngineResultWithSeal
                  key={`${block.sequence}-card-${index}-${card.line}`}
                  card={card}
                  showTargetNumbers={showTargetNumbers}
                />
              ))}
              {chipLines.map((line, index) => (
                <EngineLine
                  key={`${block.sequence}-${index}-${line}`}
                  model={parseEngineLine(line, { side: block.source, roster })}
                  showLabel={cards.length === 0 && index === 0}
                />
              ))}
            </section>
          );
        })}
        {engineLines.map((line, index) => (
          <EngineLine
            key={line}
            model={parseEngineLine(line, { roster })}
            showLabel={index === 0}
          />
        ))}
        {/* #88: the label sits directly above the bubble, first in group only,
            so consecutive DM messages don't repeat it. */}
        {/* #88 label at the #228 12px floor (text-xs), not the ticket's 11px:
            the guard forbids sub-12px classes on the game screen. */}
        {isFirstInGroup && (
          <abbr
            title="Dungeon Master"
            className="mb-1 text-xs font-semibold uppercase tracking-[.1em] text-infinite-gold [body.ir-table-look_&]:!text-[#2a1a0c]"
          >
            DM
          </abbr>
        )}
        {sceneArt && (
          <SceneImageBand
            key={sceneArt.url}
            url={sceneArt.url}
            caption={sceneArt.caption}
            onFailed={() => setBrokenImageUrl(sceneArt.url)}
          />
        )}
        {refusals}
        <article
          aria-label="Dungeon Master message"
          data-latest-reply={(isLatestDmMessage && !refusals) || undefined}
          className={cn(
            'ir-parchment message-bubble dm-bubble relative overflow-hidden rounded-2xl rounded-tl-[4px] border border-white/10 bg-infinite-dark-lighter',
            'px-[18px] py-3.5 max-w-[72ch] transition-all duration-300',
          )}
        >
          {message.context?.previouslyOn && (
            <div className="text-xs text-amber-500/70 [body.ir-table-look_&]:!text-[#2a1a0c] font-semibold uppercase tracking-widest mb-2 pb-2 border-b border-amber-500/20">
              ◆ Previously on your adventure...
            </div>
          )}
          {content ? <div className={narrativeClass}>{content}</div> : null}

          {showNPCRolls && <NpcRollSummary rolls={message.context?.npcRollResults} />}

          {storyTrackers.length > 0 && (
            <div
              data-testid="story-tracker-line"
              className="mt-3 text-sm text-white/70 [body.ir-table-look_&]:!text-[#2a1a0c]"
              role="note"
              title={STORY_CLOCK_HELP}
              aria-label={`Story clock. ${storyClockLine}`}
            >
              {storyClockLine}
            </div>
          )}
          {/* #2136: a phone has no tooltip. One time, on the newest reply. */}
          {storyTrackers.length > 0 && isLatestDmMessage && (
            <p
              aria-hidden="true"
              className="mt-1 text-sm text-white/70 [body.ir-table-look_&]:!text-[#2a1a0c]"
            >
              {STORY_CLOCK_HELP}
            </p>
          )}

          {canClamp && (
            <div className="mt-4 flex justify-end">
              <Button
                size="sm"
                variant="ghost"
                className="text-xs font-semibold uppercase tracking-wider text-white/70 hover:text-white [body.ir-table-look_&]:!text-[#2a1a0c]"
                onClick={onToggleExpanded}
              >
                {isExpanded ? 'Show less' : 'Read more'}
              </Button>
            </div>
          )}

          {/* Campaign asset tiles (the scene art is shown above the story text) */}
          {/* Places and scenes are shown by the band above the text, so they are not repeated here. */}
          <MessageAssetDisplay
            assetTags={assetTags.filter((tag) => tag.type !== 'location' && tag.type !== 'scene')}
            getAsset={getAsset}
            className="mt-4"
          />

          {Array.isArray(message.context?.handouts) && message.context.handouts.length > 0 && (
            <div className="mt-4 space-y-3">
              {message.context.handouts.map((entry) => (
                <HandoutCard key={entry.id} entry={entry} />
              ))}
            </div>
          )}

          {isFirstInGroup && hasContextMetadata && (
            <div className="mt-5 border-t border-white/10 pt-4 text-sm text-white/70 space-y-2 [body.ir-table-look_&]:!text-[#2a1a0c]">
              {emotionLabel && (
                <div className="flex items-center gap-2">
                  <span role="img" aria-label="mood" className="text-lg leading-none">
                    🎭
                  </span>
                  <span>{emotionLabel}</span>
                </div>
              )}
              {message.context?.location && (
                <div className="flex items-center gap-2">
                  <span role="img" aria-label="location" className="text-lg leading-none">
                    📍
                  </span>
                  <span>{message.context.location}</span>
                </div>
              )}
            </div>
          )}
        </article>

        {/* Timestamp & voice controls */}
        <div className="mt-3 flex flex-col items-end gap-2 pr-1">
          <div className="flex items-center justify-end gap-2">
            <NarrationSpeedControl />
            <MessageVoicePlayer
              messageId={messageId}
              messageText={displayContent}
              narrationSegments={resolveNarrationSegments(
                message as unknown as Parameters<typeof resolveNarrationSegments>[0],
              )}
            />
          </div>

          {isLastInGroup && (!imageUrl || brokenImageUrl === imageUrl) && (
            <div aria-live="polite">
              {(!imageError || imageError.canRetry || isGeneratingImage) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ir-hit-slop px-3 text-xs text-white/70 hover:text-white [body.ir-table-look_&]:!text-[#2a1a0c]"
                  onClick={onGenerateImage}
                  disabled={isGeneratingImage}
                >
                  {isGeneratingImage
                    ? 'Illustrating…'
                    : imageError
                      ? 'Couldn’t illustrate · Retry'
                      : 'Illustrate this scene'}
                </Button>
              )}
              {imageError && !isGeneratingImage && (
                <p className="px-3 pt-1 text-xs text-white/60 [body.ir-table-look_&]:!text-[#2a1a0c]">
                  {imageError.text}
                </p>
              )}
            </div>
          )}

          {isLastInGroup && timestamp && (
            <div className="ir-text-min uppercase tracking-[0.35em] text-white/60 [body.ir-table-look_&]:!text-[#2a1a0c]">
              {timestamp}
            </div>
          )}
        </div>
      </div>
    );
  },
);
