import React from 'react';

import { LevelChoiceForm, type LevelPickerProps } from './LevelChoiceForm';
import {
  SUBCLASS_PICK_NOT_IN_GAME,
  subclassFeatureWords,
} from '../../../../shared/subclass-feature-lines';

import type { LevelChoices } from '../../../../shared/level-up-choices';

/** #2232: the subclass. The 2014 SRD has one for each class, so the player reads it and takes it. */
export const SubclassPicker: React.FC<
  LevelPickerProps & { subclass: NonNullable<LevelChoices['subclass']>; held?: string }
> = ({ level, subclass, held, ...form }) => (
  <LevelChoiceForm
    {...form}
    choice={{ kind: 'subclass', level, subclassName: subclass.name }}
    confirmLabel={`Choose ${subclass.name}`}
    resultLine={() => `Your subclass is now ${subclass.name}.`}
  >
    <p className="text-sm text-foreground/90">
      {held
        ? `Your hero has ${held}, which gives nothing in this game. You can take ${subclass.name} in its place. You keep everything else.`
        : `Your class gets a subclass at level ${level}. It gives your hero new features now and at later levels. The game has one subclass for your class, so read it and take it.`}
    </p>
    <p className="mt-2 text-base font-semibold text-infinite-gold">{subclass.name}</p>
    <ul className="mt-1 space-y-2">
      {subclass.features.map((feature) => {
        const words = subclassFeatureWords(subclass.name, feature);
        return (
          <li key={`${feature.level}-${feature.name}`} className="text-sm text-foreground/90">
            <span className="font-semibold">{feature.name}</span>
            <span className="text-muted-foreground"> (level {feature.level})</span>
            <span className="block">{words.line}</span>
            {words.pickNotInGame && (
              <span className="block text-muted-foreground">This part is not in the game yet.</span>
            )}
            {words.fullText && (
              <details>
                <summary className="flex min-h-11 cursor-pointer items-center text-xs underline">
                  Full rule: {feature.name}
                </summary>
                <p className="pb-2">{words.fullText}</p>
              </details>
            )}
          </li>
        );
      })}
    </ul>
    {SUBCLASS_PICK_NOT_IN_GAME[subclass.name] && (
      <p className="mt-2 text-sm text-muted-foreground">
        {SUBCLASS_PICK_NOT_IN_GAME[subclass.name]}
      </p>
    )}
  </LevelChoiceForm>
);
