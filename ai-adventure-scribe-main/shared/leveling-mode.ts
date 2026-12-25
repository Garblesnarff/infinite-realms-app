/**
 * #2232: whether a campaign gives levels at milestones instead of for XP. The value is
 * `campaigns.rules_config.levelingMode`, which Settings writes. No value means XP.
 */
export function isMilestoneCampaign(rulesConfig: unknown): boolean {
  return (
    (rulesConfig as { levelingMode?: unknown } | null | undefined)?.levelingMode === 'milestone'
  );
}
