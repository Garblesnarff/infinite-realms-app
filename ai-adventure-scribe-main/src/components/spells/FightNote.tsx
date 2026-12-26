import React from 'react';

import { fightNote } from '../../../shared/fight-spells';

/** #2271: says, where a spell is chosen, prepared or read, that a fight cannot use it. */
export const FightNote: React.FC<{
  spell: { id: string; casting_time?: string | null } | null | undefined;
  className?: string;
}> = ({ spell, className = 'text-xs' }) => {
  const note = spell && fightNote({ id: spell.id, castingTime: spell.casting_time });
  return note ? (
    <span className={`block italic text-muted-foreground ${className}`}>{note}</span>
  ) : null;
};
