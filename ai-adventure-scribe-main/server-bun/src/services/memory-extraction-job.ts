import { createHash, randomUUID } from 'crypto';

import { AIUsageService } from './ai-usage-service.js';
import { LLMProviderService } from './llm-provider-service.js';
import {
  claimMemoryExtractionJob,
  completeMemoryExtractionJob,
  failExhaustedMemoryExtractionJobs,
  failMemoryExtractionJob,
  getMemoryExtractionJob,
  heartbeatMemoryExtractionJob,
  listRunnableMemoryExtractionJobs,
  markMemoryExtractionJobCharged,
  persistMemoryExtractionJob,
  persistMemoryExtractionJobWithinActiveCap,
  releaseMemoryExtractionJob,
  scrubTerminalMemoryExtractionPrompts,
  type MemoryExtractionJobRow,
} from './memory-extraction-job-store.js';
import { MemoryService } from './memory-service.js';
import {
  isMemoryTypeMenu,
  memoryTypeToStore,
  readsAsPerson,
} from '../../../shared/journal-fact-group';
import { alert } from '../lib/alerting.js';
import { logger } from '../lib/logger.js';

import type { NewMemory } from '../../../db/schema/index';

/**
 * Server-owned memory extraction (#2148).
 *
 * The browser used to wait on /v1/llm/extract for the model's text, then parse it and write
 * the memories itself. The model takes 13–44 s; the browser gave up at 10 s. Every result was
 * thrown away, so memory extraction had not run for any production turn (#2144).
 *
 * Now the route accepts the job and returns 202 at once, and this module finishes it: call the
 * model, parse, and write the rows. Nothing waits on it. The rows reach the next turn the way
 * memories always have — the client reads them from the DB.
 *
 * #846: the accepted job is persisted to memory_extraction_jobs before the 202, so a restart
 * (every deploy) loses nothing. On startup the server resumes pending jobs and reclaims
 * orphaned running ones, and the resume sweep repeats on an interval for the process's
 * whole lifetime — a running orphan is fresh at its replacement's startup sweep and only
 * turns stale 15 minutes later, so a one-shot sweep would strand it until a second restart.
 * Quota is charged when a job completes, never when it is accepted, so
 * a job that never runs is never charged — and completion wins a guarded status transition
 * first, so a raced job can never charge twice.
 */

export type MemoryExtractionKind = 'memories' | 'summary';

export interface MemoryExtractionJobInput {
  userId: string;
  plan: string;
  sessionId: string;
  campaignId?: string;
  characterId?: string;
  kind: MemoryExtractionKind;
  prompt: string;
  maxTokens: number;
  turn?: number;
}

/** How many executions a job gets before it is terminally failed. */
export const MAX_MEMORY_EXTRACTION_ATTEMPTS = 3;

/** Backoff between attempts: 30 s, 60 s. Timers are unref'd, so they never hold the process. */
export const MEMORY_EXTRACTION_RETRY_BASE_DELAY_MS = 30_000;

const ALLOWED_MEMORY_TYPES = new Set([
  'general',
  'npc',
  'location',
  'quest',
  'item',
  'event',
  'story_beat',
  'character_moment',
  'world_detail',
  'dialogue_gem',
  'atmosphere',
  'plot_point',
  'foreshadowing',
]);

// The prompt asks for 1–4. Anything past this is the model rambling, not memory.
const MAX_MEMORIES_PER_JOB = 10;

/**
 * Same rule as the client's normalizeMemoryType: first segment of "npc|location",
 * else general. A copied type menu (four or more allowed types) is not a type:
 * its first segment is npc, which filed actions as people (#1974).
 */
function normalizeType(value: unknown): string {
  if (isMemoryTypeMenu(value)) return 'general';
  const first = typeof value === 'string' ? value.split('|', 1)[0].trim() : '';
  return ALLOWED_MEMORY_TYPES.has(first) ? first : 'general';
}

/**
 * A menu echo is classified from the words: a named person stays npc, anything else is plot.
 * Any other type the model picked is kept, except that `location` and `npc` must fit the text
 * (#2079): the model typed narration and speech as places, and the Journal read them back.
 */
function typeFromExtraction(rawType: unknown, content: string): string {
  if (isMemoryTypeMenu(rawType)) return readsAsPerson(content) ? 'npc' : 'plot_point';
  return memoryTypeToStore(normalizeType(rawType), content);
}

function stripAssetTags(text: string): string {
  return text
    .replace(/\[ASSET:[^\]]+\]/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** The model is asked for 1–10, the live calculateImportance scale (#2283). */
function clampImportance(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 3;
  return Math.max(1, Math.min(10, Math.round(value)));
}

/**
 * #353: normalize text for verbatim-quote verification. The model is asked to
 * copy the quote verbatim from the exchange; normalization tolerates only
 * case, whitespace and typography (curly or straight quotes, dash kinds, an
 * ellipsis character), not paraphrase. DM text is typeset and models often
 * return plain ASCII for it, so without this a true fact was dropped (#318).
 * Both sides are normalized the same way, so no word can be added or changed.
 */
function normalizeForQuoteMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u00B4\u0060]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * #353: verify the model's `quote` actually appears in the extraction prompt
 * (which contains the exchange verbatim). A quote that isn't in the prompt is
 * a hallucinated grounding — the memory is dropped. Returns true when the
 * memory may be kept.
 */
function isQuoteGrounded(quote: unknown, prompt: string): boolean {
  // #353 FIX: a missing quote is not grounding — letting it pass would let the
  // model bypass the guard by omitting quotes. A ≤3-char quote grounds nothing
  // either (same bypass class). Fail closed: drop both like a hallucinated one.
  if (typeof quote !== 'string') return false;
  const normalized = normalizeForQuoteMatch(quote);
  if (normalized.length < 4) return false;
  return normalizeForQuoteMatch(prompt).includes(normalized);
}

/**
 * Turn the model's text into memory rows. The session and campaign come from the job, never
 * from the model's output: the prompt echoes a session id back, and trusting it would let the
 * model write into whatever session it names.
 */
export function parseExtractionText(
  text: string,
  job: Pick<
    MemoryExtractionJobInput,
    'sessionId' | 'campaignId' | 'characterId' | 'kind' | 'turn' | 'prompt'
  >,
  jobId: string,
): NewMemory[] {
  const base = { sessionId: job.sessionId, campaignId: job.campaignId };

  if (job.kind === 'summary') {
    const summary = text.trim();
    if (!summary) return [];
    return [
      {
        ...base,
        content: summary,
        type: 'story_beat',
        memoryType: 'campaign_summary',
        // 9 is the old 1-5 top (5) under the #2283 rescale, so new summaries rank with migrated ones.
        importance: 9,
        metadata: { source: 'periodic_summary', turn: job.turn, jobId },
      },
    ];
  }

  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    return [];
  }
  const list = (parsed as { memories?: unknown })?.memories;
  if (!Array.isArray(list)) return [];

  const rows: NewMemory[] = [];
  for (const item of list.slice(0, MAX_MEMORIES_PER_JOB)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const content = typeof raw.content === 'string' ? stripAssetTags(raw.content) : '';
    if (!content) continue;
    // #353: drop memories whose grounding quote isn't in the prompt. A fake
    // quote means the model hallucinated the names/dates in the content.
    if (!isQuoteGrounded(raw.quote, job.prompt)) {
      logger.warn({
        msg: 'memory_extraction.ungrounded_dropped',
        jobId,
        sessionId: job.sessionId,
        content: content.slice(0, 120),
        quote: typeof raw.quote === 'string' ? raw.quote.slice(0, 120) : null,
      });
      continue;
    }
    const modelMetadata =
      raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
        ? (raw.metadata as Record<string, unknown>)
        : {};
    rows.push({
      ...base,
      content,
      type: typeFromExtraction(raw.type, content),
      importance: clampImportance(raw.importance),
      emotionalTone: typeof raw.emotional_tone === 'string' ? raw.emotional_tone : null,
      metadata: {
        ...modelMetadata,
        ...(typeof raw.category === 'string' ? { category: raw.category } : {}),
        ...(typeof raw.quote === 'string' ? { quote: raw.quote } : {}),
        source: 'llm_extraction',
        jobId,
        ...(job.characterId ? { characterId: job.characterId } : {}),
      },
    });
  }
  return rows;
}

export interface MemoryExtractionOutcome {
  inserted: number;
  status: 'completed' | 'failed';
  /** Present when status is 'failed': the reason recorded on the job row. */
  error?: string;
}

/**
 * Run one extraction to completion. Never throws: this runs with no caller to throw to.
 *
 * Rows are written by a single multi-row INSERT after the model call succeeds and parses, so a
 * failed model call — or a failed write — leaves no partial rows behind.
 */
export async function runMemoryExtractionJob(
  jobId: string,
  input: MemoryExtractionJobInput,
): Promise<MemoryExtractionOutcome> {
  const startedAt = performance.now();
  const logBase = {
    jobId,
    sessionId: input.sessionId,
    kind: input.kind,
    turn: input.turn,
  };
  const elapsed = () => Math.round(performance.now() - startedAt);

  try {
    const result = await LLMProviderService.extract({
      prompt: input.prompt,
      maxTokens: input.maxTokens,
    });

    if (result.error) {
      alert('llm_extraction_degraded', { error: result.error });
      logger.warn({
        ...logBase,
        msg: 'memory_extraction.failed',
        stage: 'llm',
        error: result.error,
        durationMs: elapsed(),
      });
      return { inserted: 0, status: 'failed', error: result.error };
    }

    if (result.usage && result.provider) {
      await AIUsageService.recordProviderUsage({
        userId: input.userId,
        plan: input.plan,
        type: 'llm_system',
        provider: result.provider,
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        cachedInputTokens: result.usage.cachedInputTokens,
        cacheWriteTokens: result.usage.cacheWriteTokens,
      }).catch((error: unknown) => {
        logger.warn({
          ...logBase,
          msg: 'memory_extraction.usage_record_failed',
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }

    const rows = parseExtractionText(result.text ?? '', input, jobId);
    if (rows.length > 0) {
      await MemoryService.insert(rows, input.userId);
    }

    logger.info({
      ...logBase,
      msg: 'memory_extraction.completed',
      model: result.model,
      inserted: rows.length,
      textLength: typeof result.text === 'string' ? result.text.length : 0,
      durationMs: elapsed(),
    });
    return { inserted: rows.length, status: 'completed' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error({
      ...logBase,
      msg: 'memory_extraction.failed',
      stage: 'exception',
      error: message,
      durationMs: elapsed(),
    });
    return { inserted: 0, status: 'failed', error: message };
  }
}

// Jobs accepted but not yet finished in this process, with their execution promises.
const inFlightJobIds = new Set<string>();
const inFlightExecutions = new Map<string, Promise<MemoryExtractionOutcome>>();

export function inFlightMemoryExtractionJobs(): number {
  return inFlightJobIds.size;
}

function payloadHash(input: MemoryExtractionJobInput): string {
  const canonical = {
    sessionId: input.sessionId,
    campaignId: input.campaignId ?? null,
    characterId: input.characterId ?? null,
    kind: input.kind,
    prompt: input.prompt,
    maxTokens: input.maxTokens,
    turn: input.turn ?? null,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function rowToInput(row: MemoryExtractionJobRow, prompt: string): MemoryExtractionJobInput {
  return {
    userId: row.userId,
    plan: row.plan,
    sessionId: row.sessionId,
    campaignId: row.campaignId ?? undefined,
    characterId: row.characterId ?? undefined,
    kind: row.kind as MemoryExtractionKind,
    prompt,
    maxTokens: row.maxTokens,
    turn: row.turn ?? undefined,
  };
}

/** How many charge attempts a completed job gets before the leak is alerted. */
export const MAX_MEMORY_EXTRACTION_CHARGE_ATTEMPTS = 3;

/**
 * The three ways a charge attempt can end. 'ambiguous' is the dangerous one:
 * checkQuotaAndConsume threw — and a throw can mean the consume COMMITTED with
 * a lost ack (QuotaUnavailableError out of sql.begin after the insert landed).
 * Retrying an ambiguous charge can consume twice, so it is never retried: it
 * alerts instead. Only 'not-consumed' (a definite allowed:false — nothing was
 * written) is safe to retry.
 */
type ChargeOutcome = 'consumed' | 'not-consumed' | 'ambiguous';

/**
 * One charge attempt: consume the unit, then flag the row. The flag write is
 * best-effort — once the consume has landed, a failed flag write must not
 * trigger a retry (the retry would consume twice); the flag is diagnostic and
 * its own failure is logged on its own line.
 */
async function attemptCharge(
  claimed: MemoryExtractionJobRow,
  logBase: Record<string, unknown>,
  chargeAttempt: number,
): Promise<ChargeOutcome> {
  try {
    const quota = await AIUsageService.checkQuotaAndConsume({
      userId: claimed.userId,
      plan: claimed.plan,
      type: 'llm_system',
      units: 1,
    });
    if (!quota.allowed) {
      logger.warn({ ...logBase, msg: 'memory_extraction.charge_quota_exhausted', chargeAttempt });
      return 'not-consumed';
    }
  } catch (error: unknown) {
    logger.error({
      ...logBase,
      msg: 'memory_extraction.charge_ambiguous',
      chargeAttempt,
      error: error instanceof Error ? error.message : String(error),
    });
    return 'ambiguous';
  }
  await markMemoryExtractionJobCharged(claimed.id).catch((error: unknown) => {
    logger.error({
      ...logBase,
      msg: 'memory_extraction.charge_mark_failed',
      error: error instanceof Error ? error.message : String(error),
      note: 'quota was consumed; the charged flag is stale, do not re-charge',
    });
  });
  return 'consumed';
}

/** Surface an uncharged completed job. Completed + charged=false after this alert is an accounting fact, not a silent leak. */
function alertChargeFailed(
  claimed: MemoryExtractionJobRow,
  logBase: Record<string, unknown>,
  reason: string,
): void {
  logger.error({ ...logBase, msg: 'memory_extraction.charge_failed_alert', reason });
  alert('memory_extraction_charge_failed', {
    sessionId: claimed.sessionId,
    error: `job ${claimed.id} completed but its quota unit was not charged (${reason})`,
  });
}

/**
 * Retry a charge that definitely did not land (allowed:false — quota exhausted
 * between the accept pre-check and completion). Scheduled with backoff on an
 * unref'd timer, like execution retries. An ambiguous attempt (a throw) stops
 * the chain and alerts: the consume may already have landed, and a retry could
 * charge twice. When the safe attempts run out, the leak is alerted.
 */
function scheduleChargeRetry(
  claimed: MemoryExtractionJobRow,
  logBase: Record<string, unknown>,
  chargeAttempt: number,
): void {
  if (chargeAttempt >= MAX_MEMORY_EXTRACTION_CHARGE_ATTEMPTS) {
    alertChargeFailed(claimed, logBase, 'charge retries exhausted');
    return;
  }
  const delay = MEMORY_EXTRACTION_RETRY_BASE_DELAY_MS * chargeAttempt;
  logger.info({
    ...logBase,
    msg: 'memory_extraction.charge_retry_scheduled',
    chargeAttempt,
    delayMs: delay,
  });
  const timer = setTimeout(() => {
    void (async () => {
      const outcome = await attemptCharge(claimed, logBase, chargeAttempt + 1);
      if (outcome === 'not-consumed') scheduleChargeRetry(claimed, logBase, chargeAttempt + 1);
      if (outcome === 'ambiguous') {
        alertChargeFailed(claimed, logBase, 'charge outcome ambiguous after a throw; not retried');
      }
    })().catch((retryError: unknown) => {
      logger.error({
        ...logBase,
        msg: 'memory_extraction.charge_retry_crashed',
        error: retryError instanceof Error ? retryError.message : String(retryError),
      });
      scheduleChargeRetry(claimed, logBase, chargeAttempt + 1);
    });
  }, delay);
  // The charge must never hold the process open; uncharged rows are visible in the table.
  timer.unref?.();
}

/**
 * Execute one claimed job: run the extraction, then settle the row. Never throws —
 * every store call in the settle phase is guarded. How a row that goes back to
 * pending gets retried depends on which release put it there: a deliberate release
 * after a failed execution (attempts remaining) is scheduled for prompt re-claim
 * by the in-process retry timer below, but a settle failure is released by the
 * settle recovery with no execution-retry timer scheduled for the row — it waits
 * for a later resume sweep (normally the startup one), and if the recovery release
 * itself failed, the row stays 'running' and is picked up by that sweep's stale
 * reclaim once it is past the 15-minute stale window (subject to the attempts
 * cap) instead of being stranded there.
 *
 * The completed transition is guarded on status='running' and happens before the quota
 * charge, so a job that loses a race (shutdown release, a reclaiming process) is never
 * charged, and the job that won the transition charges exactly once.
 */
async function executeClaimedJob(
  claimed: MemoryExtractionJobRow,
): Promise<MemoryExtractionOutcome> {
  const logBase = { jobId: claimed.id, sessionId: claimed.sessionId, attempt: claimed.attempts };

  // Pending and running rows always keep their prompt; only a terminal transition
  // nulls it (#882). A null here breaks that invariant: fail the job loudly rather
  // than run it with an empty prompt, which would drop every memory unreported.
  const prompt = claimed.prompt;
  if (prompt === null) {
    logger.error({ ...logBase, msg: 'memory_extraction.prompt_missing' });
    await failMemoryExtractionJob(claimed.id, 'prompt missing').catch(() => {});
    return { inserted: 0, status: 'failed', error: 'prompt missing' };
  }

  // Idempotency: a previous execution may already have written this job's rows
  // (crash, or a shutdown release that lost the completion race below). Then there
  // is nothing to run — settle straight to completed; the charge still lands once.
  let alreadyWritten = false;
  try {
    alreadyWritten = await MemoryService.existsByExtractionJobId(claimed.id, claimed.sessionId);
  } catch (error: unknown) {
    logger.warn({
      ...logBase,
      msg: 'memory_extraction.dedup_check_failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const outcome = alreadyWritten
    ? { inserted: 0, status: 'completed' as const }
    : await runMemoryExtractionJob(claimed.id, rowToInput(claimed, prompt));

  const settle = async (fn: () => Promise<unknown>): Promise<boolean> => {
    try {
      await fn();
      return true;
    } catch (error: unknown) {
      logger.error({
        ...logBase,
        msg: 'memory_extraction.settle_failed',
        error: error instanceof Error ? error.message : String(error),
      });
      // Best-effort recovery: release back to pending for a later resume sweep; if this fails too, the stale reclaim is the backstop.
      await releaseMemoryExtractionJob(claimed.id, 'settle failed').catch(() => {});
      return false;
    }
  };

  if (outcome.status === 'completed') {
    let transitioned: boolean | null = null;
    await settle(async () => {
      transitioned = await completeMemoryExtractionJob(claimed.id, false);
    });
    if (transitioned === null) {
      // Settle failed ambiguously: the guarded UPDATE may have committed with a
      // lost ack. Read the row: only a completed row is owed a charge (the
      // charge never ran in this path), and only then schedule it.
      const current = await getMemoryExtractionJob(claimed.id).catch(() => null);
      if (current?.status === 'completed') {
        logger.warn({ ...logBase, msg: 'memory_extraction.settle_ambiguous_completed' });
        scheduleChargeRetry(claimed, logBase, 1);
      }
      // Otherwise the row did not complete: pending (the recovery release
      // landed) -> a later resume sweep reclaims it and its executor charges
      // once; still 'running' (the release failed too) -> the stale reclaim;
      // unreadable or gone -> nothing further happens here.
      return outcome;
    }
    if (!transitioned) {
      logger.warn({ ...logBase, msg: 'memory_extraction.complete_race_lost' });
      return outcome;
    }
    // This process owns the completed row: charge the unit now, exactly once.
    const charge = await attemptCharge(claimed, logBase, 1);
    if (charge === 'not-consumed') {
      // Definitely nothing consumed: safe to retry with backoff, then alert.
      scheduleChargeRetry(claimed, logBase, 1);
    } else if (charge === 'ambiguous') {
      // The consume may have landed despite the throw: never retry, alert.
      alertChargeFailed(claimed, logBase, 'charge outcome ambiguous after a throw; not retried');
    }
    return outcome;
  }

  const error = outcome.error ?? 'unknown failure';
  if (claimed.attempts < MAX_MEMORY_EXTRACTION_ATTEMPTS) {
    const released = await settle(() => releaseMemoryExtractionJob(claimed.id, error));
    if (!released) return outcome; // the settle recovery already attempted the release — no retry timer is scheduled on this path; a later resume sweep retries the row (via the stale reclaim if that release also failed)
    const delay = MEMORY_EXTRACTION_RETRY_BASE_DELAY_MS * claimed.attempts;
    logger.info({ ...logBase, msg: 'memory_extraction.retry_scheduled', delayMs: delay, error });
    const timer = setTimeout(() => {
      void claimAndExecuteById(claimed.id, 'pending').catch((retryError: unknown) => {
        logger.error({
          ...logBase,
          msg: 'memory_extraction.retry_crashed',
          error: retryError instanceof Error ? retryError.message : String(retryError),
        });
      });
    }, delay);
    // A retry must never hold the process open; a restart reclaims the row instead.
    timer.unref?.();
  } else {
    logger.warn({ ...logBase, msg: 'memory_extraction.attempts_exhausted', error });
    await settle(() => failMemoryExtractionJob(claimed.id, error));
    // Terminal failure is never charged: the job never completed.
  }
  return outcome;
}

/** How often a running job refreshes its heartbeat (#881). Far inside the stale window. */
export const MEMORY_EXTRACTION_HEARTBEAT_INTERVAL_MS = 60 * 1000;

/**
 * Timer and store seam for the heartbeat. Production uses the real timers and the
 * real store call; the fake-clock tests drive the interval by hand.
 */
export interface MemoryExtractionHeartbeatDeps {
  intervalMs: number;
  setInterval: (callback: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  beat: (id: string, attempts: number) => Promise<boolean>;
}

const liveHeartbeatDeps: MemoryExtractionHeartbeatDeps = {
  intervalMs: MEMORY_EXTRACTION_HEARTBEAT_INTERVAL_MS,
  setInterval: (callback, ms) => {
    const timer = setInterval(callback, ms);
    // A heartbeat must never hold the process open.
    timer.unref?.();
    return timer;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
  beat: heartbeatMemoryExtractionJob,
};

/**
 * Run one execution while refreshing its heartbeat (#881). The heartbeat is what
 * the stale-running reclaim reads, so a live execution keeps its claim however long
 * its model calls take, and a dead process stops beating and is reclaimed after the
 * stale window. The timer is cleared when the execution settles, success or not.
 */
export async function withMemoryExtractionHeartbeat<T>(
  claimed: Pick<MemoryExtractionJobRow, 'id' | 'attempts'>,
  run: () => Promise<T>,
  deps: MemoryExtractionHeartbeatDeps = liveHeartbeatDeps,
): Promise<T> {
  const handle = deps.setInterval(() => {
    deps.beat(claimed.id, claimed.attempts).then(
      (live) => {
        if (!live) {
          logger.warn({ msg: 'memory_extraction.heartbeat_lost', jobId: claimed.id });
        }
      },
      (error: unknown) => {
        logger.warn({
          msg: 'memory_extraction.heartbeat_failed',
          jobId: claimed.id,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  }, deps.intervalMs);
  try {
    return await run();
  } finally {
    deps.clearInterval(handle);
  }
}

/**
 * Claim a persisted job and start executing it, without awaiting the execution.
 * Returns { execution } when the claim landed — the execution is already
 * registered in the in-flight maps, so the shutdown settle covers it — or null
 * when another process holds the claim. Never throws: the claim is the only
 * fallible part and it runs first.
 *
 * The execution promise is WRAPPED in an object on purpose: an async function
 * that returns a promise adopts it, so a caller awaiting this function would
 * settle only when the execution finishes. Wrapped, the returned promise
 * settles as soon as the claim has COMMITTED — which is what lets the resume
 * drain await a page's claims (never the executions) before reading the next
 * page: a claimed row is out of the runnable set by then.
 */
async function claimAndStartById(
  jobId: string,
  expectedStatus: 'pending' | 'running',
): Promise<{ execution: Promise<MemoryExtractionOutcome> } | null> {
  let claimed: MemoryExtractionJobRow | null;
  try {
    claimed = await claimMemoryExtractionJob(jobId, expectedStatus);
  } catch (error: unknown) {
    logger.error({
      msg: 'memory_extraction.claim_failed',
      jobId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  if (!claimed) {
    logger.warn({ msg: 'memory_extraction.claim_lost', jobId });
    return null;
  }
  inFlightJobIds.add(claimed.id);
  const execution = withMemoryExtractionHeartbeat(claimed, () => executeClaimedJob(claimed));
  inFlightExecutions.set(claimed.id, execution);
  const cleanup = (): void => {
    inFlightJobIds.delete(claimed.id);
    inFlightExecutions.delete(claimed.id);
  };
  void execution.then(cleanup, cleanup);
  return { execution };
}

/**
 * Claim a persisted job and execute it, awaiting the outcome. Returns null
 * when another process holds the claim. Never throws.
 */
async function claimAndExecuteById(
  jobId: string,
  expectedStatus: 'pending' | 'running',
): Promise<MemoryExtractionOutcome | null> {
  const started = await claimAndStartById(jobId, expectedStatus);
  return started ? await started.execution : null;
}

/**
 * Thrown by startMemoryExtractionJob when the caller's burst cap is already
 * reached (#883): the accept is refused, no row is persisted, and nothing
 * executes. The route turns this into the same 402 its quota pre-check returns.
 */
export class MemoryExtractionBurstCapError extends Error {
  constructor(userId: string) {
    super(`memory extraction burst cap reached for user ${userId}`);
    this.name = 'MemoryExtractionBurstCapError';
  }
}

/**
 * Start a job: persist the row first, then execute it without waiting.
 * The row must exist before the 202 goes out, so a crash after the response
 * still leaves a resumable job. Throws when persistence fails — the route must
 * not 202 a job it could not store.
 *
 * With `opts.maxActiveJobs` (the accept path), the persist is the atomic
 * count-and-insert in the store: under the per-user advisory lock the active
 * count is rechecked at insert time, so concurrent accepts cannot both slip
 * past the burst cap. A cap refusal throws MemoryExtractionBurstCapError
 * before anything is logged as accepted or executed.
 */
export async function startMemoryExtractionJob(
  input: MemoryExtractionJobInput,
  opts?: { maxActiveJobs?: number },
): Promise<{
  jobId: string;
  done: Promise<MemoryExtractionOutcome>;
}> {
  const jobId = randomUUID();
  const row = {
    id: jobId,
    userId: input.userId,
    plan: input.plan,
    sessionId: input.sessionId,
    campaignId: input.campaignId ?? null,
    characterId: input.characterId ?? null,
    kind: input.kind,
    prompt: input.prompt,
    payloadHash: payloadHash(input),
    maxTokens: input.maxTokens,
    turn: input.turn ?? null,
    status: 'pending' as const,
    attempts: 0,
    charged: false,
    error: null,
  };
  const persisted =
    opts?.maxActiveJobs === undefined
      ? await persistMemoryExtractionJob(row)
      : await persistMemoryExtractionJobWithinActiveCap(row, opts.maxActiveJobs);
  if (!persisted) throw new MemoryExtractionBurstCapError(input.userId);
  logger.info({
    jobId,
    sessionId: input.sessionId,
    kind: input.kind,
    turn: input.turn,
    promptLength: input.prompt.length,
    msg: 'memory_extraction.accepted',
  });
  // The claim cannot lose here: nothing else knows the id yet. If it somehow
  // does, a sweep picks up the still-pending row so it is not stranded for the
  // process's whole lifetime.
  const done = claimAndExecuteById(persisted.id, 'pending')
    .then((outcome) => {
      if (outcome) return outcome;
      void resumePendingMemoryExtractionJobs();
      return { inserted: 0, status: 'failed' as const, error: 'claim lost' };
    })
    .catch((error: unknown) => {
      logger.error({
        msg: 'memory_extraction.execute_crashed',
        jobId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { inserted: 0, status: 'failed' as const, error: 'executor crashed' };
    });
  return { jobId, done };
}

/**
 * Most rows a single resume sweep start-claims. The sweep pages through the
 * runnable list until it runs dry; the cap bounds one sweep's work, and the
 * periodic sweep (below) continues the drain on its next tick.
 */
export const MAX_MEMORY_EXTRACTION_RESUME_PER_SWEEP = 1000;

/** How long a terminal row keeps its prompt before the resume sweep blanks it (#882). */
export const MEMORY_EXTRACTION_PROMPT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Resume jobs that survived a restart: anything still pending, plus running jobs whose
 * last transition went stale (their process died mid-execution). Called at startup by
 * the non-standby process and then on an interval for the process's whole lifetime
 * (see startMemoryExtractionResumeSweep). Never throws: a failed claim logs and the
 * sweep continues.
 */
export async function resumePendingMemoryExtractionJobs(limit = 100): Promise<{ resumed: number }> {
  let resumed = 0;
  // Rows that burned their whole attempts budget (a job that kept killing its
  // process mid-run) are terminally failed first, so resume never loops on them.
  try {
    const exhausted = await failExhaustedMemoryExtractionJobs();
    if (exhausted > 0) {
      logger.warn({ msg: 'memory_extraction.exhausted_failed', count: exhausted });
    }
  } catch (error: unknown) {
    logger.error({
      msg: 'memory_extraction.exhausted_sweep_failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }
  // Retention for terminal rows (#882): blank prompts on completed or failed rows past
  // the retention window, so rows that predate the transition scrub are cleaned too.
  try {
    const scrubbed = await scrubTerminalMemoryExtractionPrompts(
      new Date(Date.now() - MEMORY_EXTRACTION_PROMPT_RETENTION_MS),
    );
    if (scrubbed > 0) {
      logger.info({ msg: 'memory_extraction.prompts_scrubbed', count: scrubbed });
    }
  } catch (error: unknown) {
    logger.error({
      msg: 'memory_extraction.prompt_scrub_failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }
  // Page through the runnable rows until a page holds nothing new: a backlog
  // deeper than one page must not strand its tail for the rest of the process's
  // life. Rows this sweep already attempted are skipped — a claim that lost a
  // race or a row released mid-sweep must not spin the loop. Failure is
  // isolated per phase: a list error mid-drain ends the call with the count
  // resumed so far rather than throwing, and the next sweep retries the rest.
  const attempted = new Set<string>();
  while (attempted.size < MAX_MEMORY_EXTRACTION_RESUME_PER_SWEEP) {
    let rows: MemoryExtractionJobRow[];
    try {
      rows = await listRunnableMemoryExtractionJobs(limit);
    } catch (error: unknown) {
      logger.error({
        msg: 'memory_extraction.resume_list_failed',
        error: error instanceof Error ? error.message : String(error),
      });
      return { resumed };
    }
    const fresh = rows.filter((row) => !attempted.has(row.id));
    if (fresh.length === 0) break;
    // Bound this call's claims by the per-sweep cap; rows past the budget are
    // left for the next sweep.
    const claimable = fresh.slice(0, MAX_MEMORY_EXTRACTION_RESUME_PER_SWEEP - attempted.size);
    for (const row of fresh) attempted.add(row.id);
    // Await the page's CLAIMS before listing the next page — never the
    // executions, which stay detached and tracked by the in-flight maps. A
    // claim flips its row out of the runnable set; if the next page were read
    // before the claims commit, it could return this same page again, the
    // loop would see nothing fresh, and the backlog tail would go unattempted
    // until a later sweep.
    const claims: Promise<{ execution: Promise<MemoryExtractionOutcome> } | null>[] = [];
    for (const row of claimable) {
      if (inFlightJobIds.has(row.id)) continue;
      resumed += 1;
      claims.push(claimAndStartById(row.id, row.status === 'running' ? 'running' : 'pending'));
    }
    await Promise.allSettled(claims);
    if (claimable.length < fresh.length) break;
    if (rows.length < limit) break;
  }
  if (resumed > 0) {
    logger.info({ msg: 'memory_extraction.resumed', count: resumed });
  }
  return { resumed };
}

/**
 * How often the resume sweep repeats. A running job orphaned by a restart is
 * fresh at the replacement process's startup sweep — not yet stale — so the
 * one-shot startup sweep alone skips it, and without a repeat sweep it would
 * wait for a SECOND restart, unboundedly later (the deploy handoff makes this
 * deterministic: the standby is deleted only after the live process listens,
 * i.e. after its startup sweep has already passed the standby's fresh rows).
 * Five minutes keeps the worst case at the stale window plus one tick.
 */
export const MEMORY_EXTRACTION_RESUME_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

let resumeSweepInFlight = false;

/**
 * Repeat the resume sweep for the process's whole lifetime. Started once by
 * the non-standby process (index.ts), alongside the other sweeps; the startup
 * resume there is the boot run, so this only schedules the repeats. A slow
 * sweep is never started twice, and the timer is unref'd so it never holds
 * the process open.
 */
export function startMemoryExtractionResumeSweep(
  intervalMs = MEMORY_EXTRACTION_RESUME_SWEEP_INTERVAL_MS,
): ReturnType<typeof setInterval> {
  const tick = (): void => {
    if (resumeSweepInFlight) return;
    resumeSweepInFlight = true;
    void resumePendingMemoryExtractionJobs()
      .catch((error: unknown) => {
        logger.error({
          msg: 'memory_extraction.resume_sweep_failed',
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        resumeSweepInFlight = false;
      });
  };
  const interval = setInterval(tick, intervalMs);
  interval.unref?.();
  return interval;
}

/**
 * Shutdown hook (#846): give this process's in-flight executions a bounded chance
 * to finish before the process exits — and NEVER flip a still-running row back
 * to pending. A released row is claimable by the handoff process while this
 * process's model call is still live, and two live executors can both pass the
 * check-then-insert dedup and write duplicate memories. Rows still running at
 * exit stay 'running': their last transition goes stale and the next process reclaims
 * them once this process is provably dead. Bounded by the caller's race in
 * index.ts; never throws.
 */
export async function settleInFlightMemoryExtractionJobs(signal: string): Promise<void> {
  const executions = [...inFlightExecutions.values()];
  if (executions.length === 0) return;
  logger.warn({
    msg: 'memory_extraction.shutdown_settle',
    count: executions.length,
    signal,
    note: 'awaiting in-flight executions; unfinished rows stay running and are reclaimed after the stale window',
  });
  await Promise.allSettled(executions);
}
