import { ChevronRight, ScrollText } from 'lucide-react';
import React from 'react';
import { useLocation } from 'react-router-dom';

import { END_LEGEND_BUTTON } from './TakeHeroOffer';
import { planHasPaidFeatures } from '../../../../../../shared/plan-features';
import { ShareChronicle } from '../chronicle/ShareChronicle';

import { chronicleRefetchInterval } from '@/components/chronicles/ChronicleViewer';
import { Button } from '@/components/ui/button';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { SmallPicture } from '@/features/campaigns/table/SmallPicture';
import { END_CHRONICLE_HASH } from '@/features/own-hero/legend-goal';
import { LegendPlanLink } from '@/features/own-hero/LegendPlanLink';
import { isFreePlan } from '@/features/session-start/use-free-hero-adventures';
import { trpc } from '@/infrastructure/api';

/** How far the chronicle of the end is. A chapter from before the end does not count (#2373). */
const endStatus = (
  chronicle: { status: string | null; olderThanEnd?: 'none' | 'failed' | null } | null | undefined,
): string | null =>
  chronicle?.olderThanEnd
    ? chronicle.olderThanEnd === 'failed'
      ? 'failed'
      : null
    : (chronicle?.status ?? null);

/** The chapter from before the end, while the end has no chronicle of its own (#2373). */
const EarlierChapter: React.FC<{ title: string | null; text: string }> = ({ title, text }) => {
  const [open, setOpen] = React.useState(false);
  return (
    <section className="border-t border-white/10 pt-3">
      <Button
        type="button"
        variant="outline"
        aria-expanded={open}
        className="h-auto min-h-11 max-w-full whitespace-normal break-words text-left"
        onClick={() => setOpen(!open)}
      >
        {open
          ? 'Close the earlier chapter'
          : `Read the earlier chapter${title ? `: ${title}` : ''}`}
      </Button>
      {open && (
        <p className="ir-narr mt-3 whitespace-pre-wrap text-base leading-relaxed text-white/90">
          {text}
        </p>
      )}
    </section>
  );
};

/**
 * Under the short chronicle, which was written while the player was on Free (#2393). A Legend writes
 * the full one, as in the Sessions tab: one press is one call. A Free player reads that there is one.
 */
const AfterShortChronicle: React.FC<{ onWrite: () => void }> = ({ onWrite }) => {
  const plan = useOptionalAuth()?.userPlan;
  const { pathname, search } = useLocation();
  if (planHasPaidFeatures(plan)) {
    return (
      <div className="border-t border-white/10 pt-4">
        <p className="ir-end-body mb-3 text-[15px] leading-relaxed text-white/75">
          This is the short chronicle. The full one tells the whole tale, with a picture. It takes a
          minute or two.
        </p>
        <Button type="button" className="ir-gold-button min-h-11" onClick={onWrite}>
          Write the full chronicle
        </Button>
      </div>
    );
  }
  if (!isFreePlan(plan)) return null;
  return (
    <div className="border-t border-white/10 pt-4">
      <p className="ir-end-body text-[15px] leading-relaxed text-white/75">
        This is the short chronicle. Legend writes the whole tale, with a picture and a link that
        you can share.
      </p>
      <LegendPlanLink
        goal={`${pathname}${search}${END_CHRONICLE_HASH}`}
        className={`${END_LEGEND_BUTTON} mt-3 md:w-auto md:px-6`}
      />
    </div>
  );
};

/**
 * The chronicle of a finished story. Reads the session's chronicle and writes one on request;
 * the write is the same `chronicles.generate` the chronicle dialog uses.
 */
export const StoryChronicle: React.FC<{ sessionId: string }> = ({ sessionId }) => {
  const utils = trpc.useUtils();
  const paid = planHasPaidFeatures(useOptionalAuth()?.userPlan);
  const { data: chronicle, isLoading } = trpc.chronicles.getBySessionId.useQuery(
    { sessionId },
    { refetchInterval: chronicleRefetchInterval },
  );
  const generate = trpc.chronicles.generate.useMutation({
    onSuccess: () => utils.chronicles.getBySessionId.invalidate({ sessionId }),
  });
  const write = (): void => {
    generate.mutate({ sessionId });
  };
  const status = endStatus(chronicle);
  const earlier =
    chronicle?.olderThanEnd && chronicle.status === 'ready' && chronicle.chronicleText ? (
      <EarlierChapter title={chronicle.chapterTitle} text={chronicle.chronicleText} />
    ) : null;
  if (isLoading) {
    return <p className="py-5 text-sm text-muted-foreground">Loading the chronicle…</p>;
  }
  if (generate.isPending || status === 'generating') {
    return (
      <div role="status" className="space-y-3 py-5">
        <p className="text-base text-white/85">Writing the chronicle…</p>
        <div aria-hidden="true" className="ir-end-pulse h-1.5 w-full rounded-full bg-white/10" />
      </div>
    );
  }
  if (generate.isError || status === 'failed') {
    return (
      <div className="space-y-4 py-5">
        <div role="alert" className="space-y-2">
          <p className="text-base font-semibold text-white/90">
            The chronicle could not be written.
          </p>
          <p className="text-sm text-white/65">Your story is safe. Try again in a moment.</p>
          <Button type="button" variant="outline" className="min-h-11" onClick={write}>
            Try again
          </Button>
        </div>
        {earlier}
        {/* The short one stays when the full one could not be written (#2393). */}
        {!chronicle?.olderThanEnd && chronicle?.chronicleText && (
          <p className="ir-narr whitespace-pre-wrap text-base leading-relaxed text-white/90">
            {chronicle.chronicleText}
          </p>
        )}
      </div>
    );
  }
  if (status === 'ready') {
    return (
      <article className="space-y-3 py-5">
        <p className="ir-display text-xs font-semibold uppercase tracking-[1.5px] text-infinite-gold">
          Chronicle
        </p>
        {chronicle?.chapterTitle && (
          <h2 className="ir-display text-2xl text-infinite-gold-light">{chronicle.chapterTitle}</h2>
        )}
        {chronicle?.illustrationUrl && (
          <SmallPicture
            source={chronicle.illustrationUrl}
            pixels={[1200, 1200]}
            resize="contain"
            alt={`Illustration for ${chronicle.chapterTitle ?? 'the chronicle'}`}
            className="block h-auto w-full rounded-md"
          />
        )}
        {chronicle?.chronicleText && (
          <p className="ir-narr whitespace-pre-wrap text-base leading-relaxed text-white/90">
            {chronicle.chronicleText}
          </p>
        )}
        {!chronicle?.chapterTitle && <AfterShortChronicle onWrite={write} />}
        {chronicle?.id && chronicle.chapterTitle && paid && (
          <ShareChronicle chronicleId={chronicle.id} />
        )}
      </article>
    );
  }
  return (
    <div className="space-y-3 py-5">
      <p className="ir-display text-lg text-infinite-gold-light">No chronicle yet</p>
      <p className="text-base leading-relaxed text-white/75">
        A chronicle turns the log into a short tale. It takes about half a minute.
      </p>
      <Button type="button" className="ir-gold-button min-h-11" onClick={write}>
        Write the chronicle
      </Button>
      {earlier}
    </div>
  );
};

/** #2373: the end screen names the chronicle, says how far it is, and leads to it. */
export const ChronicleWay: React.FC<{ sessionId: string; onOpen: () => void }> = ({
  sessionId,
  onOpen,
}) => {
  const { data: chronicle, isLoading } = trpc.chronicles.getBySessionId.useQuery(
    { sessionId },
    { refetchInterval: chronicleRefetchInterval },
  );
  const paid = planHasPaidFeatures(useOptionalAuth()?.userPlan);
  if (isLoading) return null;
  const status = endStatus(chronicle);
  if (status === 'generating') {
    return (
      <div
        role="status"
        data-testid="end-screen-chronicle"
        className="ir-end-card mt-3 rounded-[10px] border border-white/10 bg-black/20 px-4 py-3 text-left"
      >
        <p className="ir-end-body text-[15px] font-bold text-white/85">
          The chronicle of this story is being written…
        </p>
        <p className="ir-end-muted mt-0.5 text-sm text-white/65">
          This can take a minute or two. You can leave: it is kept with the session.
        </p>
        <div
          aria-hidden="true"
          className="ir-end-pulse mt-2.5 h-1.5 w-full rounded-full bg-white/10"
        />
      </div>
    );
  }
  const [label, detail] =
    status === 'ready'
      ? [
          'Read the chronicle',
          chronicle?.chapterTitle ??
            (paid ? 'This is the short one. You can write the full one there.' : null),
        ]
      : status === 'failed'
        ? ['The chronicle could not be written', 'Open it to try again.']
        : ['Write the chronicle', 'It turns your story into a short tale.'];
  return (
    <button
      type="button"
      data-testid="end-screen-chronicle"
      className="ir-end-gbtn mt-3 flex min-h-12 w-full items-center gap-2.5 rounded-[10px] border border-white/20 bg-transparent px-4 py-2 text-left"
      onClick={onOpen}
    >
      <ScrollText aria-hidden="true" className="h-5 w-5 shrink-0 text-[#d5b070]" />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-bold text-foreground">{label}</span>
        {detail && (
          <span className="ir-end-muted block break-words text-sm font-normal text-white/65">
            {detail}
          </span>
        )}
      </span>
      <ChevronRight aria-hidden="true" className="h-[18px] w-[18px] shrink-0 text-white/65" />
    </button>
  );
};
