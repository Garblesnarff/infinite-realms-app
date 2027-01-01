import { useQuery } from '@tanstack/react-query';
import React from 'react';

import { issue1784Api } from '@/services/issue-1784-api';

interface BringingHero {
  id: string;
  name: string;
  level: number;
  gold_pieces?: number | null;
}

/** "level 5, 12 items and 340 gold". What is not known is left out. */
export function heroBringsLine(hero: BringingHero, items: number | undefined): string {
  const gold = hero.gold_pieces ?? 0;
  const parts = [
    `level ${hero.level}`,
    ...(items === undefined ? [] : [items === 1 ? '1 item' : `${items || 'no'} items`]),
    ...(gold > 0 ? [`${gold} gold`] : []),
  ];
  const last = parts.length > 1 ? ` and ${parts.pop()}` : '';
  return `What comes with ${hero.name}: ${parts.join(', ')}${last}.`;
}

/** A hero above the first level of the adventure finds its first fights easy (#2373). */
export function easyStartLine(level: number, levelRange: string | null | undefined): string | null {
  const from = Number(levelRange?.match(/\d+/)?.[0]);
  if (!from || level <= from) return null;
  return `This adventure starts at level ${from}, so the first fights can be easy.`;
}

/**
 * Said before a hero starts a new adventure (#2373): what he brings, and that he starts rested. The
 * server rests a hero at his first session of a campaign (`session-service.ts`, #1239).
 */
export const HeroBrings: React.FC<{
  hero: BringingHero;
  startsRested: boolean;
  /** Null when the page already says that the levels do not fit. */
  levelRange: string | null | undefined;
}> = ({ hero, startsRested, levelRange }) => {
  const { data: gear, isLoading } = useQuery({
    queryKey: ['own-hero-gear', hero.id],
    queryFn: () => issue1784Api.getCharacterEquipment(hero.id),
    // A hero can have found or sold things since the last look.
    refetchOnMount: 'always',
  });
  if (isLoading) return null;
  return (
    <p className="mt-2">
      {[
        heroBringsLine(hero, gear?.length),
        startsRested ? `${hero.name} starts rested.` : null,
        easyStartLine(hero.level, levelRange),
      ]
        .filter(Boolean)
        .join(' ')}
    </p>
  );
};
