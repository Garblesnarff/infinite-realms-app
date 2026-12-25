import { beforeEach, describe, expect, it, mock } from 'bun:test';

// #2148: the server finishes a memory extraction on its own. No test here has a client
// waiting on anything — runMemoryExtractionJob is called directly, the way the route's
// fire-and-forget start calls it.

type ExtractResult = {
  text?: string;
  error?: string;
  provider?: string;
  model?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    cacheWriteTokens?: number;
  };
};

let extractResult: ExtractResult = {};
let insertError: Error | null = null;
const insertCalls: Array<{ rows: Array<Record<string, unknown>>; userId: string }> = [];
const alerts: string[] = [];
const usageCalls: unknown[] = [];
const warnings: Array<Record<string, unknown>> = [];
// When set, the model call waits for it, so a test can hold jobs in flight.
let extractGate: Promise<void> | null = null;

// #846: in-memory stand-in for memory_extraction_jobs, with the same guarded
// claim semantics as the real store (a claim only wins on the expected status,
// and a running claim only wins when the heartbeat is stale).
const STALE_MS = 15 * 60 * 1000;
const jobRows = new Map<string, Record<string, any>>();
// Fault injection for the settle-phase tests: when true, the next
// completeMemoryExtractionJob call throws (a transient DB error).
let completeThrowsOnce = false;
// When true, the next completeMemoryExtractionJob mutates the row to completed
// and then throws — a committed transition with a lost ack.
let completeAmbiguous = false;
// Fault/latency injection for the resume-drain tests (#846): a claim that
// takes this long to land (the real store's UPDATE is async; the in-memory
// mock otherwise applies it synchronously and hides the visibility race),
// and a 1-based listRunnable call number that throws instead of returning.
let claimDelayMs = 0;
let listRunnableCalls = 0;
let listRunnableFailOnCall = 0;
const row = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  userId: 'user-1',
  plan: 'free',
  sessionId: SESSION,
  campaignId: CAMPAIGN,
  characterId: 'char-1',
  kind: 'memories',
  prompt: 'extract: Sergeant Vance guards the gate. The bridge is out. memory',
  payloadHash: 'a'.repeat(64),
  maxTokens: 1000,
  turn: null,
  status: 'pending',
  attempts: 0,
  charged: false,
  error: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  completedAt: null,
  ...overrides,
});
mock.module('../memory-extraction-job-store.js', () => ({
  STALE_RUNNING_JOB_MS: STALE_MS,
  MAX_MEMORY_EXTRACTION_JOB_ATTEMPTS: 3,
  // #882: the real store nulls terminal prompts and blanks old ones; these suites do not check the retention sweep.
  scrubTerminalMemoryExtractionPrompts: async () => 0,
  // #881: the executor refreshes the heartbeat on a timer; these suites do not exercise it.
  heartbeatMemoryExtractionJob: async () => true,
  persistMemoryExtractionJob: async (r: Record<string, unknown>) => {
    const stored = { ...row(r.id as string), ...r };
    jobRows.set(stored.id, stored);
    return { ...stored };
  },
  // #883: the real store recounts under a per-user advisory lock at insert
  // time and returns null at the cap; this Map is single-threaded, so a plain
  // count carries the same semantics. These suites never pass a cap — the job
  // module only needs the export to link.
  persistMemoryExtractionJobWithinActiveCap: async (
    r: Record<string, unknown>,
    maxActiveJobs: number,
  ) => {
    const active = [...jobRows.values()].filter(
      (existing) =>
        existing.userId === r.userId &&
        (existing.status === 'pending' || existing.status === 'running'),
    ).length;
    if (active >= maxActiveJobs) return null;
    const stored = { ...row(r.id as string), ...r };
    jobRows.set(stored.id, stored);
    return { ...stored };
  },
  claimMemoryExtractionJob: async (id: string, expected: 'pending' | 'running') => {
    // Optional latency: a real claim is an async UPDATE, so a page re-listed
    // before the claims land can observe the pre-claim state.
    if (claimDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, claimDelayMs));
    const r = jobRows.get(id);
    if (!r || r.status !== expected) return null;
    if (r.attempts >= 3) return null; // attempts cap: never claimable again
    if (expected === 'running' && Date.now() - new Date(r.updatedAt).getTime() < STALE_MS)
      return null;
    const claimed = { ...r, status: 'running', attempts: r.attempts + 1, updatedAt: new Date() };
    jobRows.set(id, claimed);
    return { ...claimed };
  },
  failExhaustedMemoryExtractionJobs: async () => {
    let failed = 0;
    for (const [id, r] of jobRows) {
      const stale = Date.now() - new Date(r.updatedAt).getTime() >= STALE_MS;
      if (r.attempts >= 3 && (r.status === 'pending' || (r.status === 'running' && stale))) {
        jobRows.set(id, {
          ...r,
          status: 'failed',
          error: 'attempts exhausted',
          updatedAt: new Date(),
        });
        failed += 1;
      }
    }
    return failed;
  },
  listRunnableMemoryExtractionJobs: async (limit: number) => {
    listRunnableCalls += 1;
    if (listRunnableFailOnCall > 0 && listRunnableCalls === listRunnableFailOnCall) {
      throw new Error('runnable list unavailable');
    }
    return [...jobRows.values()]
      .filter(
        (r) =>
          r.attempts < 3 &&
          (r.status === 'pending' ||
            (r.status === 'running' && Date.now() - new Date(r.updatedAt).getTime() >= STALE_MS)),
      )
      .sort((a, b) => +a.createdAt - +b.createdAt)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  },
  getMemoryExtractionJob: async (id: string) => {
    const r = jobRows.get(id);
    return r ? { ...r } : null;
  },
  completeMemoryExtractionJob: async (id: string, charged: boolean) => {
    if (completeAmbiguous) {
      completeAmbiguous = false;
      const r = jobRows.get(id);
      if (r && r.status === 'running') {
        jobRows.set(id, { ...r, status: 'completed', charged, updatedAt: new Date() });
      }
      throw new Error('ack lost after commit');
    }
    if (completeThrowsOnce) {
      completeThrowsOnce = false;
      throw new Error('connection reset during settle');
    }
    const r = jobRows.get(id);
    if (!r || r.status !== 'running') return false;
    jobRows.set(id, {
      ...r,
      status: 'completed',
      charged,
      error: null,
      completedAt: new Date(),
      updatedAt: new Date(),
    });
    return true;
  },
  markMemoryExtractionJobCharged: async (id: string) => {
    const r = jobRows.get(id);
    if (!r || r.status !== 'completed' || r.charged) return false;
    jobRows.set(id, { ...r, charged: true, updatedAt: new Date() });
    return true;
  },
  releaseMemoryExtractionJob: async (id: string, error: string) => {
    const r = jobRows.get(id);
    if (!r || r.status !== 'running') return false;
    jobRows.set(id, { ...r, status: 'pending', error, updatedAt: new Date() });
    return true;
  },
  failMemoryExtractionJob: async (id: string, error: string) => {
    const r = jobRows.get(id);
    if (!r || r.status !== 'running') return false;
    jobRows.set(id, { ...r, status: 'failed', error, updatedAt: new Date() });
    return true;
  },
}));

const errorLogs: Array<Record<string, unknown>> = [];
const testLogger = {
  debug: () => {},
  info: () => {},
  warn: (entry: Record<string, unknown>) => {
    warnings.push(entry);
  },
  error: (entry: Record<string, unknown>) => {
    errorLogs.push(entry);
  },
  child: () => testLogger,
};
mock.module('../../lib/logger.js', () => ({ logger: testLogger, default: testLogger }));
mock.module('../../lib/alerting.js', () => ({
  alert: (kind: string) => {
    alerts.push(kind);
  },
}));
mock.module('../llm-provider-service.js', () => ({
  LLMProviderService: {
    extract: async () => {
      if (extractGate) await extractGate;
      return extractResult;
    },
  },
}));
let quotaRemaining = 10;
// When set, the completion-time charge throws (the usage store failing closed).
let quotaConsumeError: Error | null = null;
const quotaConsumeCalls: unknown[] = [];
mock.module('../ai-usage-service.js', () => ({
  AIUsageService: {
    recordProviderUsage: async (opts: unknown) => {
      usageCalls.push(opts);
    },
    getQuotaStatus: async () => ({
      plan: 'free',
      limits: {
        daily: { llm: 15, llm_system: 500, image: 1 },
        monthly: { voice: 0 },
      },
      usage: 500 - quotaRemaining,
      remaining: quotaRemaining,
      resetAt: '2026-10-20T00:00:00.000Z',
    }),
    checkQuotaAndConsume: async (opts: unknown) => {
      quotaConsumeCalls.push(opts);
      if (quotaConsumeError) throw quotaConsumeError;
      return {
        allowed: quotaRemaining > 0,
        remaining: Math.max(0, quotaRemaining - 1),
        resetAt: '2026-10-20T00:00:00.000Z',
        usageId: 1,
      };
    },
    assertUsageStoreAvailable: async () => {},
  },
}));
// Job ids whose memory rows already exist — the dedup source for
// MemoryService.existsByExtractionJobId, fed by the insert mock below.
const writtenJobIds = new Set<string>();
mock.module('../memory-service.js', () => ({
  MemoryService: {
    insert: async (rows: Array<Record<string, unknown>>, userId: string) => {
      if (insertError) throw insertError;
      insertCalls.push({ rows, userId });
      for (const r of rows) {
        const jid = (r.metadata as Record<string, unknown> | undefined)?.jobId;
        if (typeof jid === 'string') writtenJobIds.add(jid);
      }
      return rows;
    },
    existsByExtractionJobId: async (jobId: string) => writtenJobIds.has(jobId),
  },
}));

const {
  runMemoryExtractionJob,
  parseExtractionText,
  startMemoryExtractionJob,
  inFlightMemoryExtractionJobs,
  settleInFlightMemoryExtractionJobs,
  resumePendingMemoryExtractionJobs,
  startMemoryExtractionResumeSweep,
  withMemoryExtractionHeartbeat,
} = await import('../memory-extraction-job.js');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// Polls the fake store until the row matches, so fire-and-forget executions
// (resume, retries) can be awaited without knowing their internals.
const waitForRow = async (
  id: string,
  predicate: (r: Record<string, any>) => boolean,
  label: string,
) => {
  const deadline = Date.now() + 5000;
  for (;;) {
    const r = jobRows.get(id);
    if (r && predicate(r)) return r;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label} on ${id}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const SESSION = '11111111-1111-4111-8111-111111111111';
const CAMPAIGN = '22222222-2222-4222-8222-222222222222';

const job = (overrides: Partial<Parameters<typeof runMemoryExtractionJob>[1]> = {}) => ({
  userId: 'user-1',
  plan: 'free',
  sessionId: SESSION,
  campaignId: CAMPAIGN,
  characterId: 'char-1',
  kind: 'memories' as const,
  // #353: a quote must be verbatim from the prompt, so the test prompt contains
  // every phrase the fixtures quote (production prompts contain the exchange).
  prompt: 'extract: Sergeant Vance guards the gate. The bridge is out. memory',
  maxTokens: 1000,
  ...overrides,
});

// #881: the heartbeat wrapper with an injected scheduler, so the cadence runs on a fake clock.
describe('withMemoryExtractionHeartbeat (#881)', () => {
  it('refreshes the heartbeat on each tick while the run is live, with the claim fence', async () => {
    const beats: Array<[string, number]> = [];
    let tick: () => void = () => {};
    const cleared: unknown[] = [];
    const result = await withMemoryExtractionHeartbeat(
      { id: 'job-1', attempts: 2 },
      async () => {
        tick();
        tick();
        return 'done';
      },
      {
        intervalMs: 60_000,
        setInterval: (callback) => {
          tick = callback;
          return 'timer-1';
        },
        clearInterval: (handle) => cleared.push(handle),
        beat: async (id, attempts) => {
          beats.push([id, attempts]);
          return true;
        },
      },
    );
    expect(result).toBe('done');
    expect(beats).toEqual([
      ['job-1', 2],
      ['job-1', 2],
    ]);
    expect(cleared).toEqual(['timer-1']);
  });

  it('stops the timer when the run throws, so a failed execution leaves no heartbeat behind', async () => {
    const cleared: unknown[] = [];
    await expect(
      withMemoryExtractionHeartbeat(
        { id: 'job-2', attempts: 1 },
        async () => {
          throw new Error('model down');
        },
        {
          intervalMs: 60_000,
          setInterval: () => 'timer-2',
          clearInterval: (handle) => cleared.push(handle),
          beat: async () => true,
        },
      ),
    ).rejects.toThrow('model down');
    expect(cleared).toEqual(['timer-2']);
  });
});

describe('runMemoryExtractionJob (#2148)', () => {
  beforeEach(() => {
    insertCalls.length = 0;
    alerts.length = 0;
    usageCalls.length = 0;
    warnings.length = 0;
    errorLogs.length = 0;
    quotaConsumeCalls.length = 0;
    quotaRemaining = 10;
    quotaConsumeError = null;
    completeThrowsOnce = false;
    completeAmbiguous = false;
    claimDelayMs = 0;
    listRunnableCalls = 0;
    listRunnableFailOnCall = 0;
    jobRows.clear();
    writtenJobIds.clear();
    extractGate = null;
    insertError = null;
    extractResult = {
      provider: 'openrouter',
      model: 'extract/model',
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        cachedInputTokens: 60,
        cacheWriteTokens: 20,
      },
      text: `Here you go:
{"memories":[
  {"session_id":"someone-elses-session","type":"npc|location","category":"people","content":"Sergeant Vance guards the gate [ASSET:npc-vance]","importance":9,"emotional_tone":"foreboding","quote":"Sergeant Vance guards the gate"},
  {"type":"not-a-type","content":"The bridge is out","importance":"high","quote":"The bridge is out"},
  {"type":"event","content":"   "}
]}`,
    };
  });

  it('persists the parsed memories itself, scoped to the job session', async () => {
    const outcome = await runMemoryExtractionJob('job-1', job());

    expect(outcome).toEqual({ inserted: 2, status: 'completed' });
    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0].userId).toBe('user-1');
    const [first, second] = insertCalls[0].rows;
    expect(first).toMatchObject({
      sessionId: SESSION,
      campaignId: CAMPAIGN,
      type: 'npc',
      content: 'Sergeant Vance guards the gate',
      importance: 9,
      emotionalTone: 'foreboding',
      metadata: {
        category: 'people',
        source: 'llm_extraction',
        jobId: 'job-1',
        characterId: 'char-1',
      },
    });
    expect(second).toMatchObject({ sessionId: SESSION, type: 'general', importance: 3 });
    expect(usageCalls).toHaveLength(1);
    expect(usageCalls[0]).toMatchObject({ cachedInputTokens: 60, cacheWriteTokens: 20 });
  });

  it('a failed LLM call writes no rows', async () => {
    extractResult = { error: 'All extraction models failed', text: '' };

    const outcome = await runMemoryExtractionJob('job-2', job());

    // #846: the failure reason rides the outcome so the job row can record it.
    expect(outcome).toEqual({
      inserted: 0,
      status: 'failed',
      error: 'All extraction models failed',
    });
    expect(insertCalls).toHaveLength(0);
    expect(alerts).toEqual(['llm_extraction_degraded']);
  });

  it('writes every row in one insert, so a failed write leaves no partial rows and does not throw', async () => {
    insertError = new Error('connection reset');

    const outcome = await runMemoryExtractionJob('job-3', job());

    expect(outcome).toEqual({ inserted: 0, status: 'failed', error: 'connection reset' });
    expect(insertCalls).toHaveLength(0);
  });

  it('unparseable model text completes with nothing written', async () => {
    extractResult = { ...extractResult, text: 'no json here' };

    const outcome = await runMemoryExtractionJob('job-4', job());

    expect(outcome).toEqual({ inserted: 0, status: 'completed' });
    expect(insertCalls).toHaveLength(0);
  });

  it('stores a periodic summary as one campaign_summary row', async () => {
    extractResult = { ...extractResult, text: '  The party crossed the river.  ' };

    await runMemoryExtractionJob('job-5', job({ kind: 'summary', turn: 20 }));

    expect(insertCalls[0].rows).toEqual([
      {
        sessionId: SESSION,
        campaignId: CAMPAIGN,
        content: 'The party crossed the river.',
        type: 'story_beat',
        memoryType: 'campaign_summary',
        importance: 9,
        metadata: { source: 'periodic_summary', turn: 20, jobId: 'job-5' },
      },
    ]);
  });

  it('caps a rambling model at ten memories', () => {
    const many = {
      memories: Array.from({ length: 30 }, (_, i) => ({
        type: 'event',
        content: `m${i}`,
        quote: 'memory',
      })),
    };
    expect(parseExtractionText(JSON.stringify(many), job(), 'job-6')).toHaveLength(10);
  });

  it('does not store a copied type menu as a person when the line is an action (#1974)', () => {
    const menu =
      'npc|location|quest|item|event|story_beat|character_moment|world_detail|dialogue_gem|atmosphere|plot_point|foreshadowing';
    const action = 'Fire at the gaunt figure, loose a bolt…';
    const person = 'Quillon Varr-Hesk, a cook.';
    const rows = parseExtractionText(
      JSON.stringify({
        memories: [
          { type: menu, content: action, quote: action, importance: 4 },
          { type: menu, content: person, quote: person, importance: 6 },
          {
            type: 'npc|location',
            content: 'Sergeant Vance guards the gate',
            quote: 'Sergeant Vance guards the gate',
            importance: 5,
          },
        ],
      }),
      job({ prompt: `${action} ${person} Sergeant Vance guards the gate` }),
      'job-1974',
    );
    expect(rows.map((row) => row.type)).toEqual(['plot_point', 'npc', 'npc']);
  });

  it('stores narration and speech the model typed as a place or a person as types that fit (#2079)', () => {
    // A model reply of the shape the production extractor returns: the model typed scenery and
    // a spoken line `location`, an action `npc`; nothing checks the type against the text.
    const named = 'Old Leeds Manor';
    const scenery =
      'A bare patch of earth on a hummock of pitch pine, where the grass will not grow.';
    const speech = '"You\'ll have to go out there and find it yourself," the old man says.';
    const person = 'Orville Bracken, who seems to have information he is waiting to share.';
    const action = 'The wind picks up and the lantern gutters.';
    const lines: Array<[string, string]> = [
      ['location', named],
      ['location', scenery],
      ['location', speech],
      ['npc', person],
      ['npc', action],
      ['quest', 'Find the girl before the next full moon.'],
    ];
    const rows = parseExtractionText(
      JSON.stringify({
        memories: lines.map(([type, content]) => ({
          type,
          content,
          importance: 6,
          quote: content,
        })),
      }),
      job({ prompt: lines.map(([, content]) => content).join(' ') }),
      'job-2079',
    );
    // Every line is kept with its text and importance; only the type is chosen to fit the text.
    expect(rows.map((row) => row.content)).toEqual(lines.map(([, content]) => content));
    expect(rows.map((row) => row.importance)).toEqual([6, 6, 6, 6, 6, 6]);
    expect(rows.map((row) => row.type)).toEqual([
      'location',
      'atmosphere',
      'dialogue_gem',
      'npc',
      'plot_point',
      'quest',
    ]);
  });

  it('keeps a sentence that leads with a place name typed location, and a bare scenery line is not (#2079)', () => {
    const lines = [
      'The Hobart Farm is three miles north of the Sconce road.',
      'Old Leeds Manor stands at the end of the lane.',
      'The cellar is damp.',
    ];
    const rows = parseExtractionText(
      JSON.stringify({
        memories: lines.map((content) => ({
          type: 'location',
          content,
          importance: 5,
          quote: content,
        })),
      }),
      job({ prompt: lines.join(' ') }),
      'job-2079-lead',
    );
    expect(rows.map((row) => row.type)).toEqual(['location', 'location', 'atmosphere']);
  });

  it('clamps model importance into the 1–10 scale the prompt asks for (#2283)', () => {
    const text = JSON.stringify({
      memories: [14, 0, -3, 7.6, 10, 1].map((importance, i) => ({
        content: `memory ${i}`,
        importance,
        quote: 'memory',
      })),
    });
    const rows = parseExtractionText(text, job(), 'job-7');
    expect(rows.map((row) => row.importance)).toEqual([10, 1, 1, 8, 10, 1]);
  });

  it('shutdown awaits in-flight executions and never releases a live row (#846)', async () => {
    let release!: () => void;
    extractGate = new Promise((resolve) => {
      release = resolve;
    });

    const a = await startMemoryExtractionJob(job());
    const b = await startMemoryExtractionJob(job({ kind: 'summary' }));
    // startMemoryExtractionJob is async now; the claim lands a few microtasks later.
    await flush();
    await flush();
    expect(inFlightMemoryExtractionJobs()).toBe(2);

    // The settle hook starts but cannot return while the model calls are live.
    let settledShutdown = false;
    const shutdown = settleInFlightMemoryExtractionJobs('SIGTERM').then(() => {
      settledShutdown = true;
    });
    await flush();
    expect(settledShutdown).toBe(false);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        msg: 'memory_extraction.shutdown_settle',
        count: 2,
        signal: 'SIGTERM',
      }),
    );
    // The rows stay 'running' while their executors are live: a handoff process
    // can never claim a job whose model call is still in flight (two live
    // executors could both pass the check-then-insert dedup and write
    // duplicate memories).
    expect(jobRows.size).toBe(2);
    for (const stored of jobRows.values()) {
      expect(stored.status).toBe('running');
    }

    release();
    await shutdown;
    expect(settledShutdown).toBe(true);
    await Promise.all([a.done, b.done]);
    expect(inFlightMemoryExtractionJobs()).toBe(0);

    // The executors finished inside the shutdown window: rows completed and
    // charged exactly once each, memories written exactly once each.
    for (const id of [a.jobId, b.jobId]) {
      const settled = await waitForRow(id, (r) => r.status === 'completed', 'settled completion');
      expect(settled.charged).toBe(true);
    }
    expect(insertCalls).toHaveLength(2);
    expect(quotaConsumeCalls).toHaveLength(2);

    // Nothing in flight: shutdown stays quiet.
    warnings.length = 0;
    await settleInFlightMemoryExtractionJobs('SIGTERM');
    expect(warnings).toHaveLength(0);
  });

  it('persists the row synchronously with accept, before the execution finishes (#846)', async () => {
    const pending = startMemoryExtractionJob(job({ turn: 12 }));

    // The row exists before the returned promise settles: a crash after the
    // 202 still leaves a resumable job.
    expect(jobRows.size).toBe(1);

    const { jobId, done } = await pending;
    const stored = jobRows.get(jobId)!;
    expect(stored).toMatchObject({
      sessionId: SESSION,
      campaignId: CAMPAIGN,
      kind: 'memories',
      prompt: expect.stringContaining('Sergeant Vance'),
      turn: 12,
      charged: false,
      error: null,
    });
    expect(stored.payloadHash).toMatch(/^[0-9a-f]{64}$/);

    const outcome = await done;
    expect(outcome.status).toBe('completed');
    expect(jobRows.get(jobId)).toMatchObject({ status: 'completed', charged: true });
  });

  it('charges quota exactly once on completion, and never for a job that fails (#846)', async () => {
    const { done } = await startMemoryExtractionJob(job());
    await done;

    expect(quotaConsumeCalls).toHaveLength(1);
    expect(quotaConsumeCalls[0]).toMatchObject({
      userId: 'user-1',
      plan: 'free',
      type: 'llm_system',
      units: 1,
    });

    extractResult = { error: 'All extraction models failed', text: '' };
    const failed = await startMemoryExtractionJob(job());
    await failed.done;

    // The failure path is never charged; the unit is only consumed on completion.
    // The job is released back to pending for its next attempt, uncharged.
    expect(quotaConsumeCalls).toHaveLength(1);
    const failedRow = jobRows.get(failed.jobId)!;
    expect(failedRow.status).toBe('pending');
    expect(failedRow.attempts).toBe(1);
    expect(failedRow.charged).toBe(false);
    // Remove the row so the scheduled retry timer stands down quietly.
    jobRows.delete(failed.jobId);
  });

  it('a job accepted before a simulated restart runs after it (#846)', async () => {
    // "Process 1": the route accepted the job (the row exists) and died before
    // executing it. "Process 2" boots and resumes.
    const id = 'restart-job-1';
    jobRows.set(id, row(id));

    const { resumed } = await resumePendingMemoryExtractionJobs();
    expect(resumed).toBe(1);

    const completed = await waitForRow(
      id,
      (r) => r.status === 'completed' && r.charged === true,
      'completion',
    );
    expect(completed.charged).toBe(true);
    expect(quotaConsumeCalls).toHaveLength(1);
    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0].rows[0]).toMatchObject({
      sessionId: SESSION,
      metadata: expect.objectContaining({ source: 'llm_extraction', jobId: id }),
    });
  });

  it('resume never double-runs a job that is already executing (#846)', async () => {
    const id = 'inflight-job-1';
    jobRows.set(id, row(id, { status: 'running', attempts: 1, updatedAt: new Date() }));

    const { resumed } = await resumePendingMemoryExtractionJobs();
    // A running row with a fresh heartbeat is not even listed, let alone claimed.
    expect(resumed).toBe(0);
    await flush();
    await flush();

    expect(jobRows.get(id)).toMatchObject({ status: 'running', attempts: 1 });
    expect(insertCalls).toHaveLength(0);
    expect(quotaConsumeCalls).toHaveLength(0);
  });

  it('reclaims a stale running job and charges it exactly once (#846)', async () => {
    const id = 'stale-job-1';
    jobRows.set(
      id,
      row(id, { status: 'running', attempts: 1, updatedAt: new Date(Date.now() - 20 * 60 * 1000) }),
    );

    await resumePendingMemoryExtractionJobs();
    const completed = await waitForRow(
      id,
      (r) => r.status === 'completed' && r.charged === true,
      'completion',
    );

    expect(completed.attempts).toBe(2);
    expect(completed.charged).toBe(true);
    expect(quotaConsumeCalls).toHaveLength(1);
    expect(insertCalls).toHaveLength(1);
  });

  it('a store error during settle never rejects done; the row is released for retry (#846)', async () => {
    completeThrowsOnce = true;

    const { jobId, done } = await startMemoryExtractionJob(job());
    const outcome = await done;

    // No unhandled rejection: the settle guard recovered by releasing the row.
    expect(outcome.status).toBe('completed');
    expect(errorLogs).toContainEqual(
      expect.objectContaining({ msg: 'memory_extraction.settle_failed', jobId }),
    );
    const recovered = await waitForRow(jobId, (r) => r.status === 'pending', 'settle recovery');
    expect(recovered.error).toBe('settle failed');

    // A subsequent resume completes it normally: memories written once, charged once.
    completeThrowsOnce = false;
    await resumePendingMemoryExtractionJobs();
    const settled = await waitForRow(
      jobId,
      (r) => r.status === 'completed' && r.charged === true,
      'resume completion',
    );
    expect(settled.charged).toBe(true);
    expect(insertCalls).toHaveLength(1);
    expect(quotaConsumeCalls).toHaveLength(1);
  });

  it('a completed transition with a lost ack is still charged exactly once (#846)', async () => {
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void) => realSetTimeout(fn, 1)) as typeof setTimeout;
    try {
      completeAmbiguous = true;

      const { jobId, done } = await startMemoryExtractionJob(job());
      const outcome = await done;

      expect(outcome.status).toBe('completed');
      // The ack was lost but the row did commit; the executor must not charge
      // it twice and must not leave it uncharged: the scheduled retry lands
      // the unit exactly once.
      const chargedRow = await waitForRow(
        jobId,
        (r) => r.charged === true,
        'charge after ack loss',
      );
      expect(chargedRow.status).toBe('completed');
      expect(quotaConsumeCalls).toHaveLength(1);
      expect(insertCalls).toHaveLength(1);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  it('a charge that throws at completion is never retried; it alerts instead (#846)', async () => {
    // Cap timer delays so any scheduled retry would fire at once if one existed.
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void) => realSetTimeout(fn, 1)) as typeof setTimeout;
    try {
      // A throw out of checkQuotaAndConsume is ambiguous: the consume may have
      // COMMITTED with a lost ack (QuotaUnavailableError out of sql.begin after
      // the insert landed). Retrying could consume twice, so the executor must
      // alert instead — the one outcome worse than a missed unit.
      quotaConsumeError = new Error('QuotaUnavailableError: store down');

      const { jobId, done } = await startMemoryExtractionJob(job());
      const outcome = await done;

      expect(outcome.status).toBe('completed');
      const row = jobRows.get(jobId)!;
      expect(row.status).toBe('completed');
      expect(row.charged).toBe(false);
      expect(quotaConsumeCalls).toHaveLength(1);
      expect(insertCalls).toHaveLength(1);
      expect(alerts).toContain('memory_extraction_charge_failed');

      // The store comes back; still no retry fires — the alert is the record.
      quotaConsumeError = null;
      await flush();
      await flush();
      expect(quotaConsumeCalls).toHaveLength(1);
      expect(jobRows.get(jobId)!.charged).toBe(false);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  it('a job at the attempts cap is terminally failed on resume, never reclaimed (#846)', async () => {
    // A job that killed its process mid-run three times: attempts=3, still
    // 'running' with a stale heartbeat. Without a cap, every restart would
    // reclaim it forever.
    const id = 'crasher-job-1';
    jobRows.set(
      id,
      row(id, { status: 'running', attempts: 3, updatedAt: new Date(Date.now() - 20 * 60 * 1000) }),
    );

    const { resumed } = await resumePendingMemoryExtractionJobs();
    expect(resumed).toBe(0);

    const failed = await waitForRow(id, (r) => r.status === 'failed', 'exhaustion failure');
    expect(failed.error).toContain('attempts exhausted');
    expect(failed.charged).toBe(false);
    expect(quotaConsumeCalls).toHaveLength(0);
    expect(insertCalls).toHaveLength(0);
  });

  it('a job that keeps failing is retried, then terminally failed and never charged (#846)', async () => {
    extractResult = { error: 'persistent outage', text: '' };
    const id = 'flaky-job-1';
    jobRows.set(id, row(id));

    for (const expectedAttempts of [1, 2]) {
      await resumePendingMemoryExtractionJobs();
      await waitForRow(
        id,
        (r) => r.status === 'pending' && r.attempts === expectedAttempts,
        `release after attempt ${expectedAttempts}`,
      );
      // Clear the in-process retry timer's target so it stands down quietly.
      jobRows.delete(id);
      jobRows.set(id, row(id, { status: 'pending', attempts: expectedAttempts }));
    }

    await resumePendingMemoryExtractionJobs();
    const failed = await waitForRow(id, (r) => r.status === 'failed', 'terminal failure');

    expect(failed.attempts).toBe(3);
    expect(failed.error).toBe('persistent outage');
    expect(failed.charged).toBe(false);
    expect(quotaConsumeCalls).toHaveLength(0);
    expect(insertCalls).toHaveLength(0);
  });

  it('a running orphan fresh at the startup sweep is reclaimed by a later sweep tick, with no second restart (#846)', async () => {
    // "Process 1" claimed the job and died mid-execution seconds ago: the row
    // is 'running' with a fresh last transition, so the startup sweep — and
    // every tick while the row stays fresh — must leave it alone; a live
    // executor could still hold it.
    const id = 'fresh-orphan-1';
    jobRows.set(id, row(id, { status: 'running', attempts: 1, updatedAt: new Date() }));

    const sweep = startMemoryExtractionResumeSweep(10);
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(jobRows.get(id)).toMatchObject({ status: 'running', attempts: 1 });
      expect(insertCalls).toHaveLength(0);
      expect(quotaConsumeCalls).toHaveLength(0);

      // The stale window passes with no further restart. The next tick of the
      // periodic sweep — not a new process — reclaims the row, and it
      // completes and charges exactly once, like the startup-resume cases.
      jobRows.set(
        id,
        row(id, {
          status: 'running',
          attempts: 1,
          updatedAt: new Date(Date.now() - STALE_MS - 1000),
        }),
      );

      const completed = await waitForRow(
        id,
        (r) => r.status === 'completed' && r.charged === true,
        'sweep reclaim',
      );
      expect(completed.attempts).toBe(2);
      expect(completed.charged).toBe(true);
      expect(quotaConsumeCalls).toHaveLength(1);
      expect(insertCalls).toHaveLength(1);
    } finally {
      clearInterval(sweep);
    }
  });

  it('one resume sweep drains a backlog deeper than one page (#846)', async () => {
    const total = 105;
    for (let i = 0; i < total; i++) {
      jobRows.set(`bulk-${i}`, row(`bulk-${i}`));
    }
    // Claims land asynchronously, like the real store's UPDATEs: a drain that
    // re-lists before its claims commit re-reads the same first page, sees
    // nothing fresh, and stops with the tail unattempted.
    claimDelayMs = 5;

    // One page holds 50 rows; without paging, rows past the first page would
    // strand until a later sweep or restart.
    const { resumed } = await resumePendingMemoryExtractionJobs(50);
    expect(resumed).toBe(total);

    // Executions finish detached; the quota consume lands after each row's
    // completed transition, so the consume count is the terminal signal.
    const deadline = Date.now() + 5000;
    while (quotaConsumeCalls.length < total && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect([...jobRows.values()].filter((r) => r.status === 'completed')).toHaveLength(total);
    expect(quotaConsumeCalls).toHaveLength(total);
  });

  it('a list failure mid-drain returns what the sweep already resumed instead of throwing (#846)', async () => {
    for (let i = 0; i < 75; i++) {
      jobRows.set(`page-err-${i}`, row(`page-err-${i}`));
    }

    // The second page's list call fails: the sweep keeps the 50 rows it
    // already claimed and reports them; a later sweep drains the rest.
    listRunnableFailOnCall = 2;
    const first = await resumePendingMemoryExtractionJobs(50);
    expect(first.resumed).toBe(50);

    const second = await resumePendingMemoryExtractionJobs(50);
    expect(second.resumed).toBe(25);

    const deadline = Date.now() + 5000;
    while (quotaConsumeCalls.length < 75 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect([...jobRows.values()].filter((r) => r.status === 'completed')).toHaveLength(75);
    expect(quotaConsumeCalls).toHaveLength(75);
  });

  it('the drain awaits claims, never executions: a gated execution does not block the next page (#846)', async () => {
    // Three pending rows, page size 2. Every execution is held at the model
    // call, so if the drain awaited executions — the claim helper's promise
    // adopting the execution's — the resume call could not resolve while the
    // gate is shut, and the second page would never be claimed.
    for (const id of ['gated-1', 'gated-2', 'gated-3']) jobRows.set(id, row(id));
    let release!: () => void;
    extractGate = new Promise((resolve) => {
      release = resolve;
    });

    const resumePromise = resumePendingMemoryExtractionJobs(2);
    try {
      const outcome = await Promise.race([
        resumePromise.then(() => 'resolved' as const),
        new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 2000)),
      ]);
      expect(outcome).toBe('resolved');
      const { resumed } = await resumePromise;
      expect(resumed).toBe(3);
      // Page 1 and page 2 are both claimed while every execution is still
      // held at the gate — nothing has extracted, inserted, or charged yet.
      for (const id of ['gated-1', 'gated-2', 'gated-3']) {
        expect(jobRows.get(id)).toMatchObject({ status: 'running', attempts: 1 });
      }
      expect(insertCalls).toHaveLength(0);
      expect(quotaConsumeCalls).toHaveLength(0);
    } finally {
      release();
      // Let the drain settle whatever it still holds before the next test.
      await resumePromise.catch(() => undefined);
    }

    await Promise.all(
      ['gated-1', 'gated-2', 'gated-3'].map((id) =>
        waitForRow(id, (r) => r.status === 'completed' && r.charged === true, 'gated completion'),
      ),
    );
    expect([...jobRows.values()].filter((r) => r.status === 'completed')).toHaveLength(3);
    expect(quotaConsumeCalls).toHaveLength(3);
  });
});
