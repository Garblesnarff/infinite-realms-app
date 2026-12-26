import { Shield, Zap, Clock } from 'lucide-react';
import React, { useId } from 'react';

import CombatVitals from './components/CombatVitals';
import { racialTraitsOf } from '../../../../../../shared/racial-traits';

import type { Character, CharacterSheetUpdateFn } from '@/types/character';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import DiceRoller from '@/components/ui/dice-roller';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useCombatState } from '@/features/character/hooks/use-combat-state';
import { useCharacterStats } from '@/hooks/use-character-stats';
import {
  getCharacterSheetArmorClass,
  MISSING_ARMOR_CLASS_LABEL,
} from '@/utils/character/character-sheet-armor-class';
import { getCharacterSheetHitPoints } from '@/utils/character/character-sheet-hit-points';
import { getBaseSpeed } from '@/utils/character-calculations';

interface MainTabProps {
  character: Character;
  onUpdate: () => void;
  /** #214: the persist path, so rests on the Main tab save like the Features tab. */
  onCharacterUpdate: CharacterSheetUpdateFn;
}

/**
 * Main character sheet tab with core stats and combat tracking
 * Includes HP management, AC, initiative, and death saves
 *
 * Refactored: Logic moved to useCombatState hook, UI moved to CombatVitals component.
 * ⚡ Bolt: Wrapped in React.memo and uses useCharacterStats for optimized, centralized D&D calculations.
 */
const MainTab: React.FC<MainTabProps> = React.memo(({ character, onUpdate, onCharacterUpdate }) => {
  const damageId = useId();
  const healingId = useId();
  const tempHpId = useId();
  const descriptionId = useId();

  const stats = useCharacterStats(character);

  // Stored character_stats HP is authoritative; missing values remain missing
  // while the sheet waits for the persisted stats to load.
  const { current: currentHp, maximum: maxHp } = getCharacterSheetHitPoints(character);

  const {
    combatState,
    damageInput,
    setDamageInput,
    healingInput,
    setHealingInput,
    tempHpInput,
    setTempHpInput,
    applyDamage,
    applyHealing,
    applyTempHp,
    resetDeathSaves,
    updateDeathSave,
  } = useCombatState(maxHp ?? 0, currentHp ?? 0, {
    characterId: character.id,
    // #214: damage/healing/temp-HP persist through the server; refresh the
    // sheet so the header shows the stored HP, not a stale value.
    onPersisted: onUpdate,
  });

  const proficiencyBonus = stats?.proficiencyBonus ?? 2;
  const armorClass = getCharacterSheetArmorClass(character);
  const initiativeModifier = stats?.initiative ?? 0;
  const passivePerception = stats?.passivePerception ?? 10;
  const { lucky } = racialTraitsOf(character.race?.name, character.subrace?.name);

  // #214 + #264: rests live on the Main tab vitals too, through the shared
  // SheetRestControls (restApi + applyRestResultToCharacter + persist), the same
  // path as the Features tab.

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Combat Vitals */}
      <CombatVitals
        character={character}
        maxHp={maxHp}
        hasStoredHp={currentHp !== null && maxHp !== null}
        combatState={combatState}
        damageInput={damageInput}
        setDamageInput={setDamageInput}
        healingInput={healingInput}
        setHealingInput={setHealingInput}
        tempHpInput={tempHpInput}
        setTempHpInput={setTempHpInput}
        applyDamage={applyDamage}
        applyHealing={applyHealing}
        applyTempHp={applyTempHp}
        resetDeathSaves={resetDeathSaves}
        updateDeathSave={updateDeathSave}
        damageId={damageId}
        healingId={healingId}
        tempHpId={tempHpId}
        onRestUpdate={onCharacterUpdate}
      />

      {/* Core Stats */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-blue-500" />
            Core Stats
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* AC, Initiative, Speed */}
          <div className="grid grid-cols-3 gap-4">
            <div className="text-center">
              <div className="flex items-center justify-center w-12 h-12 mx-auto mb-2 bg-infinite-teal/15 rounded-full">
                <Shield className="w-6 h-6 text-infinite-teal" />
              </div>
              <div className="text-2xl font-bold">{armorClass ?? MISSING_ARMOR_CLASS_LABEL}</div>
              <div className="text-xs text-muted-foreground">Armor Class</div>
            </div>

            <div className="text-center">
              <div className="flex items-center justify-center w-12 h-12 mx-auto mb-2 bg-infinite-gold/15 rounded-full">
                <Zap className="w-6 h-6 text-infinite-gold" />
              </div>
              {/* #228 MB-006: the Initiative value matches the text-2xl AC/Speed
                  values. The modifier rides in the dice string, not the
                  modifier prop — DiceRoller renders label and modifier side
                  by side, so passing both showed "+2 +2". */}
              <DiceRoller
                lucky={lucky}
                dice={`1d20${initiativeModifier >= 0 ? '+' : ''}${initiativeModifier}`}
                label={`${initiativeModifier >= 0 ? '+' : ''}${initiativeModifier}`}
                className="justify-center [&_button]:h-11 [&_button]:min-w-11 [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-2 [&_button]:text-2xl [&_button]:font-bold [&_button]:shadow-none"
              />
              <div className="text-xs text-muted-foreground">Initiative</div>
            </div>

            <div className="text-center">
              <div className="flex items-center justify-center w-12 h-12 mx-auto mb-2 bg-emerald-500/15 rounded-full">
                <Clock className="w-6 h-6 text-emerald-400" />
              </div>
              <div className="text-2xl font-bold">{getBaseSpeed(character)}</div>
              <div className="text-xs text-muted-foreground">Speed (ft)</div>
            </div>
          </div>

          {/* Proficiency Bonus and Passive Perception */}
          <div className="grid grid-cols-2 gap-4 pt-4 border-t border-white/10">
            <div className="text-center">
              <div className="text-lg font-bold">+{proficiencyBonus}</div>
              <div className="text-xs text-muted-foreground">Proficiency Bonus</div>
            </div>
            <div className="text-center">
              <div className="text-lg font-bold">{passivePerception}</div>
              <div className="text-xs text-muted-foreground">Passive Perception</div>
            </div>
          </div>

          {/* Quick Actions */}
          <div className="space-y-2 pt-4 border-t border-white/10">
            <h4 className="text-sm font-medium">Quick Rolls</h4>
            <div className="flex flex-wrap gap-2">
              <DiceRoller
                lucky={lucky}
                dice="1d20"
                className="[&_button]:h-11 [&_button]:min-w-11"
                modifier={character.abilityScores?.strength.modifier ?? 0}
                label="STR"
              />
              <DiceRoller
                lucky={lucky}
                dice="1d20"
                className="[&_button]:h-11 [&_button]:min-w-11"
                modifier={character.abilityScores?.dexterity.modifier ?? 0}
                label="DEX"
              />
              <DiceRoller
                lucky={lucky}
                dice="1d20"
                className="[&_button]:h-11 [&_button]:min-w-11"
                modifier={character.abilityScores?.constitution.modifier ?? 0}
                label="CON"
              />
              <DiceRoller
                lucky={lucky}
                dice="1d20"
                className="[&_button]:h-11 [&_button]:min-w-11"
                modifier={character.abilityScores?.intelligence.modifier ?? 0}
                label="INT"
              />
              <DiceRoller
                lucky={lucky}
                dice="1d20"
                className="[&_button]:h-11 [&_button]:min-w-11"
                modifier={character.abilityScores?.wisdom.modifier ?? 0}
                label="WIS"
              />
              <DiceRoller
                lucky={lucky}
                dice="1d20"
                className="[&_button]:h-11 [&_button]:min-w-11"
                modifier={character.abilityScores?.charisma.modifier ?? 0}
                label="CHA"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Character Description */}
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Character Description</CardTitle>
        </CardHeader>
        <CardContent>
          <Label htmlFor={descriptionId} className="sr-only">
            Character description
          </Label>
          <Textarea
            id={descriptionId}
            value={character.description || ''}
            placeholder="Describe your character's appearance, personality, and background..."
            className="min-h-[100px] resize-none"
            readOnly
          />

          {/* Background and Alignment */}
          <div className="grid grid-cols-2 gap-4 mt-4 pt-4 border-t border-white/10">
            <div>
              <label className="text-sm font-medium text-muted-foreground">Background</label>
              <p className="text-sm">{character.background?.name || 'None'}</p>
            </div>
            <div>
              <label className="text-sm font-medium text-muted-foreground">Alignment</label>
              <p className="text-sm">{character.alignment || 'Unaligned'}</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
});

export default MainTab;
