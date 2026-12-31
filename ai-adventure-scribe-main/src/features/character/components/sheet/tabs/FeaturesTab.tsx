import { useQuery } from '@tanstack/react-query';
import { Users, Zap, BookOpen } from 'lucide-react';
import React, { useEffect } from 'react';

import { FeatureCategoryCard } from './FeatureCategoryCard';
import { FeaturesProficienciesCard } from './FeaturesProficienciesCard';
import { SlotRecoveryPanel } from './SlotRecoveryPanel';
import { VariableSpendPanel } from './VariableSpendPanel';
import { ELDRITCH_INVOCATIONS, INVOCATIONS } from '../../../../../../shared/eldritch-invocations';
import ClassFeatureTracker from '../sections/ClassFeatureTracker';
import FightingStylesDisplay from '../sections/FightingStylesDisplay';

import type { Character, CharacterSheetUpdateFn } from '@/types/character';

import { getAllClassFeaturesUpToLevel } from '@/data/levelProgression';
import { racialTraitLine } from '@/data/races/trait-lines';
import { getCharacterClassFeatures } from '@/services/class-features-api';
import { fightRuleNote } from '@/utils/character/fight-rule-notes';

interface FeaturesTabProps {
  character: Character;
  // #2701 / #224: persists the edited character and resolves true when the
  // write landed. ClassFeatureTracker toasts only then.
  onUpdate: CharacterSheetUpdateFn;
  // #1576: reloads the saved character after a server-side Second Wind (no write).
  onServerStateChanged?: () => Promise<void> | void;
}

interface Feature {
  name: string;
  source: 'race' | 'class' | 'background' | 'feat';
  description: string;
  level?: number;
  uses?: {
    total: number;
    used: number;
    recharge: 'short' | 'long' | 'dawn' | 'manual';
  };
}

/**
 * Features & Traits tab showing racial traits, class features, and special abilities
 */
const FeaturesTab: React.FC<FeaturesTabProps> = ({ character, onUpdate, onServerStateChanged }) => {
  const className = character.class?.name ?? '';
  // Racial traits come from both the race and the subrace (#389: Hill Dwarf's
  // Dwarven Toughness lives on the subrace and was never listed). Dedupe in
  // case a subrace repeats a race trait.
  const racialTraits = [
    ...new Set([...(character.race?.traits ?? []), ...(character.subrace?.traits ?? [])]),
  ];
  const {
    data: classFeatures,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['class-features', character.id],
    queryFn: () => getCharacterClassFeatures(character.id ?? ''),
    enabled: Boolean(character.id),
    // #2261: a rest or a cast in the chat changes what the hero can use, also with the tab closed.
    refetchOnMount: 'always',
  });
  useEffect(() => {
    const reload = (): void => void refetch();
    window.addEventListener('character-state-updated', reload);
    return () => window.removeEventListener('character-state-updated', reload);
  }, [refetch]);
  const subclassFeatures: Feature[] = (classFeatures?.features ?? []).flatMap((row) => {
    const feature = row.feature;
    if (!feature?.subclassName) return [];
    if (feature.levelAcquired > (character.level ?? 1)) return [];
    const picks = classFeatures?.picks?.[feature.featureName];
    return [
      {
        name: picks ? `${feature.featureName}: ${picks.join(', ')}` : feature.featureName,
        source: 'class' as const,
        level: feature.levelAcquired,
        description: [feature.description, fightRuleNote(feature.featureName)]
          .filter(Boolean)
          .join(' '),
      },
    ];
  });
  const invocations = INVOCATIONS.filter(({ name }) =>
    classFeatures?.picks?.[ELDRITCH_INVOCATIONS]?.includes(name),
  ).map(({ name, line }) => ({ name, description: line ?? 'Not in the game yet.' }));
  const features: Feature[] = [
    ...racialTraits.map((trait) => ({
      name: trait,
      source: 'race' as const,
      description: racialTraitLine(trait, character.subrace?.name, character.level ?? 1),
    })),
    ...getAllClassFeaturesUpToLevel(className, character.level ?? 1).map((feature) => ({
      name: feature.featureName,
      source: 'class' as const,
      level: feature.level,
      description: feature.description,
    })),
    ...subclassFeatures,
    ...(character.background
      ? [
          {
            name: character.background.feature.name,
            source: 'background' as const,
            description: character.background.feature.description,
          },
        ]
      : []),
  ];

  const getSourceColor = (source: string) => {
    switch (source) {
      case 'race':
        return 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30';
      case 'class':
        return 'bg-infinite-teal/15 text-infinite-teal border border-infinite-teal/30';
      case 'background':
        return 'bg-infinite-purple/15 text-infinite-purple border border-infinite-purple/30';
      case 'feat':
        return 'bg-orange-500/15 text-orange-400 border border-orange-500/30';
      default:
        return 'bg-muted text-muted-foreground border border-border';
    }
  };

  // Group features by source
  const featuresBySource = {
    race: features.filter((f) => f.source === 'race'),
    background: features.filter((f) => f.source === 'background'),
    feat: features.filter((f) => f.source === 'feat'),
  };

  return (
    <div className="space-y-6">
      {/* Class Feature Tracker */}
      <ClassFeatureTracker
        character={character}
        onUpdate={onUpdate}
        onServerStateChanged={async () => {
          await refetch();
          await onServerStateChanged?.();
        }}
        // While the server is asked, no count is shown: the level table's is not the hero's.
        // A failed read leaves the sheet as it was before (#224's Second Wind stays usable).
        counts={classFeatures ? classFeatures.counts : isError ? undefined : {}}
      />

      <SlotRecoveryPanel
        character={character}
        rows={classFeatures?.features ?? []}
        blocked={classFeatures?.slotRecoveryBlocked ?? null}
        onRecovered={() => {
          void refetch();
          void onUpdate(character);
        }}
      />

      {/* #1233: Flexible Casting spends through the use route; Metamagic is picked here */}
      {character.id && (
        <VariableSpendPanel
          characterId={character.id}
          rows={classFeatures?.features ?? []}
          spellSlots={character.spellSlots}
          // A save with no changed fields skips the write and runs the sheet's silent
          // reload, so the slot counts come from the server after the spend.
          onSpent={() => {
            void refetch();
            void onUpdate(character);
          }}
          // #1233: the known options come from the stored envelope; the picker saves them there.
          knownMetamagic={character.metamagicOptions}
          sorcererLevel={character.class?.name?.toLowerCase() === 'sorcerer' ? character.level : 0}
          onChooseMetamagic={(options) => {
            void onUpdate({ ...character, metamagicOptions: options });
          }}
        />
      )}

      {/* Fighting Styles */}
      <FightingStylesDisplay character={character} />

      <FeatureCategoryCard
        title="Subclass Features"
        icon={<Zap className="w-5 h-5 text-infinite-teal" />}
        borderColorClass="border-infinite-teal"
        badgeColorClass={getSourceColor('class')}
        features={subclassFeatures}
        badgeLabel={() => character.class?.name ?? 'Subclass'}
      />

      <FeatureCategoryCard
        title={ELDRITCH_INVOCATIONS}
        icon={<Zap className="w-5 h-5 text-infinite-teal" />}
        borderColorClass="border-infinite-teal"
        badgeColorClass={getSourceColor('class')}
        features={invocations}
        badgeLabel={() => 'Warlock'}
      />

      {/* Racial Traits */}
      <FeatureCategoryCard
        title="Racial Traits"
        icon={<Users className="w-5 h-5 text-emerald-500" />}
        borderColorClass="border-emerald-500"
        badgeColorClass={getSourceColor('race')}
        features={featuresBySource.race}
        badgeLabel={() => character.race?.name}
      />

      {/* Class Features are rendered by ClassFeatureTracker above (#214); the
          second card duplicated the same section. */}

      {/* Background Features */}
      <FeatureCategoryCard
        title="Background Features"
        icon={<BookOpen className="w-5 h-5 text-infinite-purple" />}
        borderColorClass="border-infinite-purple"
        badgeColorClass={getSourceColor('background')}
        features={featuresBySource.background}
        badgeLabel={() => character.background?.name}
      />

      {/* Feats */}
      <FeatureCategoryCard
        title="Feats"
        icon={<Zap className="w-5 h-5 text-orange-600" />}
        borderColorClass="border-orange-500"
        badgeColorClass={getSourceColor('feat')}
        features={featuresBySource.feat}
        badgeLabel={() => 'Feat'}
      />

      {/* Proficiencies */}
      <FeaturesProficienciesCard character={character} />
    </div>
  );
};

export default FeaturesTab;
