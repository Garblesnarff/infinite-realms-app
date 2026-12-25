/**
 * What a new hero of the wizard sends to the server, beside the columns of
 * `transformCharacterForStorage`. The save and the check for a changed hero (#2327) both read it.
 */
import type { Character } from '@/types/character';

import {
  GAMING_KIT_ITEM_NAMES,
  resolveGamingKit,
} from '@/components/character-creation/steps/equipment-selection/starting-equipment';
import { transformCharacterForStorage } from '@/types/character';
import {
  transformAbilityScoresForStorage,
  transformEquipmentForStorage,
  transformMulticlassingForStorage,
} from '@/utils/characterTransformations';
import { applyRacialBonusesToAbilityScores } from '@/utils/racialAbilityBonuses';

/** The server puts the real id in. */
const NO_ID = '00000000-0000-0000-0000-000000000000';

/**
 * #2710: Maps the wizard's equipment (string[]) to inventory form.
 * The wizard writes equipment as string[]; the save path expects inventory.
 * The return type is the sheet's inventory type: the passthrough branch hands
 * back sheet-loaded items, which carry itemName (#205) — a narrower declared
 * type would erase that field and risk reintroducing the UUID-into-item_name
 * corruption this function feeds.
 */
export const mapWizardEquipmentToInventory = (
  character: Character,
): NonNullable<Character['inventory']> => {
  const inventory: NonNullable<Character['inventory']> = character.inventory?.length
    ? character.inventory
    : (character.equipment || []).map((name) => ({
        itemId: name,
        itemType: 'equipment',
        quantity: 1,
        equipped: false,
      }));
  if (character.id) return inventory;
  const gamingItem = resolveGamingKit(character.toolProficiencies);
  if (!gamingItem) return inventory;

  // #1402: a chosen gaming set replaces the background's default kit rather
  // than being appended alongside it. Drop any non-chosen gaming-kit item, then
  // ensure the chosen one is present.
  const chosenLower = gamingItem.toLowerCase();
  const filtered = inventory.filter((item) => {
    const name = item.itemName ?? item.itemId;
    if (!(GAMING_KIT_ITEM_NAMES as readonly string[]).includes(name)) return true;
    return name.toLowerCase() === chosenLower;
  });
  if (filtered.some((item) => (item.itemName ?? item.itemId).toLowerCase() === chosenLower)) {
    return filtered;
  }
  return [...filtered, { itemId: gamingItem, itemType: 'equipment', quantity: 1, equipped: false }];
};

/** The final scores, and the stats and the equipment of the create body. */
export function newHeroInputs(character: Character): {
  abilityScores: NonNullable<Character['abilityScores']>;
  stats: Record<string, number>;
  equipment: ReturnType<typeof transformEquipmentForStorage> | undefined;
} {
  // The wizard holds base scores. Store final scores (racial bonus applied once, here)
  // so saves derive from what is persisted and reads never re-add the bonus.
  // #620: HP and AC are server-computed from these scores, the class and
  // the equipment; the client sends inputs only.
  const abilityScores = applyRacialBonusesToAbilityScores(
    character.abilityScores!,
    character.race || null,
    character.subrace || null,
    character.racialAbilityChoices,
  );
  const { strength, dexterity, constitution, intelligence, wisdom, charisma } =
    transformAbilityScoresForStorage(abilityScores, NO_ID);
  // #2710: map wizard equipment (string[]) to inventory form.
  const inventory = mapWizardEquipmentToInventory(character);
  return {
    abilityScores,
    stats: { strength, dexterity, constitution, intelligence, wisdom, charisma },
    equipment: inventory.length
      ? transformEquipmentForStorage({ ...character, inventory }, NO_ID)
      : undefined,
  };
}

/**
 * #2327: everything that the server would store of this new hero, as one text. The draft's own shape
 * is not in it, so a reload changes nothing here.
 */
export function storedHeroText(character: Character): string {
  const { updated_at: _now, ...columns } = transformCharacterForStorage(character);
  const { stats, equipment } = newHeroInputs(character);
  return JSON.stringify({
    ...columns,
    ...transformMulticlassingForStorage(character),
    name: (character.name ?? '').trim(),
    stats,
    equipment,
    preparedSpellIds: character.preparedSpellIds ?? [],
  });
}
