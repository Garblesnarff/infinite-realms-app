import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import React from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { CampaignSessionsContent } from './CampaignSessionsContent';
import {
  continueOrResumeSession,
  resumeEndedSession,
  viewSessionEnding,
} from './continue-or-resume-session';
import { planHasPaidFeatures } from '../../../shared/plan-features';

import type { SessionListItem } from './SessionCard';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import ChronicleDialog from '@/features/game-session/components/game/chronicle/ChronicleDialog';
import { useToast } from '@/hooks/use-toast';
import { trpc } from '@/infrastructure/api';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

const PAGE_SIZE = 10;
// Session expiry times
// Free tier: 7 days
// Paid tier: 6 months (182 days)
const FREE_SESSION_EXPIRY_MS = 1000 * 60 * 60 * 24 * 7;
const PAID_SESSION_EXPIRY_MS = 1000 * 60 * 60 * 24 * 182;

const CampaignSessions: React.FC = () => {
  const { id: campaignId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { userPlan, user } = useAuth();

  const sessionExpiryMs = planHasPaidFeatures(userPlan)
    ? PAID_SESSION_EXPIRY_MS
    : FREE_SESSION_EXPIRY_MS;

  const isSessionExpired = React.useCallback(
    (session: SessionListItem) => {
      const start = session.start_time || session.created_at;
      if (!start) return false;
      const startTime = new Date(start).getTime();
      return Number.isFinite(startTime) ? Date.now() - startTime > sessionExpiryMs : false;
    },
    [sessionExpiryMs],
  );
  const [continuingId, setContinuingId] = React.useState<string | null>(null);
  const [resumingId, setResumingId] = React.useState<string | null>(null);
  const [chronicleSessionId, setChronicleSessionId] = React.useState<string | null>(null);

  const generateChronicle = trpc.chronicles.generate.useMutation();

  const { data, isLoading, isFetchingNextPage, fetchNextPage, hasNextPage, error } =
    useInfiniteQuery({
      queryKey: ['campaign', campaignId, 'sessions'],
      queryFn: async ({ pageParam = 0 }): Promise<SessionListItem[]> => {
        if (!campaignId) return [];
        const rows = await userDataApi.listSessions({
          campaignId,
          limit: PAGE_SIZE,
          offset: pageParam * PAGE_SIZE,
        });

        logger.debug('[CampaignSessions] Query results', {
          campaignId,
          pageParam,
          rowCount: rows?.length ?? 0,
        });

        return (rows ?? []) as SessionListItem[];
      },
      initialPageParam: 0,
      getNextPageParam: (lastPage, pages) =>
        lastPage.length === PAGE_SIZE ? pages.length : undefined,
      enabled: Boolean(campaignId),
      refetchInterval: 10_000,
    });

  // #1856: the campaign's length decides whether a finished session shows its ending. Same key as the hub's campaign query.
  const { data: campaign } = useQuery({
    queryKey: ['campaign', campaignId, user?.id],
    queryFn: () => userDataApi.getCampaign(campaignId as string),
    enabled: Boolean(campaignId) && Boolean(user?.id),
  });
  const isOneShot = campaign?.campaign_length === 'one-shot';

  // #1669: which of these sessions the hero can resume (the server decides; fallen and one-shot are left out).
  const { data: resumableRows } = useQuery({
    queryKey: ['campaign', campaignId, 'resumable-sessions'],
    queryFn: async (): Promise<Array<{ id: string }>> =>
      campaignId ? ((await userDataApi.listResumableSessions(campaignId)) ?? []) : [],
    enabled: Boolean(campaignId),
  });
  // #1691: undefined while the list is still loading, so no "Resume is off" reason shows before it loads.
  const resumableIds = React.useMemo(
    () => (resumableRows ? new Set(resumableRows.map((row) => row.id)) : undefined),
    [resumableRows],
  );

  const sessions = React.useMemo(() => {
    const flattened = data?.pages ? data.pages.flat() : [];
    logger.debug('[CampaignSessions] Flattened sessions', {
      pageCount: data?.pages?.length ?? 0,
      totalSessions: flattened.length,
    });
    return flattened;
  }, [data?.pages]);

  const openStartSession = React.useCallback(() => {
    if (!campaignId) {
      toast({
        title: 'Campaign not found',
        description: 'Select a campaign before starting a session.',
        variant: 'destructive',
      });
      return;
    }

    const params = new URLSearchParams(location.search);
    params.set('startSession', 'true');
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '' });
  }, [campaignId, location.pathname, location.search, navigate, toast]);

  /**
   * Handles both resuming active sessions and continuing completed sessions.
   * See continue-or-resume-session.ts for the resume/continue branching logic.
   */
  const handleContinue = React.useCallback(
    async (session: SessionListItem) => {
      if (!campaignId) return;

      const isExpired = isSessionExpired(session) || session.status === 'expired';

      await continueOrResumeSession({
        session,
        campaignId,
        isExpired,
        navigate,
        queryClient,
        toast,
        setContinuingId,
      });
    },
    [campaignId, navigate, queryClient, toast, isSessionExpired],
  );

  /** #1856: a finished one-shot opens its ending. No session is created. */
  const handleViewEnding = React.useCallback(
    (session: SessionListItem) => {
      if (!campaignId) return;
      viewSessionEnding({ session, campaignId, navigate });
    },
    [campaignId, navigate],
  );

  /** #1669: Resume session reopens this ended session (see resumeEndedSession). */
  const handleResume = React.useCallback(
    async (session: SessionListItem) => {
      if (!campaignId) return;
      await resumeEndedSession({
        session,
        campaignId,
        navigate,
        queryClient,
        toast,
        setResumingId,
      });
    },
    [campaignId, navigate, queryClient, toast],
  );

  return (
    <div className="mt-4 space-y-4">
      <ChronicleDialog
        sessionId={chronicleSessionId}
        open={!!chronicleSessionId}
        onClose={() => setChronicleSessionId(null)}
      />
      <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
        <div>
          <h2 className="text-xl font-semibold">Sessions</h2>
          <p className="text-muted-foreground text-sm">
            Review past sessions and continue your adventure right where you left off.
          </p>
        </div>
        <Button onClick={openStartSession} className="md:self-center">
          Start New Session
        </Button>
      </div>
      <CampaignSessionsContent
        isLoading={isLoading}
        error={error}
        sessions={sessions}
        openStartSession={openStartSession}
        isSessionExpired={isSessionExpired}
        handleContinue={handleContinue}
        continuingId={continuingId}
        resumableIds={resumableIds}
        onResume={handleResume}
        resumingId={resumingId}
        onViewChronicle={(id) => setChronicleSessionId(id)}
        onGenerateChronicle={(id) => generateChronicle.mutate({ sessionId: id })}
        userPlan={userPlan ?? undefined}
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        fetchNextPage={() => fetchNextPage()}
        isOneShot={isOneShot}
        onViewEnding={handleViewEnding}
      />
    </div>
  );
};

export default CampaignSessions;
