import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import React from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { CampaignSessionsContent } from './CampaignSessionsContent';
import {
  continueOrResumeSession,
  resumeEndedSession,
  viewSessionEnding,
} from './continue-or-resume-session';

import type { SessionListItem } from './SessionCard';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import ChronicleDialog from '@/features/game-session/components/game/chronicle/ChronicleDialog';
import { CHRONICLE_PARAM } from '@/features/own-hero/legend-goal';
import { useToast } from '@/hooks/use-toast';
import { trpc } from '@/infrastructure/api';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

const PAGE_SIZE = 10;

const CampaignSessions: React.FC = () => {
  const { id: campaignId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { userPlan, user } = useAuth();
  const [continuingId, setContinuingId] = React.useState<string | null>(null);
  const [resumingId, setResumingId] = React.useState<string | null>(null);
  const [chronicleSessionId, setChronicleSessionId] = React.useState<string | null>(
    // The way back from the plan page opens the chronicle that he was reading (#2393).
    () => new URLSearchParams(location.search).get(CHRONICLE_PARAM),
  );

  const generateChronicle = trpc.chronicles.generate.useMutation();

  const {
    data,
    isLoading,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
    error,
    isFetchNextPageError,
  } = useInfiniteQuery({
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

  // An address can name a session that is not in this campaign. The one that he was reading can be
  // on a later page (#2393).
  const isKnownChronicle = sessions.some((session) => session.id === chronicleSessionId);
  React.useEffect(() => {
    if (!chronicleSessionId || isKnownChronicle || !data || isFetchingNextPage) return;
    // A page that cannot be read is not asked for again and again: the list has its own button.
    if (hasNextPage && !isFetchNextPageError) void fetchNextPage();
    else setChronicleSessionId(null);
  }, [
    chronicleSessionId,
    isKnownChronicle,
    data,
    isFetchingNextPage,
    hasNextPage,
    isFetchNextPageError,
    fetchNextPage,
  ]);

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

      await continueOrResumeSession({
        session,
        campaignId,
        navigate,
        queryClient,
        toast,
        setContinuingId,
      });
    },
    [campaignId, navigate, queryClient, toast],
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
        open={isKnownChronicle}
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
        handleContinue={handleContinue}
        continuingId={continuingId}
        resumableIds={resumableIds}
        onResume={handleResume}
        resumingId={resumingId}
        onViewChronicle={(id) => setChronicleSessionId(id)}
        onGenerateChronicle={async (id) => {
          await generateChronicle.mutateAsync({ sessionId: id });
          await queryClient.invalidateQueries({ queryKey: ['campaign', campaignId, 'sessions'] });
        }}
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
