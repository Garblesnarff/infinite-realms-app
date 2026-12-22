/**
 * One `DM_GENERATE_TIMING` line per POST /v1/llm/generate request (#144). Log only: names,
 * booleans, ids of the model and session, and a duration. Never player or DM text.
 * Nothing here may throw into the request path.
 */
import { AsyncLocalStorage } from 'async_hooks';

import { logger } from './logger.js';

type Phase = 'player_turn' | 'engine_narration' | 'gate_regeneration' | 'other';

interface GenerateRecord {
  failover: boolean;
  fields: Record<string, unknown>;
  provider: string | null;
}

const current = new AsyncLocalStorage<GenerateRecord>();
const records = new WeakMap<Request, GenerateRecord>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function dmTurnOutcome(status: number, response: unknown): string {
  if (status === 402) return 'quota_exceeded';
  if (status >= 400) return 'error';
  return isRecord(response) && response.degraded === true ? 'degraded' : 'success';
}

/** Call before the request hook's first `await`, so the handler inherits the context. */
export function beginDmGenerate(request: Request): void {
  const record: GenerateRecord = { failover: false, fields: {}, provider: null };
  records.set(request, record);
  current.enterWith(record);
}

/** The provider chain moved to another model for the request now running. */
export function markDmGenerateFailover(): void {
  const record = current.getStore();
  if (record) record.failover = true;
}

/**
 * The phase comes from fields the client already sends:
 * - `dmReply`: only the player's turn carries it.
 * - no `player_input`, with a `systemPrompt`: the resolution-only turn that narrates engine results.
 * - neither, with a session: the client's narration-contract regeneration.
 * Everything else (opening scene, repair calls, gate re-asks that resend the player's input,
 * non-game generations) is `other`; the booleans on the line help to tell those apart.
 */
export function describeDmGenerate(request: Request, body: unknown): void {
  const record = records.get(request);
  if (!record) return;
  const input = isRecord(body) ? body : {};
  const dmReply = isRecord(input.dmReply) ? input.dmReply : null;
  const combatEntry = isRecord(input.combatEntry) ? input.combatEntry : null;
  const sessionId = text(input.sessionId) ?? text(combatEntry?.sessionId);
  const hasPlayerInput = typeof input.player_input === 'string';
  const hasSystemPrompt = typeof input.systemPrompt === 'string';

  let phase: Phase = 'other';
  if (dmReply) phase = 'player_turn';
  else if (!hasPlayerInput && hasSystemPrompt) phase = 'engine_narration';
  else if (!hasPlayerInput && sessionId) phase = 'gate_regeneration';

  record.provider = text(input.provider);
  record.fields = {
    phase,
    sessionId,
    hasDmReply: dmReply !== null,
    hasRollRequestId: typeof dmReply?.rollRequestId === 'string',
    inCombat: dmReply?.inCombat === true,
    hasPlayerInput,
    hasSystemPrompt,
    hasCombatEntry: combatEntry !== null,
    openingScene: input.openingScene === true,
    stream: input.stream === true,
  };
}

function write(
  record: GenerateRecord,
  status: number,
  response: unknown,
  outcome: string,
  startedAt: number,
  requestId: string,
): void {
  const reply = isRecord(response) ? response : {};
  logger.info({
    msg: 'DM_GENERATE_TIMING',
    requestId,
    ...record.fields,
    durationMs: Math.round(performance.now() - startedAt),
    provider: text(reply.provider) ?? record.provider,
    // Only the model that answered; the requested one is not proof of what ran.
    model: text(reply.model),
    failover: record.failover,
    status,
    outcome,
  });
}

/** Reads a copy of the SSE reply to its end, so the line times the whole turn. */
async function writeAfterStream(
  copy: Response,
  finish: (response: unknown, failed: boolean) => void,
): Promise<void> {
  let last: unknown;
  try {
    const events = (await copy.text()).trim().split('\n\n');
    last = JSON.parse(events[events.length - 1]!.replace(/^data:\s*/, ''));
  } catch {
    // A broken stream is logged as an error below.
  }
  const event = isRecord(last) ? last : {};
  finish(event.payload, event.type !== 'done');
}

export function endDmGenerate(
  request: Request,
  status: number,
  response: unknown,
  startedAt: number,
  requestId: string,
): void {
  const record = records.get(request);
  if (!record) return;
  records.delete(request);
  try {
    const finish = (reply: unknown, failed: boolean): void => {
      try {
        const outcome = failed ? 'error' : dmTurnOutcome(status, reply);
        write(record, status, reply, outcome, startedAt, requestId);
      } catch {
        // Logging never breaks a turn.
      }
    };
    if (
      response instanceof Response &&
      response.headers.get('content-type')?.includes('text/event-stream')
    ) {
      void writeAfterStream(response.clone(), finish);
      return;
    }
    finish(response, false);
  } catch {
    // Logging never breaks a turn.
  }
}
