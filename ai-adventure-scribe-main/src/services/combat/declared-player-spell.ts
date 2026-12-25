import { playerCombatSpellLabel, resolvePlayerCombatSpell } from './player-combat-spell';

/**
 * The spell the player's own message declared, read from the tag the character sheet's Cast
 * button writes: `I cast Burning Hands [spell_id=burning-hands, spell_level=level 1].`
 *
 * Only the tag counts. Free text ("I hurl fire at him") is the DM's to interpret; the tag is the
 * player pressing a button that names exactly one spell, and that declaration has to end in an
 * engine line whatever the DM does with it (#2304).
 */
export function declaredSheetSpell(
  message: string | null | undefined,
): { spellId: string; spellName: string; slotLevel: number | null } | null {
  if (!message) return null;
  const tagged = /\bI cast (.+?)\s*\[spell_id=([^,\]]+)(?:,\s*spell_level=([^\]]+))?/i.exec(
    message,
  );
  if (!tagged) return null;
  const [, name, taggedId, levelText] = tagged;
  // A stored name with spaces ("Create or Destroy Water") is an id too (#2291).
  const spellId = taggedId.trim();
  const level = /level\s+(\d+)/i.exec(levelText ?? '');
  return {
    spellId,
    spellName: playerCombatSpellLabel(spellId, name.trim()),
    // The slot the sheet declared: the spell's own level (`spell_level=level 1`), which is
    // the slot a DM declaration of the same cast carries. A cantrip spends no slot, and a
    // tag with no readable level declares none — the engine's missing-slot refusal is then
    // the honest outcome, exactly as for a DM declaration that omitted it (#1058).
    slotLevel: level ? Number(level[1]) : null,
  };
}

/**
 * The player's own words without the sheet's tag: `I cast Chill Touch.`. The tag is for the
 * engine and stays in the stored and sent message; the bubble the player reads drops it (#2343 A2).
 */
export const withoutSpellCastTag = (message: string): string =>
  message.replace(/\s*\[spell_id=[^\]]*\]/g, '');

/**
 * One spell's identity across the spellings the DM, the sheet, and the engine use: the scoped
 * catalog id when it is a combat spell, else the same slug rule the server's
 * `resolveCatalogSpell` applies (`chill_touch`, `Chill Touch`, and `chill-touch` are one spell).
 */
export function spellIdentity(spell: string | null | undefined): string {
  const raw = (spell ?? '').trim();
  const scoped = resolvePlayerCombatSpell(raw, raw);
  if (scoped) return scoped.id;
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const isSameSpell = (
  left: string | null | undefined,
  right: string | null | undefined,
): boolean => !!spellIdentity(left) && spellIdentity(left) === spellIdentity(right);
