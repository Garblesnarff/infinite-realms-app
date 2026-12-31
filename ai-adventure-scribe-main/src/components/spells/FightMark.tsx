import { Swords } from 'lucide-react';
import React from 'react';

import { worksInAFight } from '../../../shared/fight-spells';

const MARK = 'Works in a fight';

/** #2271: the small mark beside the name of a spell that a fight can use. */
export const FightMark: React.FC<{ spell: { id: string } | null | undefined }> = ({ spell }) =>
  spell && worksInAFight(spell.id) ? (
    <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 text-xs font-medium text-emerald-300">
      <Swords className="h-3 w-3 shrink-0" aria-hidden="true" />
      {MARK}
    </span>
  ) : null;

/** Says one time, above a list of spells, what the mark means. */
export const FightMarkLine: React.FC<{ className?: string }> = ({ className = 'text-sm' }) => (
  <p className={`text-muted-foreground ${className}`}>
    <Swords
      className="mr-1.5 inline h-3.5 w-3.5 align-[-2px] text-emerald-300"
      role="img"
      aria-label={MARK}
    />
    For now, only spells with this mark can be cast in a fight. The others work in the story.
  </p>
);
