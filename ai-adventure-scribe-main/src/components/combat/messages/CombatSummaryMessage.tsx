import { Shield } from 'lucide-react';
import React from 'react';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';

/**
 * Combat Summary Message Component
 * Displays end-of-combat summary with damage dealt, rounds, etc.
 * ⚡ Bolt: Wrapped in React.memo to prevent redundant re-renders of combat summaries
 * Extracted from CombatMessage.tsx
 */
export interface CombatSummaryProps {
  summary: {
    rounds: number;
    totalDamage: number;
    hits?: Array<{
      round: number;
      side: 'player' | 'npc';
      damage: number;
      label: string;
      toOwnSide?: true;
    }>;
    participants: Array<{ name: string; damageDealt: number; damageTaken: number; status: string }>;
    outcome: string;
  };
  timestamp?: string;
}

type CombatHit = NonNullable<CombatSummaryProps['summary']['hits']>[number];

/** Every round from the first to the last, in order, so a round where all attacks missed shows. */
function hitsByRound(
  rounds: number,
  hits: CombatHit[],
): Array<{ round: number; hits: CombatHit[] }> {
  const last = Math.max(rounds, ...hits.map((hit) => hit.round));
  return Array.from({ length: last }, (_, index) => ({
    round: index + 1,
    hits: hits.filter((hit) => hit.round === index + 1),
  }));
}

export const CombatSummaryMessage: React.FC<CombatSummaryProps> = React.memo(
  ({ summary, timestamp }) => {
    const hits = summary.hits ?? [];
    const foeDamage = hits
      .filter((hit) => hit.side === 'npc' && !hit.toOwnSide)
      .reduce((total, hit) => total + hit.damage, 0);
    return (
      // The card is light in every theme, so its ink is dark in every theme (#2133).
      <Card className="ir-combat-summary p-4 mb-2 bg-slate-50 text-slate-900 border-l-4 border-l-slate-500">
        <div className="flex items-center gap-2 mb-3">
          <div className="p-2 rounded-full text-white bg-slate-500">
            <Shield className="w-4 h-4" />
          </div>
          <span className="font-semibold">Combat Summary</span>
          {timestamp && <span className="text-xs text-muted-foreground ml-auto">{timestamp}</span>}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
          <div className="space-y-2">
            <div className="text-sm">
              <strong>Outcome:</strong> {summary.outcome}
            </div>
            <div className="text-sm">
              <strong>Rounds:</strong> {summary.rounds}
            </div>
            <div className="text-sm">
              <strong>Your side&apos;s Total Damage:</strong> {summary.totalDamage}
            </div>
            {hits.length > 0 && (
              <>
                <div className="text-sm">
                  <strong>Foes&apos; damage:</strong> {foeDamage}
                </div>
                <ul className="text-sm space-y-1" aria-label="Damage by round">
                  {hitsByRound(summary.rounds, hits).map(({ round, hits: roundHits }) =>
                    roundHits.length > 0 ? (
                      roundHits.map((hit, index) => (
                        <li key={`${round}-${index}`}>
                          <span>{hit.label}</span>
                          {` · ${hit.side === 'player' ? 'your side' : 'foes'} dealt ${hit.damage}`}
                          {hit.toOwnSide &&
                            (hit.side === 'player' ? ' to itself' : ' to themselves')}
                        </li>
                      ))
                    ) : (
                      <li key={round}>
                        <span>{`R${round}`}</span>
                        {' · no damage'}
                      </li>
                    ),
                  )}
                </ul>
              </>
            )}
          </div>
        </div>

        <Separator className="my-3" />

        <div className="space-y-2">
          <h4 className="font-medium text-sm mb-2">Participant Summary:</h4>
          {summary.participants.map((participant) => (
            <div
              key={participant.name}
              className="flex items-center justify-between p-2 bg-white rounded text-xs"
            >
              <span className="font-medium">{participant.name}</span>
              <div className="flex items-center gap-4">
                <span className="text-red-600">-{participant.damageTaken} HP</span>
                <span className="text-green-600">+{participant.damageDealt} DMG</span>
                <Badge variant="outline" className="text-xs text-inherit border-slate-400">
                  {participant.status}
                </Badge>
              </div>
            </div>
          ))}
        </div>
      </Card>
    );
  },
);

CombatSummaryMessage.displayName = 'CombatSummaryMessage';
