import { format, formatDistanceToNow } from 'date-fns';
import React from 'react';

import { chroniclePhase } from './chronicle-phase';
import { SessionChronicleActions } from './SessionChronicleActions';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn, stripAssetTags } from '@/lib/utils';

export type SessionStatusType = 'active' | 'completed' | 'expired' | 'ending' | null;

export interface SessionListItem {
  id: string;
  session_number: number | null;
  /** #1592: the campaign-local number, ranked on the server over the user's own sessions. */
  display_session_number?: number | null;
  status: SessionStatusType;
  start_time: string | null;
  end_time: string | null;
  summary: string | null;
  current_scene_description: string | null;
  turn_count: number | null;
  created_at: string | null;
  character: {
    id: string;
    name: string | null;
    image_url?: string | null;
  } | null;
  session_chronicles?: Array<{
    id: string;
    status: string;
    chapter_title: string | null;
    share_token: string | null;
  }>;
}

interface SessionCardProps {
  session: SessionListItem;
  displaySessionNumber?: number;
  expired: boolean;
  onContinue: (session: SessionListItem) => void;
  continuing?: boolean;
  onViewChronicle?: (sessionId: string) => void;
  onGenerateChronicle?: (sessionId: string) => void;
  userPlan?: string;
  /** #1669: this completed session can be resumed; shows Start new session and Resume session. */
  canResume?: boolean;
  onResume?: (session: SessionListItem) => void;
  resuming?: boolean;
  /** #1669: why Resume is off for this ended session, shown under the button. */
  resumeOffReason?: string;
  /** #1856: the campaign is a one-shot. Its completed session shows its ending, not a new session. */
  isOneShot?: boolean;
  onViewEnding?: (session: SessionListItem) => void;
}

const statusStyles: Record<string, string> = {
  active: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  ending: 'bg-infinite-gold/15 text-infinite-gold border-infinite-gold/30',
  completed: 'bg-infinite-teal/15 text-infinite-teal border-infinite-teal/30',
  expired: 'bg-muted text-muted-foreground border-border',
};

const statusLabels: Record<string, string> = {
  active: 'Active',
  ending: 'Ending',
  completed: 'Completed',
  expired: 'Expired',
};

const SessionCard: React.FC<SessionCardProps> = ({
  session,
  displaySessionNumber,
  expired,
  onContinue,
  continuing,
  onViewChronicle,
  onGenerateChronicle,
  userPlan,
  canResume,
  onResume,
  resuming,
  resumeOffReason,
  isOneShot,
  onViewEnding,
}) => {
  // QA-011: an expired active session must not read Active (the overview hides Resume for it).
  const statusKey =
    session.status === 'active' && expired ? 'expired' : (session.status ?? 'completed');
  const badgeClass = statusStyles[statusKey] ?? statusStyles.completed;
  const badgeLabel = statusLabels[statusKey] ?? 'Completed';

  const startedAt = session.start_time || session.created_at;
  const endedAt = session.end_time;

  const startedAgo = startedAt
    ? formatDistanceToNow(new Date(startedAt), { addSuffix: true })
    : 'Unknown start';
  const endedAgo = endedAt ? formatDistanceToNow(new Date(endedAt), { addSuffix: true }) : null;

  const characterName = session.character?.name ?? 'Unknown Character';
  const characterInitials = characterName
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const recapText =
    stripAssetTags(session.summary?.trim()) ||
    stripAssetTags(session.current_scene_description?.trim()) ||
    'No summary recorded yet.';

  const continueDisabled = !session.character?.id || continuing;

  // Determine button label and variant based on session state
  // Active sessions can be "Resumed" (reopened without creating new session)
  // Completed/expired sessions require "Continue" (creates new continuation session)
  const isResumable = session.status === 'active' && !expired;
  // #1856: a finished one-shot is over. Its card opens the ending; it never makes a new session.
  const showEnding = Boolean(isOneShot && session.status === 'completed');
  const buttonLabel = isResumable
    ? 'Resume Session'
    : showEnding
      ? 'View the ending'
      : 'Continue Session';
  const buttonVariant = isResumable ? 'default' : 'outline';
  const helperText = isResumable
    ? 'Resume where you left off'
    : showEnding
      ? 'See how this adventure ended'
      : 'Create continuation session';
  // #1669: an ended session the hero can resume is offered two different things.
  const twoChoices = Boolean(canResume && onResume && session.status === 'completed');
  const writingChronicle = chroniclePhase(session) === 'writing';

  return (
    <Card className="p-4 md:p-5 shadow-sm border border-border">
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="flex flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Badge className={cn('border', badgeClass)}>{badgeLabel}</Badge>
            <span className="text-sm font-semibold text-foreground">
              Session {displaySessionNumber ?? session.display_session_number ?? '—'}
            </span>
            {startedAt && (
              <span className="text-sm text-muted-foreground">Started {startedAgo}</span>
            )}
            {endedAgo && (
              <span className="text-sm text-muted-foreground">&bull; Ended {endedAgo}</span>
            )}
            {session.turn_count != null && (
              <span className="text-sm text-muted-foreground">
                &bull; {session.turn_count} turns
              </span>
            )}
          </div>

          <div className="space-y-2">
            <p className="text-base font-medium text-foreground">{recapText}</p>
            {startedAt && (
              <p className="text-xs text-muted-foreground">
                {format(new Date(startedAt), 'PPP p')}
              </p>
            )}
          </div>

          <div className="flex items-center gap-3 pt-1">
            <Avatar className="h-10 w-10">
              {session.character?.image_url ? (
                <AvatarImage src={session.character.image_url} alt={characterName} />
              ) : null}
              <AvatarFallback>{characterInitials || 'PC'}</AvatarFallback>
            </Avatar>
            <div>
              <p className="text-sm font-semibold text-foreground">{characterName}</p>
              <p className="text-xs text-muted-foreground">Linked character</p>
            </div>
          </div>
        </div>

        {!writingChronicle && (
          <div className="flex w-full flex-col items-stretch gap-2 md:w-auto md:items-end">
            {twoChoices ? (
              <>
                <Button
                  onClick={() => onContinue(session)}
                  disabled={continueDisabled}
                  variant="outline"
                  className="min-h-11 w-full md:w-44"
                >
                  {continuing ? 'Starting...' : 'Start new session'}
                </Button>
                <Button
                  onClick={() => onResume?.(session)}
                  disabled={continueDisabled || Boolean(resuming)}
                  className="min-h-11 w-full md:w-44"
                >
                  {resuming ? 'Resuming...' : 'Resume session'}
                </Button>
                <p className="text-xs text-muted-foreground text-center md:text-right">
                  Start new keeps the scene in a new session. Resume reopens this one with its chat
                  and story.
                </p>
              </>
            ) : (
              <Button
                onClick={() =>
                  showEnding && onViewEnding ? onViewEnding(session) : onContinue(session)
                }
                disabled={continueDisabled}
                variant={buttonVariant as 'default' | 'outline'}
                className="min-h-11 w-full md:w-44"
              >
                {continuing && !showEnding ? 'Continuing...' : buttonLabel}
              </Button>
            )}
            {!continueDisabled && !continuing && !twoChoices && (
              <p className="text-xs text-muted-foreground text-center md:text-right">
                {helperText}
              </p>
            )}
            {continueDisabled && !session.character?.id && (
              <p className="text-xs text-destructive/80 text-center md:text-right">
                Character missing. Reassign before continuing.
              </p>
            )}
            {resumeOffReason && !twoChoices && session.status === 'completed' && (
              <p className="text-xs text-muted-foreground text-center md:text-right">
                {resumeOffReason}
              </p>
            )}
            {expired && session.status === 'active' && (
              <p className="text-xs text-muted-foreground text-center md:text-right">
                Session expired. Continuing will create a new session.
              </p>
            )}
          </div>
        )}
      </div>

      {(session.status === 'completed' || session.status === 'expired') && (
        <SessionChronicleActions
          session={session}
          userPlan={userPlan}
          onViewChronicle={onViewChronicle}
          onGenerateChronicle={onGenerateChronicle}
        />
      )}
    </Card>
  );
};

export default SessionCard;
