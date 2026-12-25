/**
 * MessageAssetDisplay Component
 *
 * Displays campaign assets (character portraits, NPC images, locations, etc.)
 * that are referenced in an AI message. Shows as a horizontal gallery
 * below the message content with click-to-expand functionality.
 */

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import React from 'react';

import { AssetCard, getAssetIcon, getAssetGradient } from './MessageAssetCards';

import type { AssetTag } from '../../../utils/parse-asset-tags';
import type { CampaignAsset } from '@/hooks/use-campaign-assets';

import { Z_INDEX } from '@/constants/z-index';
import { cn } from '@/lib/utils';
import { deriveAssetDisplayName } from '@/utils/normalize-asset-tags';

interface MessageAssetDisplayProps {
  /** Asset tags parsed from the message */
  assetTags: AssetTag[];
  /** Function to look up asset by type and key */
  getAsset: (type: string, key: string) => CampaignAsset | null;
  /** Optional className */
  className?: string;
}

const CARD_TYPES = new Set(['character', 'npc', 'monster', 'item', 'faction']);

/** One creature can be in a campaign's art under two of these: a portrait and a fight token. */
const CREATURE_TYPES: ReadonlySet<string> = new Set(['character', 'npc', 'monster']);

/** #2178: one card for each creature, the first tag's, unless only a later tag has art. */
function oneCardPerCreature(assets: CampaignAsset[]): CampaignAsset[] {
  const cards: CampaignAsset[] = [];
  for (const asset of assets) {
    const shown = CREATURE_TYPES.has(asset.type)
      ? cards.findIndex((card) => CREATURE_TYPES.has(card.type) && card.key === asset.key)
      : -1;
    if (shown === -1) cards.push(asset);
    else if (!cards[shown]?.imageUrl && asset.imageUrl) cards[shown] = asset;
  }
  return cards;
}

/**
 * MessageAssetDisplay Component
 */
export const MessageAssetDisplay: React.FC<MessageAssetDisplayProps> = ({
  assetTags,
  getAsset,
  className,
}) => {
  const [expandedAsset, setExpandedAsset] = React.useState<CampaignAsset | null>(null);

  // Resolve asset tags by exact type and key. Someone or something with no match, or no art,
  // gets a card with no picture, never another entity's (#2135). Places are the band's job.
  const resolvedAssets = React.useMemo(() => {
    const assets: CampaignAsset[] = [];

    for (const tag of assetTags) {
      const asset = getAsset(tag.type, tag.key);
      if (asset?.imageUrl) {
        assets.push(asset);
      } else if (CARD_TYPES.has(tag.type)) {
        assets.push({
          type: tag.type as CampaignAsset['type'],
          key: tag.key,
          name: asset?.name ?? deriveAssetDisplayName(tag.key),
          imageUrl: null,
        });
      }
    }

    return oneCardPerCreature(assets);
  }, [assetTags, getAsset]);

  // Nothing to show: nothing was tagged.
  const hasAssets = resolvedAssets.length > 0;
  if (!hasAssets) {
    return null;
  }

  return (
    <>
      <div className={cn('flex flex-wrap gap-3 mt-4', className)}>
        {/* Campaign assets */}
        {resolvedAssets.map((asset) => (
          <AssetCard
            key={`${asset.type}:${asset.key}`}
            asset={asset}
            onClick={asset.imageUrl ? () => setExpandedAsset(asset) : undefined}
          />
        ))}
      </div>

      {/* Expanded asset view modal - uses high z-index to appear above all game UI */}
      <DialogPrimitive.Root
        open={!!expandedAsset}
        onOpenChange={(open) => !open && setExpandedAsset(null)}
      >
        <DialogPrimitive.Portal>
          {/* Overlay with very high z-index */}
          <DialogPrimitive.Overlay
            className="fixed inset-0 bg-black/90 backdrop-blur-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
            style={{ zIndex: Z_INDEX.IMAGE_LIGHTBOX_BACKDROP }}
          />
          {/* Content with very high z-index */}
          <DialogPrimitive.Content
            className="fixed left-[50%] top-[50%] -translate-x-1/2 -translate-y-1/2 max-w-2xl w-[95vw] p-0 overflow-hidden bg-black/95 border border-white/10 rounded-lg shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-infinite-gold focus-visible:ring-offset-2 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
            style={{ zIndex: Z_INDEX.IMAGE_LIGHTBOX }}
          >
            {/* Screen reader accessible title */}
            <DialogPrimitive.Title className="sr-only">
              {expandedAsset?.name || 'Asset'} preview
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Enlarged view of the {expandedAsset?.type} asset.
            </DialogPrimitive.Description>
            {expandedAsset && (
              <div className="relative">
                {/* Close button */}
                <DialogPrimitive.Close
                  className="ir-hit-slop absolute top-3 right-3 p-2 rounded-full bg-black/50 text-white/80 hover:text-white hover:bg-black/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-infinite-gold"
                  style={{ zIndex: Z_INDEX.POPOVER }}
                  aria-label={`Close ${expandedAsset.name} preview`}
                  title={`Close ${expandedAsset.name} preview`}
                >
                  <X className="h-5 w-5" />
                </DialogPrimitive.Close>

                {/* Full-size image */}
                <div className="relative aspect-square md:aspect-[4/3] w-full">
                  <img
                    src={expandedAsset.imageUrl || ''}
                    alt={expandedAsset.name}
                    className="w-full h-full object-contain"
                  />
                </div>

                {/* Asset info */}
                <div
                  className={cn(
                    'p-4 bg-gradient-to-t border-t',
                    getAssetGradient(expandedAsset.type),
                  )}
                >
                  <h3 className="text-lg font-semibold text-white">{expandedAsset.name}</h3>
                  <div className="flex items-center gap-2 mt-1">
                    {getAssetIcon(expandedAsset.type)}
                    <span className="text-sm text-white/70 uppercase tracking-wider">
                      {expandedAsset.type}
                    </span>
                  </div>
                  {expandedAsset.description && (
                    <p className="mt-2 text-sm text-white/60">{expandedAsset.description}</p>
                  )}
                </div>
              </div>
            )}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
};

export default MessageAssetDisplay;
