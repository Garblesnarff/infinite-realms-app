import { Check } from 'lucide-react';
import React from 'react';

import { isRangedWeaponName } from '../../../../shared/equipment-weapon-resolver';
import { StepNeeds } from '../wizard/step-needs';

import type { Equipment } from '@/data/equipmentOptions';

import {
  countedNames,
  resolveBackgroundEquipment,
} from '@/components/character-creation/steps/equipment-selection/starting-equipment';
import { StartingGoldOption } from '@/components/character-creation/steps/equipment-selection/StartingGoldOption';
import { Card } from '@/components/ui/card';
import { useCharacter } from '@/contexts/CharacterContext';
import { resolveEquipmentById } from '@/data/equipment';
import { getStartingEquipment, startingGoldByClass, weapons } from '@/data/equipmentOptions';
import { useAutoScroll } from '@/hooks/use-auto-scroll';
import { useToast } from '@/hooks/use-toast';
import { getSubclassArmorProficiencies } from '@/utils/character/subclass-grants';
import { applyRacialBonusesToAbilityScores } from '@/utils/racialAbilityBonuses';

/** SRD 5.1: a cleric takes scale mail or leather armor, and chain mail when he is proficient with it. */
const CLERIC_ARMOR: Equipment[] = ['chain-mail', 'scale-mail', 'leather-armor'].map(
  (id) => resolveEquipmentById(id)!,
);

/**
 * Equipment Selection component for character creation
 * Allows users to select their starting equipment based on class and background
 */
const EquipmentSelection: React.FC = () => {
  const { state, dispatch } = useCharacter();
  const { toast } = useToast();
  const { scrollToNavigation } = useAutoScroll();
  const characterClass = state.character?.class;
  const characterBackground = state.character?.background;
  const backgroundEquipment = characterBackground
    ? resolveBackgroundEquipment(characterBackground, state.character?.toolProficiencies)
    : [];

  // #2710: derive gold state from currency so it survives remount.
  // hasRolledGold is true when currency.gp > 0.
  const rolledGold = state.character?.currency?.gp || 0;
  const hasRolledGold = rolledGold > 0;

  // Get starting equipment options based on character class
  const classEquipment = characterClass ? getStartingEquipment(characterClass.name) : [];
  const isFighter = characterClass?.id === 'fighter';
  const martialWeapons = weapons.filter((weapon) => weapon.weaponType === 'martial');
  const selectedMartial = (state.character?.equipment ?? []).flatMap((name) => {
    const weapon = martialWeapons.find((entry) => entry.name === name);
    return weapon ? [weapon] : [];
  });
  // #2327: a bow as the first pick stands at the end of the package, behind the sword in hand
  // (`fighterPackage`). The two lists still show the picks in the player's order.
  const carried = state.character?.equipment ?? [];
  const [inHand, second] = selectedMartial;
  if (
    second &&
    isRangedWeaponName(second.name) &&
    !isRangedWeaponName(inHand.name) &&
    carried[carried.indexOf(inHand.name) + 1] !== second.name
  ) {
    selectedMartial.reverse();
  }
  const firstWeapon =
    selectedMartial[0] ?? martialWeapons.find((weapon) => weapon.id === 'longsword')!;
  const secondWeapon =
    selectedMartial[1] ?? martialWeapons.find((weapon) => weapon.id === 'greatsword')!;
  const fighterMode =
    selectedMartial.length >= 2 && !state.character?.equipment?.includes('Shield')
      ? 'two'
      : 'shield';
  const fighterPackage = (mode: string, first: string, second: string): Equipment[] => {
    const picked = [first, ...(mode === 'two' ? [second] : [])].map(
      (id) => martialWeapons.find((weapon) => weapon.id === id)!,
    );
    const others = classEquipment.filter(
      (item) => item.id !== 'shield' && item.weaponType !== 'martial',
    );
    const isBow = (weapon: Equipment): boolean => isRangedWeaponName(weapon.name);
    const melee = picked.filter((weapon) => !isBow(weapon));
    const items: Equipment[] = [
      // #2327: the first weapon of the package is the one in hand. That is the martial weapon that
      // the player picked, not a handaxe. A bow stays carried.
      ...(isBow(picked[0])
        ? [...melee, ...others, ...picked.filter(isBow)]
        : [...picked, ...others]),
      ...(mode === 'two' ? [] : classEquipment.filter((item) => item.id === 'shield')),
    ];
    const hasLongbow = first === 'longbow' || (mode === 'two' && second === 'longbow');
    if (hasLongbow && !items.some((item) => item.id === 'arrows-20')) {
      const arrows = resolveEquipmentById('arrows-20');
      if (arrows) items.push(arrows);
    }
    return items;
  };
  // #2373: the Life Domain gives heavy armor. Chain mail slows a hero with Strength below 13, who is
  // not a dwarf, so it is the first offer only when it does not.
  const hero = state.character;
  const wearsHeavy =
    characterClass?.id === 'cleric' && getSubclassArmorProficiencies(hero).includes('Heavy armor');
  const strength = hero?.abilityScores
    ? applyRacialBonusesToAbilityScores(
        hero.abilityScores,
        hero.race ?? null,
        hero.subrace ?? null,
        hero.racialAbilityChoices,
      ).strength.score
    : 10;
  const slowedByChainMail = strength < 13 && hero?.race?.id !== 'dwarf';
  const clericArmor =
    CLERIC_ARMOR.find((item) => carried.includes(item.name)) ??
    CLERIC_ARMOR[slowedByChainMail ? 1 : 0];
  const clericPackage = (armorId: string): Equipment[] =>
    classEquipment.map((item) =>
      item.category === 'armor' ? CLERIC_ARMOR.find((entry) => entry.id === armorId)! : item,
    );
  const startingEquipment = isFighter
    ? fighterPackage(fighterMode, firstWeapon.id, secondWeapon.id)
    : wearsHeavy
      ? clericPackage(clericArmor.id)
      : classEquipment;
  const goldData = characterClass ? startingGoldByClass[characterClass.id] : undefined;

  // #2710: the gold option is the card that carries goldData (not equipment).
  // The UI renders one equipment package card (index 0) followed by the gold
  // card. Derive the gold index from that structure, not a magic number.
  const EQUIPMENT_PACKAGE_COUNT = 1;
  const GOLD_OPTION_INDEX = EQUIPMENT_PACKAGE_COUNT;
  const isGoldSelected = state.character?.selectedEquipmentOptionIndex === GOLD_OPTION_INDEX;

  /**
   * Handles equipment selection and updates character state
   * Adds background equipment automatically and updates character state
   * @param selectedEquipment Array of selected equipment
   * @param optionIndex Index of the selected equipment option
   */
  const handleEquipmentSelect = (
    selectedEquipment: Equipment[],
    optionIndex: number,
    navigate = true,
  ) => {
    const equipmentNames = selectedEquipment.map((eq) => eq.name);
    let totalEquipment: string[] = [...equipmentNames];

    // Automatically add background equipment if background is selected.
    // Resolved through the shared producer so a chosen gaming set replaces
    // the background's default kit instead of being appended (#1402).
    if (characterBackground) {
      totalEquipment = [
        ...resolveBackgroundEquipment(characterBackground, state.character?.toolProficiencies),
        ...equipmentNames,
      ];
    }

    const isGold = selectedEquipment.length === 0;

    dispatch({
      type: 'UPDATE_CHARACTER',
      payload: {
        equipment: totalEquipment,
        selectedEquipmentOptionIndex: optionIndex,
        // #2710: switching back to the package clears any rolled gold.
        // Selecting gold without a roll uses the average (see below).
        ...(isGold ? {} : { currency: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 } }),
      },
    });

    // #2710: if the gold card is chosen without rolling, use the average
    // so Continue doesn't leave 0 gold.
    // #901: gold_pieces is an integer column, so the grant must be whole —
    // the monk average is 12.5 (5d4 x 1) and the fraction 500'd the create.
    if (isGold && !hasRolledGold && goldData) {
      dispatch({
        type: 'UPDATE_CHARACTER',
        payload: {
          currency: { cp: 0, sp: 0, ep: 0, gp: Math.floor(goldData.average), pp: 0 },
        },
      });
    }
    toast({
      title: isGold ? 'Starting Gold Selected' : 'Equipment Selected',
      description: `Your ${isGold ? 'starting gold' : 'starting equipment'} has been added to your inventory${characterBackground ? ' along with background items' : ''}.`,
      duration: 1000,
    });

    // Auto-scroll to navigation to proceed to next step
    if (navigate) scrollToNavigation();
  };

  // #2710: roll starting gold using the class's dice formula
  const handleRollGold = () => {
    if (!goldData) return;
    const [count, sides] = goldData.dice.split('d').map(Number);
    let total = 0;
    for (let i = 0; i < count; i++) {
      total += Math.floor(Math.random() * sides) + 1;
    }
    const gold = total * goldData.multiplier;
    // Set currency directly so it's saved; hasRolledGold derives from it.
    dispatch({
      type: 'UPDATE_CHARACTER',
      payload: {
        currency: { cp: 0, sp: 0, ep: 0, gp: gold, pp: 0 },
      },
    });
  };

  const handleResetRoll = () => {
    // #2710: Reset clears currency too.
    dispatch({
      type: 'UPDATE_CHARACTER',
      payload: {
        currency: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 },
      },
    });
  };

  // #2373: a cleric who took chain mail and then another domain cannot wear it any more.
  const mustChangeArmor =
    characterClass?.id === 'cleric' &&
    !wearsHeavy &&
    hero?.selectedEquipmentOptionIndex === 0 &&
    carried.includes('Chain Mail');
  React.useEffect(() => {
    if (mustChangeArmor) handleEquipmentSelect(classEquipment, 0, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the armor does not fit
  }, [mustChangeArmor]);

  if (!characterClass) {
    return (
      <div className="space-y-4">
        <h2 className="text-2xl font-bold text-center mb-4">Choose Your Equipment</h2>
        <div className="text-center text-muted-foreground">
          Please select a character class first to see available equipment options.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-bold text-center mb-4">Choose Your Equipment</h2>
      {isFighter && (
        <fieldset className="space-y-3 border rounded-lg p-4">
          <legend>Fighter weapon choices</legend>
          <label className="block">
            Fighter weapon option
            <select
              aria-label="Fighter weapon option"
              value={fighterMode}
              onChange={(event) =>
                handleEquipmentSelect(
                  fighterPackage(event.target.value, firstWeapon.id, secondWeapon.id),
                  0,
                  false,
                )
              }
            >
              <option value="shield">Martial weapon and shield</option>
              <option value="two">Two martial weapons</option>
            </select>
          </label>
          <label className="block">
            First martial weapon
            <select
              aria-label="First martial weapon"
              value={firstWeapon.id}
              onChange={(event) =>
                handleEquipmentSelect(
                  fighterPackage(fighterMode, event.target.value, secondWeapon.id),
                  0,
                  false,
                )
              }
            >
              {martialWeapons.map((weapon) => (
                <option key={weapon.id} value={weapon.id}>
                  {weapon.name}
                </option>
              ))}
            </select>
          </label>
          {fighterMode === 'two' && (
            <label className="block">
              Second martial weapon
              <select
                aria-label="Second martial weapon"
                value={secondWeapon.id}
                onChange={(event) =>
                  handleEquipmentSelect(
                    fighterPackage(fighterMode, firstWeapon.id, event.target.value),
                    0,
                    false,
                  )
                }
              >
                {martialWeapons.map((weapon) => (
                  <option key={weapon.id} value={weapon.id}>
                    {weapon.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
      )}
      {wearsHeavy && (
        <fieldset className="min-w-0 space-y-2 border rounded-lg p-4">
          <legend>Cleric armor</legend>
          <label className="block">
            Your domain lets you wear heavy armor. The number is your armor class without the
            shield.
            <select
              aria-label="Cleric armor"
              className="mt-1 block min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-foreground"
              value={clericArmor.id}
              onChange={(event) =>
                handleEquipmentSelect(clericPackage(event.target.value), 0, false)
              }
            >
              <option value="chain-mail">Chain mail: 16</option>
              <option value="scale-mail">Scale mail: 14 + Dex (max 2)</option>
              <option value="leather-armor">Leather armor: 11 + Dex</option>
            </select>
          </label>
          {slowedByChainMail && (
            <p className="text-sm text-muted-foreground">
              Chain mail needs Strength 13. With less, you move 10 feet less.
            </p>
          )}
        </fieldset>
      )}
      <StepNeeds at="equipment" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Equipment Package Option */}
        <Card
          className={`p-4 cursor-pointer transition-all hover:shadow-lg border-2 relative ${
            state.character?.selectedEquipmentOptionIndex === 0
              ? 'border-primary bg-accent/10'
              : 'border-transparent'
          }`}
          onClick={() => handleEquipmentSelect(startingEquipment, 0)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              handleEquipmentSelect(startingEquipment, 0);
            }
          }}
        >
          {state.character?.selectedEquipmentOptionIndex === 0 && (
            <div className="absolute top-3 right-3">
              <div className="bg-primary text-primary-foreground rounded-full p-1">
                <Check className="w-4 h-4" />
              </div>
            </div>
          )}
          <h3 className="text-xl font-semibold mb-2">{characterClass.name} Equipment Package</h3>
          <ul className="list-disc list-inside space-y-1">
            {countedNames(startingEquipment.map((item) => item.name)).map((line, index) => (
              <li key={index} className="text-sm text-muted-foreground">
                {line}
              </li>
            ))}
          </ul>
        </Card>

        {/* Starting Gold Option */}
        <Card
          className={`p-4 cursor-pointer transition-all hover:shadow-lg border-2 relative ${
            isGoldSelected ? 'border-primary bg-accent/10' : 'border-transparent'
          }`}
          onClick={() => handleEquipmentSelect([], GOLD_OPTION_INDEX)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              handleEquipmentSelect([], GOLD_OPTION_INDEX);
            }
          }}
        >
          {isGoldSelected && (
            <div className="absolute top-3 right-3">
              <div className="bg-primary text-primary-foreground rounded-full p-1">
                <Check className="w-4 h-4" />
              </div>
            </div>
          )}
          <h3 className="text-xl font-semibold mb-2">Starting Gold</h3>
          <p className="text-sm text-muted-foreground mb-2">
            Roll for starting gold instead of taking the equipment package.
          </p>
          <p className="text-xs text-muted-foreground">
            You can use the gold to buy equipment during character creation.
          </p>
        </Card>
      </div>
      {/* #2710: show the gold roller when the gold option is selected.
          If goldData is missing (unknown class), don't show the roller —
          gold stays 0 rather than silently failing. */}
      {isGoldSelected && goldData && (
        <StartingGoldOption
          goldData={goldData}
          hasRolledGold={hasRolledGold}
          rolledGold={rolledGold}
          onRollGold={handleRollGold}
          onResetRoll={handleResetRoll}
        />
      )}
      {characterBackground && (
        <section aria-label="Background equipment" className="text-sm text-muted-foreground">
          <h3 className="font-semibold">{characterBackground.name} background equipment</h3>
          <p>Included separately from your class package or starting gold.</p>
          <ul className="list-disc list-inside">
            {backgroundEquipment.map((name, index) => (
              <li key={index}>{name}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};

export default EquipmentSelection;
