import React from 'react';

import { chroniclePhase } from './chronicle-phase';
import { type SessionListItem } from './SessionCard';
import { planHasPaidFeatures } from '../../../shared/plan-features';

import { Button } from '@/components/ui/button';
import {
  shareChronicle,
  unshareChronicle,
} from '@/features/game-session/components/game/chronicle/chronicleShareApi';

interface SessionChronicleActionsProps {
  session: SessionListItem;
  userPlan?: string;
  onViewChronicle?: (sessionId: string) => void;
  onGenerateChronicle?: (sessionId: string) => void;
}

export const SessionChronicleActions: React.FC<SessionChronicleActionsProps> = ({
  session,
  userPlan,
  onViewChronicle,
  onGenerateChronicle,
}) => {
  const phase = chroniclePhase(session);
  const chronicle =
    phase === 'writing'
      ? session.session_chronicles?.find((row) => row.status === 'generating')
      : phase === 'ready'
        ? session.session_chronicles?.find((row) => row.status === 'ready')
        : undefined;
  const isPro = planHasPaidFeatures(userPlan);
  const [shareStatus, setShareStatus] = React.useState('');
  const [revoked, setRevoked] = React.useState(false);
  const [isMutating, setIsMutating] = React.useState(false);

  const handleShareLink = async (): Promise<void> => {
    if (!chronicle || isMutating) return;
    setIsMutating(true);
    try {
      const token = await shareChronicle(chronicle.id);
      setRevoked(false);
      const url = `${window.location.origin}/chronicle/${token}`;
      try {
        await navigator.clipboard.writeText(url);
        setShareStatus('Link copied!');
      } catch {
        setShareStatus(`Copy this link: ${url}`);
      }
    } catch (error) {
      if ((error as { status?: number } | undefined)?.status === 409) {
        setShareStatus('Write the full chronicle before sharing.');
      } else {
        setShareStatus('Could not share. Try again.');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleTurnLinkOff = async (): Promise<void> => {
    if (!chronicle || isMutating) return;
    setIsMutating(true);
    try {
      await unshareChronicle(chronicle.id);
      setRevoked(true);
      setShareStatus('Link turned off');
    } catch {
      setShareStatus('Could not turn the link off. Try again.');
    } finally {
      setIsMutating(false);
    }
  };

  const showShare = isPro;
  const showTurn = !revoked && (isPro || !!chronicle?.share_token);

  return (
    <div className="mt-3 pt-3 border-t border-border">
      {phase === 'ready' && chronicle ? (
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            size="sm"
            variant="ghost"
            className="text-infinite-gold hover:text-infinite-gold/80 h-7 px-2 text-xs"
            onClick={() => onViewChronicle?.(session.id)}
          >
            📖 Read Chronicle
          </Button>
          {showShare && (
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground h-11 px-2 text-xs"
              onClick={handleShareLink}
              disabled={isMutating}
            >
              Share link
            </Button>
          )}
          {showTurn && (
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground h-11 px-2 text-xs"
              onClick={handleTurnLinkOff}
              disabled={isMutating}
            >
              Turn link off
            </Button>
          )}
          {(showShare || showTurn || shareStatus) && (
            <span role="status" aria-live="polite" className="text-xs text-muted-foreground">
              {shareStatus}
            </span>
          )}
        </div>
      ) : phase === 'writing' ? (
        <p role="status" className="text-xs text-infinite-gold">
          Writing chronicle…
        </p>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground h-7 px-2 text-xs"
          onClick={() => onGenerateChronicle?.(session.id)}
        >
          {isPro ? '✨ Generate Chronicle' : '📝 Generate Summary'}
        </Button>
      )}
    </div>
  );
};
