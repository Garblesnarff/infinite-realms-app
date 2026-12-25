import React, { useState } from 'react';

import { LevelChoiceForm, type LevelPickerProps } from './LevelChoiceForm';
import {
  HUNTERS_PREY_OPTIONS,
  huntersPreyOption,
  type HuntersPreyId,
} from '../../../../shared/hunters-prey';

/** #2261: Hunter's Prey. An option that the game does not have is shown and cannot be picked. */
export const HuntersPreyPicker: React.FC<LevelPickerProps & { held?: HuntersPreyId }> = ({
  level,
  held,
  ...form
}) => {
  const [picked, setPicked] = useState<HuntersPreyId>();
  const name = huntersPreyOption(picked)?.name;
  return (
    <LevelChoiceForm
      {...form}
      choice={picked ? { kind: 'hunters-prey', level, option: picked } : null}
      confirmLabel={name ? `Choose ${name}` : 'Pick one first'}
      resultLine={() => `Your Hunter's Prey is now ${name}.`}
    >
      <p className="text-sm text-foreground/90">
        {held
          ? `${huntersPreyOption(held)?.name} is not in the game yet, so you can change it one time.`
          : 'A Hunter learns one special way to fight.'}
      </p>
      <ul className="mt-1">
        {HUNTERS_PREY_OPTIONS.map((option) => (
          <li key={option.id} className="border-t border-border/40 py-1 first:border-t-0">
            <label
              className={`flex min-h-11 items-center gap-3 ${option.inGame ? 'cursor-pointer' : ''}`}
            >
              <input
                type="radio"
                name="hunters-prey"
                className="h-5 w-5 shrink-0 accent-infinite-gold"
                checked={picked === option.id}
                disabled={!option.inGame}
                onChange={() => setPicked(option.id)}
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-foreground">{option.name}</span>
                <span className="block text-sm text-foreground/90">{option.line}</span>
                {!option.inGame && (
                  <span className="block text-sm text-muted-foreground">
                    Not in the game yet. You cannot pick it now.
                  </span>
                )}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </LevelChoiceForm>
  );
};
