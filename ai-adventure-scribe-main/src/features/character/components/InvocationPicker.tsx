import React, { useState } from 'react';

import { LevelChoiceForm, type LevelPickerProps } from './LevelChoiceForm';
import {
  INVOCATIONS,
  invocationById,
  invocationNeeds,
} from '../../../../shared/eldritch-invocations';

const IN_GAME = INVOCATIONS.filter((invocation) => invocation.line);
const NOT_IN_GAME = INVOCATIONS.filter((invocation) => !invocation.line);

/** #2261: Eldritch Invocations. Only those that the game has can be picked; the others are named. */
export const InvocationPicker: React.FC<LevelPickerProps & { count: number; waiting: number }> = ({
  level,
  count,
  waiting,
  ...form
}) => {
  const [picked, setPicked] = useState<string[]>([]);
  const names = picked.map((id) => invocationById(id)?.name).join(', ');
  return (
    <LevelChoiceForm
      {...form}
      choice={picked.length > 0 ? { kind: 'invocations', level, options: picked } : null}
      confirmLabel={names ? `Learn ${names}` : 'Pick an invocation first'}
      resultLine={() => `You learned ${names}.`}
    >
      <p className="text-sm text-foreground/90">
        An invocation is a secret of your patron that changes what your hero can do.
        {waiting > 0 &&
          ` The rules give you ${count + waiting} picks now, and the game has ${count} for you so far. Your other ${waiting === 1 ? 'pick waits' : `${waiting} picks wait`} until the game has more.`}
      </p>
      <ul className="mt-1">
        {IN_GAME.map(({ id, name, line }) => (
          <li key={id} className="border-t border-border/40 py-1 first:border-t-0">
            <label className="flex min-h-11 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0 accent-infinite-gold"
                checked={picked.includes(id)}
                disabled={picked.length >= count && !picked.includes(id)}
                onChange={() =>
                  setPicked((now) =>
                    now.includes(id) ? now.filter((other) => other !== id) : [...now, id],
                  )
                }
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-foreground">{name}</span>
                <span className="block text-sm text-foreground/90">{line}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <details className="text-foreground/90">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm underline">
          {NOT_IN_GAME.length} invocations are not in the game yet
        </summary>
        <ul className="space-y-1 pb-2 text-sm text-muted-foreground">
          {NOT_IN_GAME.map((invocation) => {
            const needs = invocationNeeds(invocation);
            return (
              <li key={invocation.id}>
                {invocation.name}
                {needs && ` (${needs})`}
              </li>
            );
          })}
        </ul>
      </details>
    </LevelChoiceForm>
  );
};
