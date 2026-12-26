import React from 'react';

import { racialWeaponTraining } from '../../../../../../shared/weapon-proficiency';

import type { Character } from '@/types/character';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { canonicalProficiencyKey } from '@/utils/character/parse-proficiency-list';
import { getSubclassArmorProficiencies } from '@/utils/character/subclass-grants';

interface FeaturesProficienciesCardProps {
  character: Character;
}

/** First spelling wins. "Thieves' Tools" and "Thieves' tools" are one entry. */
function uniqueNames(items: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of items) {
    const key = canonicalProficiencyKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

/**
 * Proficiencies card rendering the character's actual proficiencies (#214).
 * Armor and weapons come from the character's class, plus any armor the
 * chosen subclass grants (e.g. a Life Domain cleric's heavy armor);
 * weapons include the training of a race (an elf's bows, a dwarf's axes);
 * languages from the stored character record; tools from the class and
 * the stored record, each name once. Empty sections render "None",
 * never placeholders.
 */
export const FeaturesProficienciesCard: React.FC<FeaturesProficienciesCardProps> = ({
  character,
}) => {
  const armor = uniqueNames([
    ...(character.class?.armorProficiencies ?? []),
    ...getSubclassArmorProficiencies(character),
  ]);
  const training = racialWeaponTraining(character.race?.name, character.subrace?.name);
  const weapons = uniqueNames([
    ...(character.class?.weaponProficiencies ?? []),
    ...(character.subrace?.weaponProficiencies ?? []),
    ...training,
  ]);
  const languages = uniqueNames(character.languages ?? []);
  // Class tools and background tools often both say "Thieves' Tools" with a
  // different apostrophe or capital. One badge is enough.
  const tools = uniqueNames([
    ...(character.class?.toolProficiencies ?? []),
    ...(character.toolProficiencies ?? []),
  ]);

  const renderBadges = (items: string[]) =>
    items.length > 0 ? (
      items.map((item) => (
        <Badge key={item} variant="outline">
          {item}
        </Badge>
      ))
    ) : (
      <span className="text-sm text-muted-foreground">None</span>
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Proficiencies</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <h4 className="font-medium mb-2">Armor</h4>
            <div className="flex flex-wrap gap-1">{renderBadges(armor)}</div>
          </div>

          <div>
            <h4 className="font-medium mb-2">Weapons</h4>
            <div className="flex flex-wrap gap-1">{renderBadges(weapons)}</div>
          </div>

          <div>
            <h4 className="font-medium mb-2">Languages</h4>
            <div className="flex flex-wrap gap-1">{renderBadges(languages)}</div>
          </div>

          <div>
            <h4 className="font-medium mb-2">Tools</h4>
            <div className="flex flex-wrap gap-1">{renderBadges(tools)}</div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
};
