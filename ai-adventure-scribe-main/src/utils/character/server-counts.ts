import type { CharacterResources } from '@/types/combat';

type Count = { currentUses?: number; maxUses?: number } | undefined;

/** A mark among the tracked uses: the counts on this hero are the server's. */
export const SERVER_COUNTS = 'server_counts';

/** The sheet's resource name, and the key the server counts it under. */
const RESOURCE_KEYS = [
  ['rages', 'rage'],
  ['actionSurge', 'action_surge'],
  ['secondWind', 'second_wind'],
  ['kiPoints', 'ki'],
  ['sorceryPoints', 'sorcery_points'],
  ['bardic_inspiration', 'bardic_inspiration'],
  ['channelDivinity', 'channel_divinity'],
  ['layOnHands', 'lay_on_hands'],
  ['divineSense', 'divine_sense'],
] as const;

/**
 * #2261: each count is the server's. A pool the server does not count is left out: the level table
 * said "full" for a hero who had spent it.
 */
export function withServerCounts(
  resources: CharacterResources,
  countOf: (key: string) => Count,
): CharacterResources {
  const counted: CharacterResources = { ...resources };
  for (const [name, key] of RESOURCE_KEYS) {
    const count = countOf(key);
    delete counted[name];
    if (count?.currentUses !== undefined && count.maxUses !== undefined) {
      counted[name] = { current: count.currentUses, max: count.maxUses };
    }
  }
  return counted;
}
