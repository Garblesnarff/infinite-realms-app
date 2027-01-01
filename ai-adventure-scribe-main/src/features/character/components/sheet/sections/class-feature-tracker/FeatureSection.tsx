import { Star, Zap } from 'lucide-react';
import React, { useId } from 'react';

import type { Character } from '@/types/character';
import type { ClassFeature } from '@/types/combat';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { useIsInCombatOptional } from '@/contexts/in-combat-flag';
import { useSheetHitPointsOptional } from '@/contexts/sheet-hit-points';
import { NO_FIGHT_RULE, fightRuleNote } from '@/utils/character/fight-rule-notes';

interface FeatureSectionProps {
  character: Character;
  classFeatures: ClassFeature[];
  onUseSecondWind: (feature: ClassFeature) => void;
}

const STORY_ONLY =
  'Say in the chat how you use it, and the story answers. A fight has no rule for it yet. It takes no use.';

const STORY_AND_NO_ROLL = `Say in the chat how you use it, and the story answers. No roll gets it yet. ${NO_FIGHT_RULE}`;

/**
 * #2261: only Second Wind works from a button here. For the others the button took a use and gave
 * nothing, so the row says where the feature works today.
 */
const HOW_TO_USE: Record<string, string> = {
  rage: 'In a fight, choose Rage under More.',
  action_surge: 'In a fight, choose Action Surge under More.',
  divine_sense:
    'In the story, type "I use Divine Sense" in the chat. In a fight, choose it under More.',
  divine_smite: 'In a fight, the game asks you after a hit if you want to spend a slot on it.',
  reckless_attack: 'In a fight, choose Reckless Attack under More.',
  cunning_action: 'In a fight, choose Dash, Disengage or Hide (Cunning Action) under More.',
  favored_enemy: STORY_AND_NO_ROLL,
  natural_explorer: STORY_AND_NO_ROLL,
  channel_divinity: STORY_ONLY,
  wild_shape: STORY_ONLY,
  bardic_inspiration: STORY_ONLY,
  ki: 'Say in the chat how you use it, and the story answers. A fight has no rule for it yet. It takes no ki.',
};

/**
 * FeatureSection displays character class features with usage tracking
 */
export const FeatureSection: React.FC<FeatureSectionProps> = ({
  character,
  classFeatures,
  onUseSecondWind,
}) => {
  // #1679: Second Wind is refused at full HP and in a fight, so its button says why (as Heal self
  // does, #1658). The reason is the button's description.
  const inCombat = useIsInCombatOptional();
  const hitPoints = useSheetHitPointsOptional();
  const secondWindHintId = useId();
  const secondWindRefusal = inCombat
    ? 'In combat, use Second Wind from the combat actions.'
    : hitPoints !== null && hitPoints.current >= hitPoints.maximum
      ? 'You are already at full health.'
      : null;

  if (classFeatures.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Star className="w-5 h-5 text-infinite-teal" />
          Class Features
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {classFeatures.map((feature, index) => (
          <div key={index} className="border-l-4 border-infinite-teal pl-4">
            <div className="flex items-center gap-2 mb-2">
              <h4 className="font-semibold">{feature.displayName ?? feature.name} </h4>
              <Badge variant="secondary" className="bg-infinite-teal/15 text-infinite-teal">
                {character.class?.name} {feature.level}
              </Badge>
              {feature.maxUses !== undefined && feature.currentUses !== undefined && (
                <Badge
                  variant={feature.currentUses === 0 ? 'destructive' : 'outline'}
                  className="ml-auto"
                >
                  {feature.currentUses} / {feature.maxUses}
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground"> {feature.description}</p>
            {feature.maxUses !== undefined && feature.currentUses !== undefined && (
              <div className="mt-2">
                <div className="flex justify-between text-xs mb-1">
                  <span>Uses remaining</span>
                  <span>
                    {feature.currentUses} / {feature.maxUses}
                  </span>
                </div>
                <Progress
                  value={(feature.currentUses / feature.maxUses) * 100}
                  className="h-2"
                  aria-label={`${feature.displayName ?? feature.name} uses`}
                />
              </div>
            )}
            {(HOW_TO_USE[feature.name] ?? fightRuleNote(feature.displayName ?? feature.name)) && (
              <p className="mt-2 text-sm">
                {HOW_TO_USE[feature.name] ?? fightRuleNote(feature.displayName ?? feature.name)}
              </p>
            )}
            {feature.name === 'second_wind' &&
              feature.currentUses !== undefined &&
              feature.currentUses > 0 && (
                <Button
                  size="sm"
                  className="mt-2 min-h-11"
                  disabled={secondWindRefusal !== null}
                  aria-describedby={secondWindRefusal !== null ? secondWindHintId : undefined}
                  onClick={() => onUseSecondWind(feature)}
                >
                  <Zap className="w-4 h-4 mr-2" />
                  Use Feature
                </Button>
              )}
            {feature.name === 'second_wind' && secondWindRefusal !== null && (
              <p id={secondWindHintId} className="mt-1 text-xs text-muted-foreground">
                {secondWindRefusal}
              </p>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
};
