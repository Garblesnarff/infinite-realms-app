import Ajv, { type ValidateFunction } from 'ajv';

import {
  dmResponseSchema,
  dmResponseSchemaForPhase,
  phaseOmittedExtensionSections,
  PHASE_OMITTED_SECTIONS,
} from './dm/dm-response-schema.js';
import {
  normalizeReplyNarration,
  stripToolParameterBlocks,
  type NarrationNormalization,
} from './dm/narration-text.js';
import { repairReply } from './dm/reply-repair.js';
import { isRetryableUpstreamStatus, LLMUpstreamError } from './llm-errors.js';
import { llmFetch } from './llm-fixture-fetch.js';
import { alertProviderKeyLimit, isProviderKeyLimitError } from './llm-key-limit.js';
import {
  DEFAULT_GEMINI_TEXT_MODEL,
  DEFAULT_OPENROUTER_TEXT_MODEL,
  getGeminiModelCandidates,
  getOpenRouterExtractionModelCandidates,
  getOpenRouterModelCandidates,
  getVendorCapabilityProfile,
} from './llm-model-config.js';
import { getStructuredOutputUnsupportedModels } from './model-health.js';
import {
  hasToolCallMarkup,
  repairToolCallMarkupReplyText,
} from '../../../shared/tool-call-markup.js';
import { markDmGenerateFailover } from '../lib/dm-generate-timing.js';
import { logger } from '../lib/logger.js';
import { getCircuitBreaker, CircuitOpenError } from '../utils/circuit-breaker.js';

/**
 * Extracted from routes/v1/llm.ts
 * Handles LLM generation logic for multiple providers (OpenRouter, Gemini)
 */

export type ChatMessage = { role: 'user' | 'assistant' | 'system'; content: string };

/**
 * #633 PR3: an explicit text content block for the OpenRouter chat-completions
 * wire. The stable system message and the scene-stable start of the user
 * message (#352) use this shape, so they can carry the
 * Anthropic `cache_control` breakpoint: OpenRouter forwards the marker verbatim
 * to Anthropic and translates it for Google/OpenAI-routed models (OpenRouter
 * prompt-caching docs), so it is safe on every candidate model. Anthropic
 * allows at most 4 breakpoints per request; this file sets at most two.
 */
export type OpenRouterTextBlock = {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
};

/** An OpenRouter chat message: plain string content, or explicit text blocks. */
export type OpenRouterChatMessage = {
  role: ChatMessage['role'];
  content: string | OpenRouterTextBlock[];
};

export interface LLMGenerateOptions {
  prompt: string;
  /**
   * #352: stable system block, sent as the `system` message so the provider
   * can cache on the prompt prefix.
   */
  systemPrompt?: string;
  /** #352: leading characters of `prompt` to cache with a second marker (OpenRouter only). */
  cachePrefixChars?: number;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  history?: ChatMessage[];
  provider?: 'openrouter' | 'gemini';
  responseSchema?: Record<string, unknown>;
  /**
   * #782 item 8: the phase the route picked for this turn's schema
   * ('narrative' | 'combat' | 'tactical' | 'full'). Carried only so the
   * shadow logs can attribute mismatches to a phase; it changes no
   * delivery decision. Absent on callers that predate phases.
   */
  responseSchemaPhase?: string;
  /**
   * #633 PR2: when set, the OpenRouter call uses `stream: true` and this
   * callback fires once per content delta as tokens arrive. The full text is
   * still accumulated and returned in `LLMResponse.text`, so validation,
   * retry and every downstream step behave exactly as non-streaming.
   */
  onToken?: (deltaText: string) => void;
  /**
   * #633: fires before every provider attempt (each retry and each failover
   * candidate). Streamed deltas from a rejected attempt are discarded by the
   * caller, so it can reset its preview here.
   */
  onAttemptStart?: () => void;
}

export interface LLMExtractOptions {
  prompt: string;
  maxTokens?: number;
}

export interface LLMResponse {
  text: string;
  model?: string;
  provider?: 'openrouter' | 'gemini';
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    /**
     * #352: prompt tokens served from the provider's prompt cache this turn
     * (OpenRouter `usage.prompt_tokens_details.cached_tokens`, Gemini
     * `usageMetadata.cachedContentTokenCount`). Zero/absent means no cache
     * hit. Only present when the request asked for usage details.
     */
    cachedInputTokens?: number;
    /** #352: prompt tokens written to the cache on this turn. */
    cacheWriteTokens?: number;
    /**
     * #782 item 4: which schema-delivery path the winning candidate used —
     * strict structured output, or schema-as-instructions with ajv
     * enforcement. Only set when `responseSchema` was requested; absent on
     * schema-less turns.
     */
    schemaDelivery?: 'strict-json-schema' | 'schema-as-instructions' | 'forced-tool-call';
    /** LLM_STRICT_BRANCH_VALIDATION=shadow: accepted replies that failed the full schema. Absent when zero. */
    schemaShadowInvalid?: number;
  };
  error?: string;
  status?: number;
  details?: string;
  attempts?: string[];
  retryAfter?: number;
  upstreamStatus?: number;
  retryable?: boolean;
  /**
   * #350: the key-limit verdict, computed once per chain-exhausted event from
   * the raw upstream status + body (OR'd across every model attempt) and
   * carried on the result. The alert and the route both honor this single
   * verdict, so they can never disagree about what happened.
   */
  providerKeyLimit?: boolean;
  /**
   * More than one attempt, each of them answered, and no answer could be used. The model list has
   * then had its turn, so a second run of it is not worth its cost.
   */
  unusableReply?: boolean;
}

/**
 * #750 step 2: provider finish reasons that mean the model stopped because it
 * hit the output token ceiling, not because it chose to: OpenRouter `length`,
 * Anthropic `max_tokens`, Gemini `MAX_TOKENS`. The comparison is
 * case-insensitive.
 */
export const isTruncatedFinishReason = (reason: string | null | undefined): boolean => {
  if (typeof reason !== 'string') return false;
  const normalized = reason.trim().toLowerCase();
  return normalized === 'length' || normalized === 'max_tokens';
};

const GEMINI_MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
export const TEXT_PROVIDER_TIMEOUT_MS = 60_000;
/**
 * #783: short-timeout seam for tests. Read lazily (not a module-load
 * constant) so a test can shrink the 60s abort deadline via
 * LLM_TEXT_PROVIDER_TIMEOUT_MS without touching production behavior;
 * when unset, the default above applies exactly as before.
 */
const textProviderTimeoutMs = (): number => {
  const raw = Number(process.env.LLM_TEXT_PROVIDER_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : TEXT_PROVIDER_TIMEOUT_MS;
};
/** #783: name of the single forced tool that carries the DM schema on the tool path. */
const DM_REPLY_TOOL_NAME = 'dm_reply';
/** #633: instruction line sent ahead of the schema for models without strict json_schema. */
const SCHEMA_INSTRUCTION_LINE =
  'Reply with exactly one JSON object that matches this JSON Schema. No prose, no code fences.';
// #783: reminder on the last user message of the non-strict branch.
const JSON_REMINDER_LINE =
  'Reply with the JSON object only. The first character of your reply must be {.';
let geminiModelCache: { ids: Set<string>; fetchedAt: number } | null = null;

const failoverReason = (status?: number): string =>
  status ? `upstream_status_${status}` : 'provider_error';

const logFailover = (from: string, to: string, status?: number): void => {
  markDmGenerateFailover();
  logger.warn({
    msg: 'LLM_FAILOVER',
    from,
    to,
    reason: failoverReason(status),
  });
};

const retryAfterSeconds = (response: Response): number | undefined => {
  const value = response.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : undefined;
};

// #350 B1: the circuit breaker opens after 3 consecutive failures, so during
// a key-limit outage most degraded turns fail fast with CircuitOpenError and
// never reach the chain-exhausted block below. This records whether the latest
// terminal failure for each provider was key-limit-shaped, so the
// breaker-open path can still carry the signal to the route (maintenance
// message + quota refund instead of the generic failure).
const providerKeyLimitActive = new Map<string, boolean>();

const setProviderKeyLimitActive = (provider: string, active: boolean): void => {
  providerKeyLimitActive.set(provider, active);
};

const isProviderKeyLimitActive = (provider: string): boolean =>
  providerKeyLimitActive.get(provider) === true;

/** Test hook: drop the key-limit signal alongside the breakers. */
export const resetProviderKeyLimitForTests = (): void => {
  providerKeyLimitActive.clear();
};

// #350 N2: the chain-exhausted verdict ORs the key-limit signal across every
// model attempt — the first 403 "Key limit exceeded" proves the key dead even
// if a later attempt fails differently.
const orKeyLimitSignal = (seen: boolean, status?: number, details?: string): boolean =>
  seen || isProviderKeyLimitError({ upstreamStatus: status, details });

export const validateStructuredResponseText = (
  text: string,
  responseSchema?: Record<string, unknown>,
): unknown => {
  if (!responseSchema) return undefined;
  let parsed: unknown;
  try {
    const cleaned = text
      .trim()
      .replace(/^```(?:json)?\s*/, '')
      .replace(/\s*```$/, '');
    parsed = JSON.parse(cleaned);
  } catch (error) {
    throw new Error(
      `Structured response is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    typeof (parsed as { text?: unknown }).text !== 'string'
  ) {
    throw new Error('Structured response must be an object containing text:string');
  }
  // #2046: tool-call markup left in the narration is never story. The
  // #1067 options block is stripped by normalization, so it is not counted
  // here; any other tag makes the reply invalid (retry, then failover).
  if (hasToolCallMarkup(stripToolParameterBlocks((parsed as { text: string }).text))) {
    throw new Error(TOOL_CALL_MARKUP_REJECTED);
  }
  return parsed;
};

/** #2046: validation error for a reply whose narration still holds tool-call markup. */
export const TOOL_CALL_MARKUP_REJECTED = 'Structured response holds tool-call markup';

/**
 * #2046: unwrap a reply the model wrapped in tool-call markup, before
 * normalization and validation. A clean reply keeps its exact bytes. Logs a
 * count only: path and model, never reply text or ids.
 */
const repairToolCallMarkup = (text: string, path: string, model: string): string => {
  const repaired = repairToolCallMarkupReplyText(text);
  if (repaired !== text) {
    logger.warn({ msg: 'LLM_REPLY_TOOL_MARKUP', outcome: 'unwrapped', path, model });
  }
  return repaired;
};

/** #2046: count a reply rejected for tool-call markup (no text, no ids). */
const logToolCallMarkupRejected = (details: string, path: string, model: string): void => {
  if (details === TOOL_CALL_MARKUP_REJECTED) {
    logger.warn({ msg: 'LLM_REPLY_TOOL_MARKUP', outcome: 'rejected', path, model });
  }
};

// #633: ajv checks the full schema on the anthropic/ branch, where the schema
// is sent as instructions and nothing else enforces it. strict:false lets the
// existing keywords (anyOf, oneOf, min/max) compile. Compiled once per schema
// object; the DM schema is a module constant, so this is one compile per process.
const schemaAjv = new Ajv({ strict: false, allErrors: false });
const compiledSchemaValidators = new WeakMap<Record<string, unknown>, ValidateFunction>();

const compiledSchemaValidator = (schema: Record<string, unknown>): ValidateFunction => {
  let validate = compiledSchemaValidators.get(schema);
  if (!validate) {
    validate = schemaAjv.compile(schema);
    compiledSchemaValidators.set(schema, validate);
  }
  return validate;
};

/** #782 item 2: text:string check, then the full schema. Runs on every path
 * (Anthropic instructed branch, OpenRouter strict branch, direct Gemini) —
 * providers may silently ignore unsupported keywords, so the schema is
 * enforced here regardless of what was sent. */
const validateFullSchemaText = (text: string, responseSchema: Record<string, unknown>): void => {
  const parsed = validateStructuredResponseText(text, responseSchema);
  const validate = compiledSchemaValidator(responseSchema);
  if (!validate(parsed)) {
    throw new Error(
      `Structured response does not match schema: ${schemaAjv.errorsText(validate.errors)}`,
    );
  }
};

/**
 * #782 item 8: does this text validate against the full live schema? Never
 * throws: bad JSON or a mismatch both read as false. Used only on the
 * instructed branch's failure path, so it costs nothing when the phase
 * schema passes.
 */
const validatesAgainstLiveSchema = (text: string): boolean => {
  try {
    const parsed = validateStructuredResponseText(text, dmResponseSchema);
    return compiledSchemaValidator(dmResponseSchema)(parsed);
  } catch {
    return false;
  }
};

/**
 * #782 item 8, strategist HOLD (true shadow): the phase-only mismatch of an
 * already-parsed reply against the turn's phase schema. Pure: no logging, no
 * counting, never throws — an unknown phase or a non-object value reads as
 * "no mismatch". Callers log + count only when the reply already validated
 * against today's full schema, so a phase mismatch is never double-counted
 * with a full-schema failure. The phase validator is the standard (non-
 * stripping) ajv: on the tool path the caller passes the normalized
 * arguments with keys the full schema does not declare removed (see the
 * tool branch), so a section the tool path would silently strip is still
 * visible here — that visibility is the point of the HOLD — while
 * #783-tolerated extras do not false-positive. When the first error is an
 * additionalProperties failure, the offending key name rides along so the
 * shadow log can tell a genuine wrong-phase section from anything else.
 * A dropped section carried as an empty array is padding, not content,
 * and is removed before validation, so the counter does not fire on
 * nearly every narrative/combat turn; a non-empty dropped section still
 * flags by name. Dropped means base sections the phase omits (#782) and
 * extensions the phase does not declare (#1159): an empty-array
 * combat_exits on a narrative turn, or an empty-array story extension
 * on a combat turn, carries no content either.
 * A required-nullable key carried as absent is padding too (#1258 round
 * 3): the fight-phase schemas declare five keys required + nullable, and
 * the route treats an absent story field exactly as a null one, so the
 * comparison is filled with null before validation. A present-but-wrong
 * value still fails its own type, and an undeclared key still flags.
 * Only the first error is returned: for a root-level defect that is the
 * additionalProperties error naming the key, while a nested anyOf defect
 * may surface a different first keyword (the count is still correct).
 */

/**
 * #1258 round 3: does this property schema accept an explicit null? The
 * null-pad shape is `anyOf: [schema, { type: 'null' }]` (see `nullable` in
 * dm-response-schema.ts); a `type: [..., 'null']` array counts the same way.
 */
const schemaAcceptsNull = (schema: unknown): boolean => {
  if (!schema || typeof schema !== 'object') return false;
  const record = schema as Record<string, unknown>;
  for (const branchKey of ['anyOf', 'oneOf'] as const) {
    const branches = record[branchKey];
    if (Array.isArray(branches) && branches.some(schemaAcceptsNull)) return true;
  }
  if (Array.isArray(record['type'])) {
    return (record['type'] as unknown[]).includes('null');
  }
  return record['type'] === 'null';
};

/**
 * #1258 round 3: fill absent required-nullable keys with null in a
 * comparison copy, so a phase schema that declares a key required +
 * nullable does not flag the ordinary case of the model omitting it.
 * Absence is equivalent to null for these keys — the route's story
 * appliers skip absent fields exactly as they skip null ones — so the
 * fill preserves every genuine signal: a present-but-wrong-typed value
 * still fails its own type, and an undeclared key still fails
 * additionalProperties. Nullable pads (`anyOf: [schema, { type: 'null' }]`)
 * are followed into their single non-null branch; multi-variant unions
 * are never descended into — filling a key one variant requires would
 * corrupt values matching another variant (a targeted combat action must
 * not gain the AoE variant's `direction`). The caller deep-clones first:
 * the fill mutates nested objects.
 */
const fillRequiredNullableKeys = (value: unknown, schema: unknown): void => {
  if (!value || typeof value !== 'object' || !schema || typeof schema !== 'object') return;
  const record = schema as Record<string, unknown>;
  const branches = record['anyOf'] ?? record['oneOf'];
  if (Array.isArray(branches)) {
    // Nullable pad only: exactly one non-null branch plus a `{ type: 'null' }`
    // branch. Anything else is a variant union — never guess a branch.
    const nonNullBranches = branches.filter(
      (branch) =>
        !(
          branch &&
          typeof branch === 'object' &&
          !Array.isArray(branch) &&
          Object.keys(branch as Record<string, unknown>).length === 1 &&
          (branch as Record<string, unknown>)['type'] === 'null'
        ),
    );
    if (nonNullBranches.length === 1 && nonNullBranches.length < branches.length) {
      fillRequiredNullableKeys(value, nonNullBranches[0]);
    }
    return;
  }
  if (!Array.isArray(value)) {
    const properties = record['properties'];
    if (properties && typeof properties === 'object') {
      const objectValue = value as Record<string, unknown>;
      const required = Array.isArray(record['required']) ? (record['required'] as string[]) : [];
      for (const [key, propSchema] of Object.entries(properties as Record<string, unknown>)) {
        if (!(key in objectValue)) {
          if (required.includes(key) && schemaAcceptsNull(propSchema)) {
            objectValue[key] = null;
          }
        } else if (objectValue[key] !== null) {
          fillRequiredNullableKeys(objectValue[key], propSchema);
        }
      }
    }
    return;
  }
  const items = record['items'];
  if (items && typeof items === 'object' && !Array.isArray(items)) {
    for (const item of value) fillRequiredNullableKeys(item, items);
  }
};

export const findPhaseShadowMismatch = (
  parsed: unknown,
  phase: string | undefined,
): {
  instancePath: string;
  keyword: string;
  message: string;
  additionalProperty?: string;
} | null => {
  if (!phase || phase === 'full') return null;
  if (phase !== 'narrative' && phase !== 'combat' && phase !== 'tactical') return null;
  if (!isPlainObject(parsed)) return null;
  try {
    // #782 FIX at a430d910: empty dropped sections are not mismatches.
    // Every full-valid reply carries combat_actions and map_actions (both
    // full-required), while narrative/combat phase schemas drop them with
    // additionalProperties:false — so without this, the counter fires on
    // nearly every narrative/combat turn and the zero-invalid flip gate
    // can never be met for those phases. #1159 extends the same rule to
    // extensions: a narrative turn carrying an empty-array combat_exits,
    // or a combat/tactical turn carrying an empty-array story extension,
    // is padding too — the phase declarations omit those sections, but
    // an empty array carries no content. (Object/boolean extensions have
    // no empty-array form, so only array extensions are ever padded.)
    // Remove a dropped section when it is an empty array (padding, not
    // content); a non-empty one stays and still flags by name. Deep copy:
    // the required-nullable fill below mutates nested objects, and the
    // caller's parsed reply must never gain keys. The JSON round-trip is
    // exact here — parsed came from JSON.parse.
    const comparison = JSON.parse(JSON.stringify(parsed)) as Record<string, unknown>;
    for (const section of [
      ...(PHASE_OMITTED_SECTIONS[phase] ?? []),
      ...phaseOmittedExtensionSections(phase),
    ]) {
      if (Array.isArray(comparison[section]) && comparison[section].length === 0) {
        delete comparison[section];
      }
    }
    // #1258 round 3: an absent required-nullable key is null, not a
    // mismatch — fill it before validation so the counter only fires on
    // present-but-wrong values and undeclared keys.
    const phaseSchema = dmResponseSchemaForPhase(phase);
    fillRequiredNullableKeys(comparison, phaseSchema);
    const validate = compiledSchemaValidator(phaseSchema);
    if (validate(comparison)) return null;
    const first = validate.errors?.[0];
    const additionalProperty =
      first?.keyword === 'additionalProperties'
        ? (first?.params as { additionalProperty?: unknown } | undefined)?.additionalProperty
        : undefined;
    return {
      instancePath: first?.instancePath ?? '',
      keyword: first?.keyword ?? '',
      message: first?.message ?? '',
      ...(typeof additionalProperty === 'string' ? { additionalProperty } : {}),
    };
  } catch {
    return null;
  }
};

/** Log one phase-only mismatch in the strict branch's shadow shape. */
const logPhaseShadowMismatch = (
  mismatch: { instancePath: string; keyword: string; message: string; additionalProperty?: string },
  phase: string,
  model: string,
): void => {
  logger.warn({
    msg: 'LLM_SCHEMA_SHADOW_INVALID',
    model,
    phase,
    instancePath: mismatch.instancePath,
    keyword: mismatch.keyword,
    message: mismatch.message,
    ...(mismatch.additionalProperty ? { additionalProperty: mismatch.additionalProperty } : {}),
  });
};

/**
 * Count the phase-only mismatch of reply text that already validated
 * against the request (full) schema. Returns 0 or 1. Never throws and never
 * breaks the turn for a shadow measurement.
 */
const countPhaseMismatchForText = (
  text: string,
  responseSchema: Record<string, unknown>,
  phase: string | undefined,
  model: string,
): number => {
  if (!phase || phase === 'full') return 0;
  try {
    const parsed = validateStructuredResponseText(text, responseSchema);
    const mismatch = findPhaseShadowMismatch(parsed, phase);
    if (!mismatch) return 0;
    logPhaseShadowMismatch(mismatch, phase, model);
    return 1;
  } catch {
    return 0;
  }
};

// #783: the tool path validates after stripping keys the schema does not name.
// Forced tool calls return extra top-level keys (e.g. `visual_prompt`) that the
// schema never declared; removing them keeps the reply usable.
const strippingSchemaAjv = new Ajv({ strict: false, allErrors: false, removeAdditional: 'all' });
const compiledStrippingValidators = new WeakMap<Record<string, unknown>, ValidateFunction>();

const compiledStrippingValidator = (schema: Record<string, unknown>): ValidateFunction => {
  let validate = compiledStrippingValidators.get(schema);
  if (!validate) {
    validate = strippingSchemaAjv.compile(schema);
    compiledStrippingValidators.set(schema, validate);
  }
  return validate;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * #783: Haiku on the forced-tool path sends `null` for optional fields it has
 * nothing for. A null on a property the schema names but does not require means
 * "absent", so drop it. Required properties keep their null and fail ajv.
 * Walks `properties` and array `items`; anyOf/oneOf and any other shape are
 * left alone (conservative).
 */
export const stripOptionalNulls = (value: unknown, schema: unknown): unknown => {
  if (!isPlainObject(schema)) return value;
  if (Array.isArray(value)) {
    const items = schema.items;
    if (!isPlainObject(items)) return value;
    return value.map((entry) => stripOptionalNulls(entry, items));
  }
  const properties = schema.properties;
  if (!isPlainObject(value) || !isPlainObject(properties)) return value;
  const required = Array.isArray(schema.required) ? schema.required : [];
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const named = Object.prototype.hasOwnProperty.call(properties, key);
    if (named && child === null && !required.includes(key)) continue;
    out[key] = named ? stripOptionalNulls(child, properties[key]) : child;
  }
  return out;
};

/**
 * #783: Haiku on the forced-tool path sometimes sends a nested object or array
 * as a JSON-encoded string (`"scene_spec": "{\"environment\":...}"`). Where the
 * schema says `object` or `array` and the value is a string that parses to that
 * same type, replace it with the parsed value and walk into it. Anything else
 * is left alone and still fails ajv. Walks `properties` and array `items`, as
 * stripOptionalNulls does; anyOf/oneOf and other shapes are left alone.
 *
 * #783: on the same object/array schemas, the string "null" (or an empty or
 * whitespace-only string) is Haiku's spelling of "no value". It becomes JSON null
 * here, so stripOptionalNulls drops it when the property is optional and leaves
 * it for ajv to reject when the property is required.
 */
export const parseStringifiedNested = (value: unknown, schema: unknown): unknown => {
  if (!isPlainObject(schema)) return value;
  if (typeof value === 'string') {
    if (schema.type !== 'object' && schema.type !== 'array') return value;
    const trimmed = value.trim();
    if (trimmed === 'null' || trimmed === '') return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      return value;
    }
    const typeMatches = schema.type === 'array' ? Array.isArray(parsed) : isPlainObject(parsed);
    return typeMatches ? parseStringifiedNested(parsed, schema) : value;
  }
  if (Array.isArray(value)) {
    const items = schema.items;
    if (!isPlainObject(items)) return value;
    return value.map((entry) => parseStringifiedNested(entry, items));
  }
  const properties = schema.properties;
  if (!isPlainObject(value) || !isPlainObject(properties)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = Object.prototype.hasOwnProperty.call(properties, key)
      ? parseStringifiedNested(child, properties[key])
      : child;
  }
  return out;
};

const TOOL_SCHEMA_DIAG_CHARS = 200;

const jsonTypeOf = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

/** Resolves a JSON pointer (ajv instancePath) against the validated data. */
const valueAtPointer = (root: unknown, pointer: string): unknown => {
  if (pointer === '') return root;
  let node: unknown = root;
  for (const raw of pointer.split('/').slice(1)) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[raw.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return node;
};

/**
 * #783 diagnostics: the tool-path failure log names the first ajv error's path,
 * the JSON type found there, and the first 200 characters of the value. No
 * full payload. The slice is the only reply text that reaches the log.
 */
const logToolSchemaFailure = (
  data: unknown,
  errors: ValidateFunction['errors'],
  phase?: string,
): void => {
  const first = errors?.[0];
  const instancePath = first?.instancePath ?? '';
  const value = valueAtPointer(data, instancePath);
  const rendered = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  logger.warn({
    msg: 'LLM_TOOL_SCHEMA_INVALID',
    // #782 item 8: same phase attribution as the shadow log above.
    ...(phase ? { phase } : {}),
    instancePath,
    keyword: first?.keyword ?? '',
    valueType: jsonTypeOf(value),
    valueHead: rendered.slice(0, TOOL_SCHEMA_DIAG_CHARS),
  });
};

/** #783: text:string check, then stringified nested values parsed, then optional nulls dropped, then the schema with unnamed keys stripped. Returns the normalized reply text. */
export const validateToolReplyText = (
  text: string,
  responseSchema: Record<string, unknown>,
  phase?: string,
): string => {
  const repair = repairReply(
    parseStringifiedNested(validateStructuredResponseText(text, responseSchema), responseSchema),
    responseSchema,
  );
  const parsed = stripOptionalNulls(repair.value, responseSchema);
  const validate = compiledStrippingValidator(responseSchema);
  if (!validate(parsed)) {
    logToolSchemaFailure(parsed, validate.errors, phase);
    throw new Error(
      `Structured response does not match schema: ${strippingSchemaAjv.errorsText(validate.errors)}`,
    );
  }
  repair.finish(parsed);
  if (Object.keys(repair.repaired).length > 0) {
    logger.info({ msg: 'LLM_REPLY_REPAIRED', fields: repair.repaired });
  }
  // validateStructuredResponseText has already guaranteed a string `text`
  // before stripOptionalNulls/parseStringifiedNested ran, so normalization
  // can assume it; its own doc comment states the invariants it preserves.
  if (parsed && typeof parsed === 'object') {
    const kind = normalizeReplyNarration(parsed as Record<string, unknown>);
    if (kind) {
      logger.info({ msg: 'LLM_REPLY_NARRATION_NORMALIZED', path: 'forced-tool', kind });
    }
  }
  return JSON.stringify(parsed);
};

/**
 * #875: the strict and instructed branches keep the model's raw string, so
 * normalize its narration at the text level (parse, normalize, re-serialize) —
 * re-serializing only when the narration actually changed, so a clean reply
 * keeps its exact bytes. Every caller reaches this only after
 * validateStructuredResponseText has had its say upstream or is about to:
 * prose never reaches here (the text:string check throws first); what shadow
 * mode can hand over is a JSON object with a string `text` that fails the
 * FULL schema. Text that does not parse as a reply object passes through
 * untouched regardless.
 */
export const normalizeStructuredReplyText = (
  text: string,
): { text: string; kind: NarrationNormalization | null } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/, '')
        .replace(/\s*```$/, ''),
    );
  } catch {
    return { text, kind: null };
  }
  if (!isPlainObject(parsed)) return { text, kind: null };
  const kind = normalizeReplyNarration(parsed);
  return kind ? { text: JSON.stringify(parsed), kind } : { text, kind: null };
};

/**
 * Strict-branch schema check mode, read once from LLM_STRICT_BRANCH_VALIDATION.
 * `shadow` (default): text:string is a hard check; the full schema is checked
 * and mismatches are logged (LLM_SCHEMA_SHADOW_INVALID) but the reply is kept.
 * `enforce`: the full schema is a hard check on the strict branch too.
 */
export type StrictBranchValidationMode = 'shadow' | 'enforce';
let strictBranchValidationMode: StrictBranchValidationMode =
  process.env.LLM_STRICT_BRANCH_VALIDATION?.trim().toLowerCase() === 'enforce'
    ? 'enforce'
    : 'shadow';

/** Test hook: switch the mode without reloading the module. */
export const setStrictBranchValidationModeForTests = (mode: StrictBranchValidationMode): void => {
  strictBranchValidationMode = mode;
};

/**
 * Strict branch (OpenRouter json_schema candidates, direct Gemini). Returns the
 * number of shadow-mode schema mismatches (0 or 1). Throws on a hard failure.
 * The shadow log carries no reply text: model plus the first ajv error's
 * instancePath, keyword and message.
 */
const validateStrictBranchText = (
  text: string,
  responseSchema: Record<string, unknown>,
  model: string,
  phase?: string,
): number => {
  if (strictBranchValidationMode === 'enforce') {
    validateFullSchemaText(text, responseSchema);
    return 0;
  }
  const parsed = validateStructuredResponseText(text, responseSchema);
  const validate = compiledSchemaValidator(responseSchema);
  if (validate(parsed)) return 0;
  const first = validate.errors?.[0];
  logger.warn({
    msg: 'LLM_SCHEMA_SHADOW_INVALID',
    model,
    // #782 item 8: the phase the turn's schema was picked for, so the shadow
    // week can attribute mismatches per phase (and per model) instead of
    // blending them. Absent on callers that predate phases.
    ...(phase ? { phase } : {}),
    instancePath: first?.instancePath ?? '',
    keyword: first?.keyword ?? '',
    message: first?.message ?? '',
  });
  return 1;
};

/**
 * Check if error indicates model is unavailable
 */
const isModelUnavailableError = (status: number, message: string) => {
  if (status === 404) return true;
  if (status === 400) {
    return (
      /model\s+(id\s+)?['"]?[^'"\s]+['"]?\s+is\s+not\s+valid/i.test(message) ||
      /unsupported\s+model/i.test(message) ||
      /could\s+not\s+be\s+resolved/i.test(message)
    );
  }
  return false;
};

/**
 * Parse model name from full path
 */
const parseModelName = (name: string | undefined): string | null => {
  if (!name) return null;
  const cleaned = name.trim();
  if (!cleaned) return null;
  const lastSlash = cleaned.lastIndexOf('/');
  return lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned;
};

/**
 * Build list of model candidates to try
 */
/**
 * Get available Gemini model IDs (cached)
 */
const getGeminiModelIds = async (apiKey: string): Promise<Set<string>> => {
  const now = Date.now();
  if (geminiModelCache && now - geminiModelCache.fetchedAt < GEMINI_MODEL_CACHE_TTL_MS) {
    return geminiModelCache.ids;
  }

  const ids = new Set<string>();
  const versions: Array<'v1' | 'v1beta'> = ['v1', 'v1beta'];

  for (const version of versions) {
    let pageToken: string | undefined;
    let safety = 0;
    do {
      const url = new URL(`https://generativelanguage.googleapis.com/${version}/models`);
      url.searchParams.set('key', apiKey);
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const resp = await fetch(url.toString(), {
        signal: AbortSignal.timeout(textProviderTimeoutMs()),
      });
      if (!resp.ok) break;
      const data = (await resp.json()) as {
        models?: Array<{ name?: string }>;
        nextPageToken?: string;
      };
      for (const model of data.models || []) {
        const parsed = parseModelName(model.name);
        if (parsed) ids.add(parsed);
      }
      pageToken = data.nextPageToken;
      safety += 1;
    } while (pageToken && safety < 5);
  }

  geminiModelCache = { ids, fetchedAt: now };
  return ids;
};

/**
 * Pick appropriate Gemini API version for model
 */
const pickGeminiApiVersion = (modelId: string): 'v1' | 'v1beta' => {
  return /^gemini-2\.5-/i.test(modelId) ? 'v1' : 'v1beta';
};

type OpenRouterStreamUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
};

type OpenRouterStreamResult = {
  text: string;
  /** #783: forced-tool-call arguments for choice 0, tool 0, joined in arrival order. */
  toolArguments: string;
  usage?: OpenRouterStreamUsage;
  /** #750 step 2: the last non-null `choices[0].finish_reason` seen on the stream. */
  finishReason?: string;
  /** A provider `error` event arrived on the stream after HTTP 200. */
  streamError?: string;
};

/**
 * #633 PR2: consume an OpenRouter chat-completions SSE stream (`stream: true`).
 * Fires `onToken` once per `choices[0].delta.content` increment, accumulates
 * the full completion text, and captures the `usage` object OpenRouter sends
 * on the final chunk. `:` keepalive comment lines are skipped; the stream
 * ends at `data: [DONE]`.
 */
const consumeOpenRouterStream = async (
  response: Response,
  onToken: (deltaText: string) => void,
): Promise<OpenRouterStreamResult> => {
  const result: OpenRouterStreamResult = { text: '', toolArguments: '' };
  if (!response.body) return { ...result, streamError: 'empty response body' };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const handleData = (data: string): void => {
    if (data === '[DONE]') return;
    let chunk: {
      choices?: Array<{
        delta?: {
          content?: string;
          tool_calls?: Array<{ index?: number; function?: { arguments?: string } }>;
        };
        finish_reason?: string | null;
      }>;
      usage?: OpenRouterStreamUsage;
      error?: { message?: string } | string;
    };
    try {
      chunk = JSON.parse(data) as typeof chunk;
    } catch {
      return;
    }
    if (chunk.error) {
      result.streamError =
        typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? 'stream error');
      return;
    }
    const delta = chunk.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      result.text += delta;
      onToken(delta);
    }
    // #783: forced-tool replies stream their JSON as tool-call argument
    // fragments. Only tool 0 of choice 0 is the DM reply (tool_choice names
    // one tool), matching the non-stream path's tool_calls[0].
    const toolCall = chunk.choices?.[0]?.delta?.tool_calls?.[0];
    if (toolCall && (toolCall.index ?? 0) === 0) {
      const fragment = toolCall.function?.arguments;
      if (typeof fragment === 'string' && fragment.length > 0) {
        result.toolArguments += fragment;
        onToken(fragment);
      }
    }
    const finishReason = chunk.choices?.[0]?.finish_reason;
    if (typeof finishReason === 'string' && finishReason.length > 0) {
      result.finishReason = finishReason;
    }
    if (chunk.usage) result.usage = chunk.usage;
  };
  const handleBlock = (block: string): void => {
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      const match = /^data:\s?(.*?)\r?$/.exec(line);
      if (match) handleData(match[1]);
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buffer.indexOf('\n\n')) >= 0) {
      handleBlock(buffer.slice(0, sep));
      buffer = buffer.slice(sep + 2);
    }
  }
  // Flush any buffered partial character, then a trailing event without a
  // terminating blank line (defensive).
  buffer += decoder.decode();
  if (buffer.length > 0) handleBlock(buffer);
  return result;
};

export class LLMProviderService {
  /**
   * Generate text via OpenRouter or Gemini
   */
  static async generate(options: LLMGenerateOptions): Promise<LLMResponse> {
    const {
      prompt,
      systemPrompt,
      model,
      maxTokens = 1000,
      temperature = 0.8,
      history,
      provider = 'openrouter',
      responseSchema,
      responseSchemaPhase,
      onToken,
      onAttemptStart,
      cachePrefixChars,
    } = options;

    try {
      if (provider === 'openrouter') {
        return await this.generateOpenRouter(
          prompt,
          model,
          maxTokens,
          temperature,
          history,
          responseSchema,
          systemPrompt,
          onToken,
          onAttemptStart,
          responseSchemaPhase,
          cachePrefixChars,
        );
      }

      if (provider === 'gemini') {
        return await this.generateGemini(
          prompt,
          model,
          maxTokens,
          temperature,
          history,
          responseSchema,
          systemPrompt,
          responseSchemaPhase,
        );
      }

      return { error: 'Unsupported provider', status: 400, text: '' };
    } catch (e) {
      logger.error({ msg: 'LLM_PROVIDER_ERROR', error: e });
      if (e instanceof CircuitOpenError) {
        // #350 B1: the breaker opens after 3 consecutive failures. During a
        // key-limit outage most degraded turns take this path, not the
        // chain-exhausted one below — carry the signal so the route still
        // shows the maintenance message and refunds the quota unit.
        const keyLimit = isProviderKeyLimitActive(provider);
        if (keyLimit) {
          logger.error({ msg: 'LLM_PROVIDER_KEY_LIMIT_CIRCUIT_OPEN', provider });
        }
        return {
          error: 'Provider temporarily unavailable',
          status: 503,
          provider: provider === 'gemini' ? 'gemini' : 'openrouter',
          retryAfter: e.retryAfterSec,
          ...(keyLimit ? { upstreamStatus: 403, providerKeyLimit: true } : {}),
          text: '',
        };
      }
      if (e instanceof LLMUpstreamError) {
        logger.error({
          msg: 'LLM_UPSTREAM_MODEL_ERROR',
          provider: e.provider,
          model: e.model,
          upstreamStatus: e.upstreamStatus,
          retryable: e.retryable,
          error: e.message,
        });
        return {
          error: 'LLM request failed',
          status: 502,
          provider: e.provider,
          model: e.model,
          upstreamStatus: e.upstreamStatus,
          retryable: e.retryable,
          text: '',
        };
      }
      if (e instanceof DOMException && e.name === 'TimeoutError') {
        getCircuitBreaker(`llm:${provider}`).onFailure();
        return {
          error: 'Provider timed out; retry the request',
          status: 503,
          retryAfter: 1,
          text: '',
        };
      }
      return { error: 'LLM request failed', status: 500, text: '' };
    }
  }

  /**
   * Internal OpenRouter implementation
   */
  private static async generateOpenRouter(
    prompt: string,
    model?: string,
    maxTokens = 1000,
    temperature = 0.8,
    history?: ChatMessage[],
    responseSchema?: Record<string, unknown>,
    systemPrompt?: string,
    onToken?: (deltaText: string) => void,
    onAttemptStart?: () => void,
    responseSchemaPhase?: string,
    cachePrefixChars?: number,
  ): Promise<LLMResponse> {
    const breaker = getCircuitBreaker('llm:openrouter');
    breaker.allowOrThrow();

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return { error: 'Service unavailable', status: 500, text: '' };
    }

    const textModel =
      model?.trim() || process.env.OPENROUTER_TEXT_MODEL || DEFAULT_OPENROUTER_TEXT_MODEL;
    const unsupportedStructuredModels = new Set(getStructuredOutputUnsupportedModels());
    const candidateModels = getOpenRouterModelCandidates(textModel).filter((candidate) => {
      const allowed = !responseSchema || !unsupportedStructuredModels.has(candidate);
      if (!allowed) {
        logger.warn({
          msg: 'LLM_OPENROUTER_MODEL_SKIPPED_UNSUPPORTED_STRUCTURED_OUTPUT',
          model: candidate,
        });
      }
      return allowed;
    });
    // #352: the stable system block goes first so the provider caches on the
    // prompt prefix; history and the volatile user prompt follow.
    // #633 PR3: the first `cache_control` breakpoint sits on the system block,
    // which is byte-identical across turns in the same combat state (see
    // buildSystemPrompt in src/services/ai/prompt-assembly.ts).
    // #352: the second sits after the scene lore at the start of the user
    // message, which stays the same while the scene does. Everything after it
    // changes every turn and must never be part of a cached prefix.
    const buildMessages = (
      systemText: string | undefined,
      cacheScene = false,
    ): OpenRouterChatMessage[] => {
      const built: OpenRouterChatMessage[] = [];
      if (typeof systemText === 'string' && systemText.length > 0) {
        built.push({
          role: 'system',
          content: [{ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } }],
        });
      }
      if (Array.isArray(history)) {
        for (const m of history) {
          if (m && m.role && typeof m.content === 'string') {
            built.push(m);
          }
        }
      }
      const splitAt = cacheScene ? (cachePrefixChars ?? 0) : 0;
      built.push({
        role: 'user',
        content:
          Number.isInteger(splitAt) &&
          splitAt > 0 &&
          splitAt < prompt.length &&
          // Never between the two halves of one character (a UTF-16 surrogate pair).
          (prompt.charCodeAt(splitAt - 1) & 0xfc00) !== 0xd800
            ? [
                {
                  type: 'text',
                  text: prompt.slice(0, splitAt),
                  cache_control: { type: 'ephemeral' },
                },
                { type: 'text', text: prompt.slice(splitAt) },
              ]
            : prompt,
      });
      return built;
    };
    // #352: off unless the host turns it on. A cache write costs more than plain
    // input, so the second breakpoint pays only when the scene text repeats.
    const sceneCacheEnabled = process.env.LLM_SCENE_CACHE_ENABLED === 'true';
    // #633: Anthropic candidates cannot take strict json_schema, so the schema
    // rides in the stable system text instead (same cache block, so it is
    // byte-identical across turns). Built once; candidates pick, never mutate.
    // #783: the volatile user message carries a JSON reminder. The conversation
    // still ends with that user message: Haiku 5.5 rejects an assistant prefill.
    const instructedMessages: OpenRouterChatMessage[] = responseSchema
      ? ((): OpenRouterChatMessage[] => {
          const built = buildMessages(
            [systemPrompt, `${SCHEMA_INSTRUCTION_LINE}\n${JSON.stringify(responseSchema)}`]
              .filter((part): part is string => typeof part === 'string' && part.length > 0)
              .join('\n\n'),
          );
          built[built.length - 1] = {
            role: 'user',
            content: `${prompt}\n\n${JSON_REMINDER_LINE}`,
          };
          return built;
        })()
      : [];

    type ORChatResp = {
      choices?: {
        message?: {
          content?: string;
          tool_calls?: { function?: { name?: string; arguments?: string } }[];
        };
        finish_reason?: string | null;
      }[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
      };
    };
    const attempts: string[] = [];
    let lastFailure: { status: number; details: string; retryAfter?: number } | null = null;
    // #350 N2: OR the key-limit signal across attempts (see orKeyLimitSignal).
    let keyLimitSeen = false;
    // LLM_STRICT_BRANCH_VALIDATION=shadow: count of accepted replies that failed the full schema.
    let schemaShadowInvalid = 0;
    // #46: attempts that failed because the reply hit its own token limit. That says nothing
    // about the provider, so a chain of only such failures does not count for the breaker.
    let truncatedFailures = 0;
    let unusableReplies = 0;

    for (let index = 0; index < candidateModels.length; index += 1) {
      const candidate = candidateModels[index];
      // #782 item 4: the capability profile replaces the scattered
      // modelSupportsStrictSchema conditional.
      const profile = getVendorCapabilityProfile(candidate);
      const strictSchema = !responseSchema || profile.strictJsonSchema;
      // #783: the schema as one forced tool. The tool path sends the plain
      // messages (no schema text) and reads the tool call's arguments.
      const toolSchema = Boolean(responseSchema) && profile.schemaDelivery === 'tool';
      const instructedSchema = Boolean(responseSchema) && profile.schemaDelivery === 'instructed';
      // #783: only the strict json_schema request needs provider routing
      // constrained. The instructed-schema, tool and schema-less paths send no
      // `provider` field.
      const strictRequest = Boolean(responseSchema && strictSchema);
      const cacheScene = sceneCacheEnabled && profile.promptCache;
      const reqBody = {
        model: candidate,
        messages: instructedSchema
          ? instructedMessages
          : toolSchema
            ? buildMessages(
                `${systemPrompt ?? ''}\nThe options belong only in the options field; never append an options block to text.`,
                cacheScene,
              )
            : buildMessages(systemPrompt, cacheScene),
        max_tokens: maxTokens,
        // #783: omitted for vendors whose OpenRouter endpoints reject
        // `temperature` alongside require_parameters (anthropic/).
        ...(profile.supportsTemperature ? { temperature } : {}),
        // #352: ask OpenRouter for the usage detail object so cache hits are
        // visible (`usage.prompt_tokens_details.cached_tokens`).
        usage: { include: true },
        // #782 item 4 / #783: route the strict json_schema request only to
        // providers that support its parameters, so the schema is never
        // silently dropped.
        ...(strictRequest ? { provider: { require_parameters: true } } : {}),
        // #633 PR2: stream tokens when the caller wants progress callbacks.
        // Usage rides the final stream chunk automatically.
        ...(onToken ? { stream: true } : {}),
        ...(strictRequest
          ? {
              response_format: {
                type: 'json_schema',
                json_schema: { name: 'structured_response', strict: true, schema: responseSchema },
              },
            }
          : {}),
        // #783: the DM schema as ONE forced tool. tool_choice names it, so the
        // model cannot answer in prose.
        ...(toolSchema && responseSchema
          ? {
              tools: [
                {
                  type: 'function',
                  function: {
                    name: DM_REPLY_TOOL_NAME,
                    description: 'The DM reply for this turn.',
                    parameters: responseSchema,
                  },
                },
              ],
              tool_choice: { type: 'function', function: { name: DM_REPLY_TOOL_NAME } },
            }
          : {}),
      };

      for (let retry = 0; retry < (responseSchema ? 2 : 1); retry += 1) {
        attempts.push(candidate);
        onAttemptStart?.();
        try {
          const response = await llmFetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              'HTTP-Referer': process.env.APP_ORIGIN || 'http://localhost:5173',
              'X-Title': 'AI Adventure Scribe',
            },
            body: JSON.stringify(reqBody),
            signal: AbortSignal.timeout(textProviderTimeoutMs()),
          });

          if (response.ok) {
            let text: string;
            let usage: ORChatResp['usage'] | undefined;
            let finishReason: string | null | undefined;
            if (onToken) {
              // #633 PR2: accumulate the streamed completion, firing the
              // token callback per delta. Everything below (validation,
              // retry, usage accounting) is shared with the non-stream path.
              const streamed = await consumeOpenRouterStream(response, onToken);
              if (streamed.streamError) {
                lastFailure = { status: 502, details: streamed.streamError };
                logger.warn({
                  msg: 'LLM_OPENROUTER_STREAM_EVENT_ERROR',
                  model: candidate,
                  retry: retry + 1,
                  error: streamed.streamError,
                });
                continue;
              }
              // #783: a forced-tool reply carries its JSON in the argument
              // fragments; content stays empty on that path.
              text =
                toolSchema && streamed.text.length === 0 && streamed.toolArguments.length > 0
                  ? streamed.toolArguments
                  : streamed.text;
              usage = streamed.usage;
              finishReason = streamed.finishReason;
            } else {
              const data = (await response.json()) as ORChatResp;
              const message = data.choices?.[0]?.message;
              // #783: on the tool path the reply is the forced tool call's
              // arguments (a JSON string). Other paths read message.content.
              const toolArguments = message?.tool_calls?.[0]?.function?.arguments;
              text =
                toolSchema && typeof toolArguments === 'string'
                  ? toolArguments
                  : (message?.content ?? '');
              usage = data.usage;
              finishReason = data.choices?.[0]?.finish_reason;
            }
            const outputTokens = usage?.completion_tokens ?? 0;
            // #750 step 2: surface a provider-truncated reply (hit the token
            // ceiling) so a cut-off turn is visible in logs. Never logs reply
            // or prompt text.
            if (isTruncatedFinishReason(finishReason)) {
              logger.warn({
                msg: 'LLM_REPLY_TRUNCATED',
                provider: 'openrouter',
                model: candidate,
                finishReason,
                maxTokens,
                ...(outputTokens > 0 ? { outputTokens } : {}),
              });
            }
            const schemaPath = toolSchema
              ? 'forced-tool'
              : strictSchema
                ? 'strict-json-schema'
                : 'schema-as-instructions';
            if (responseSchema) text = repairToolCallMarkup(text, schemaPath, candidate);
            if (responseSchema && !toolSchema) {
              // #875: normalize the narration BEFORE branch validation, so
              // what is validated (and what the strict branch's shadow
              // counter describes) is the text that actually ships: an
              // options appendix stripped, an envelope nested in `text`
              // unwrapped with its fields adopted. Tool replies are
              // normalized inside validateToolReplyText instead.
              const normalized = normalizeStructuredReplyText(text);
              if (normalized.kind) {
                logger.info({
                  msg: 'LLM_REPLY_NARRATION_NORMALIZED',
                  path: strictSchema ? 'strict-json-schema' : 'schema-as-instructions',
                  model: candidate,
                  kind: normalized.kind,
                });
                text = normalized.text;
              }
            }
            if (responseSchema) {
              try {
                // #782 item 2: full schema on every path. The strict branch
                // used to trust the provider's enforcement; providers may
                // silently ignore unsupported keywords, so validate here too.
                // The strict branch runs in shadow mode by default (see
                // validateStrictBranchText); the instructed branch logs
                // phase-only mismatches as shadow invalids and keeps the
                // reply, and stays hard only for genuinely malformed replies
                // (see the else branch below).
                if (toolSchema) {
                  // #782 HOLD item 1 + FIX at 87c8e32f: compare the
                  // normalized tool arguments against the phase schema
                  // with keys the full schema does not declare removed —
                  // the tool path previously swallowed phase mismatches
                  // silently, and comparing raw pre-strip arguments
                  // counted #783-tolerated extras as phase mismatches.
                  // The full schema's own stripping validator over a clone
                  // removes exactly the undeclared keys, at every nesting
                  // level, while full-named wrong-phase sections survive,
                  // so genuine phase defects stay visible. The mismatch is
                  // only logged when the reply validates against the full
                  // schema below (a reply invalid under today's schema is
                  // already the tool failure, not a phase-only mismatch);
                  // the clone is never shipped.
                  let toolPhaseMismatch: {
                    instancePath: string;
                    keyword: string;
                    message: string;
                    additionalProperty?: string;
                  } | null = null;
                  try {
                    const preStrip = stripOptionalNulls(
                      repairReply(
                        parseStringifiedNested(
                          validateStructuredResponseText(text, responseSchema),
                          responseSchema,
                        ),
                        responseSchema,
                      ).value,
                      responseSchema,
                    );
                    const comparisonInput = JSON.parse(JSON.stringify(preStrip)) as unknown;
                    compiledStrippingValidator(responseSchema)(comparisonInput);
                    toolPhaseMismatch = findPhaseShadowMismatch(
                      comparisonInput,
                      responseSchemaPhase,
                    );
                  } catch {
                    toolPhaseMismatch = null;
                  }
                  // #783: tool path validates after stripping unnamed keys, and
                  // the reply carries the stripped text.
                  text = validateToolReplyText(text, responseSchema, responseSchemaPhase);
                  if (toolPhaseMismatch && responseSchemaPhase) {
                    logPhaseShadowMismatch(toolPhaseMismatch, responseSchemaPhase, candidate);
                    schemaShadowInvalid += 1;
                  }
                } else if (strictSchema) {
                  const strictInvalid = validateStrictBranchText(
                    text,
                    responseSchema,
                    candidate,
                    responseSchemaPhase,
                  );
                  schemaShadowInvalid += strictInvalid;
                  // True shadow: only compare against the phase when the
                  // reply is valid under today's schema; a full-invalid
                  // reply is already logged + counted above.
                  if (strictInvalid === 0) {
                    schemaShadowInvalid += countPhaseMismatchForText(
                      text,
                      responseSchema,
                      responseSchemaPhase,
                      candidate,
                    );
                  }
                } else {
                  // #782 item 8, shadow-only on the instructed branch too. A
                  // phase-schema mismatch must not hard-fail a reply that was
                  // valid under yesterday's full schema (the full schema
                  // REQUIRED the dropped sections, so padding them is the
                  // models' established habit). If the text validates against
                  // the full live schema, it fails the phase schema but passes
                  // the full one — a phase-only defect, whatever its shape
                  // (a padded dropped section, a kind-split narrowing, a
                  // story field on a fight turn): log it as a shadow invalid
                  // with the phase and keep the reply. Genuinely malformed
                  // replies (bad JSON, or a mismatch against the full schema
                  // too) still throw, preserving today's retry/failover path
                  // exactly.
                  try {
                    validateFullSchemaText(text, responseSchema);
                    // #782 HOLD item 1 (true shadow): valid under today's
                    // schema — compare against the phase and log a
                    // phase-only mismatch. The catch below already logs the
                    // phase-as-request configuration (keep path), so this
                    // runs only on the success path: no double log.
                    schemaShadowInvalid += countPhaseMismatchForText(
                      text,
                      responseSchema,
                      responseSchemaPhase,
                      candidate,
                    );
                  } catch (phaseError) {
                    const details =
                      phaseError instanceof Error ? phaseError.message : String(phaseError);
                    if (
                      responseSchemaPhase &&
                      responseSchemaPhase !== 'full' &&
                      !details.startsWith('Structured response is not valid JSON') &&
                      validatesAgainstLiveSchema(text)
                    ) {
                      const phaseValidate = compiledSchemaValidator(responseSchema);
                      const parsed = validateStructuredResponseText(text, responseSchema);
                      phaseValidate(parsed);
                      const first = phaseValidate.errors?.[0];
                      logger.warn({
                        msg: 'LLM_SCHEMA_SHADOW_INVALID',
                        model: candidate,
                        phase: responseSchemaPhase,
                        instancePath: first?.instancePath ?? '',
                        keyword: first?.keyword ?? '',
                        message: first?.message ?? '',
                      });
                      // Counted like a strict-branch shadow keep, so
                      // usage-based shadow accounting covers both branches
                      // (self-review round 2, nit N1).
                      schemaShadowInvalid += 1;
                    } else {
                      throw phaseError;
                    }
                  }
                }
              } catch (validationError) {
                unusableReplies += 1;
                if (isTruncatedFinishReason(finishReason)) truncatedFailures += 1;
                lastFailure = {
                  status: 502,
                  details:
                    validationError instanceof Error
                      ? validationError.message
                      : String(validationError),
                };
                // #350 FIX round 2: validation text is local, not upstream —
                // never feed it into the key-limit verdict (a model reply
                // containing "limit" must not page). The 502 status also gates
                // message matching in isProviderKeyLimitError.
                // #783: a prose reply on the instructed branch will not improve on
                // a same-prompt retry — fail over to the next candidate now.
                logToolCallMarkupRejected(lastFailure.details, schemaPath, candidate);
                const proseReply =
                  !strictSchema &&
                  lastFailure.details.startsWith('Structured response is not valid JSON');
                logger.warn({
                  msg: 'LLM_OPENROUTER_STRUCTURED_RESPONSE_INVALID',
                  model: candidate,
                  retry: retry + 1,
                  error: lastFailure.details,
                  ...(proseReply ? { proseReply: true } : {}),
                });
                if (proseReply) break;
                continue;
              }
            }
            breaker.onSuccess();
            // #350 B1: the key works again — drop the key-limit signal so a
            // later breaker-open (from unrelated failures) is not misread.
            setProviderKeyLimitActive('openrouter', false);
            const inputTokens = usage?.prompt_tokens ?? 0;
            // #352: prompt-cache accounting. Absent details mean no cache
            // information (older path or provider without caching).
            const cachedInputTokens = usage?.prompt_tokens_details?.cached_tokens ?? 0;
            const cacheWriteTokens = usage?.prompt_tokens_details?.cache_write_tokens ?? 0;
            return {
              text,
              model: candidate,
              provider: 'openrouter',
              usage: {
                inputTokens,
                outputTokens,
                totalTokens: usage?.total_tokens ?? inputTokens + outputTokens,
                cachedInputTokens,
                cacheWriteTokens,
                // #782 item 4: log which schema-delivery path this turn used.
                // Only meaningful when a schema was requested.
                ...(responseSchema
                  ? {
                      schemaDelivery: toolSchema
                        ? ('forced-tool-call' as const)
                        : strictSchema
                          ? ('strict-json-schema' as const)
                          : ('schema-as-instructions' as const),
                    }
                  : {}),
                ...(schemaShadowInvalid > 0 ? { schemaShadowInvalid } : {}),
              },
            };
          }

          const errText = await response.text();
          lastFailure = {
            status: response.status,
            details: errText,
            retryAfter: retryAfterSeconds(response),
          };
          keyLimitSeen = orKeyLimitSignal(keyLimitSeen, lastFailure.status, lastFailure.details);
        } catch (error) {
          const details = error instanceof Error ? error.message : String(error);
          lastFailure = { status: 503, details, retryAfter: 1 };
          keyLimitSeen = orKeyLimitSignal(keyLimitSeen, lastFailure.status, lastFailure.details);
        }
        if (retry === 0 && responseSchema) continue;
      }
      const nextCandidate = candidateModels[index + 1];
      if (nextCandidate) logFailover(candidate, nextCandidate, lastFailure?.status);
    }

    if (attempts.length === 0 || truncatedFailures < attempts.length) breaker.onFailure();
    const upstreamStatus = lastFailure?.status ?? 503;
    const retryable = isRetryableUpstreamStatus(upstreamStatus);
    // #350 B2: compute the key-limit verdict once — OR'd across every model
    // attempt (N2) — and carry it on the result, so the alert and the route
    // honor the same determination.
    const keyLimit = orKeyLimitSignal(keyLimitSeen, upstreamStatus, lastFailure?.details);
    setProviderKeyLimitActive('openrouter', keyLimit);
    logger.error({
      msg: 'LLM_OPENROUTER_CHAIN_EXHAUSTED',
      provider: 'openrouter',
      model: textModel,
      upstreamStatus,
      retryable,
      attempts,
      keyLimit,
      details: lastFailure?.details,
    });
    // #350: a dead provider key degrades every turn silently; page once per 15 min.
    if (keyLimit) {
      alertProviderKeyLimit({ provider: 'openrouter', model: textModel, upstreamStatus });
    }
    return {
      error: 'LLM request failed',
      status: upstreamStatus,
      provider: 'openrouter',
      model: textModel,
      upstreamStatus,
      retryable,
      providerKeyLimit: keyLimit,
      unusableReply: attempts.length > 1 && unusableReplies === attempts.length,
      details: process.env.NODE_ENV !== 'production' ? lastFailure?.details : undefined,
      attempts: process.env.NODE_ENV !== 'production' ? attempts : undefined,
      retryAfter: lastFailure?.retryAfter ?? (retryable ? 2 : undefined),
      text: '',
    };
  }

  /**
   * Internal Gemini implementation
   */
  private static async generateGemini(
    prompt: string,
    model?: string,
    maxTokens = 1000,
    temperature = 0.8,
    history?: ChatMessage[],
    responseSchema?: Record<string, unknown>,
    systemPrompt?: string,
    responseSchemaPhase?: string,
  ): Promise<LLMResponse> {
    const breaker = getCircuitBreaker('llm:gemini');
    breaker.allowOrThrow();

    const apiKey = process.env.GOOGLE_GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return { error: 'Service unavailable', status: 500, text: '' };
    }

    const preferredModel =
      typeof model === 'string' && model.trim()
        ? model.trim()
        : process.env.GEMINI_TEXT_MODEL || DEFAULT_GEMINI_TEXT_MODEL;
    const candidateModels = getGeminiModelCandidates(preferredModel);

    const toGeminiRole = (role: ChatMessage['role']): 'user' | 'model' => {
      if (role === 'assistant') {
        return 'model';
      }
      return 'user';
    };

    const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [];
    if (Array.isArray(history)) {
      for (const m of history) {
        if (m?.content && m.role) {
          contents.push({ role: toGeminiRole(m.role), parts: [{ text: m.content }] });
        }
      }
    }
    contents.push({ role: 'user', parts: [{ text: prompt }] });

    const geminiBody: any = {
      contents,
      generationConfig: {
        maxOutputTokens: maxTokens,
        temperature,
        ...(responseSchema ? { responseMimeType: 'application/json', responseSchema } : {}),
      },
      // #352: the stable system block travels as Gemini's native system
      // instruction, so implicit prompt caching sees the same stable prefix.
      ...(typeof systemPrompt === 'string' && systemPrompt.length > 0
        ? { systemInstruction: { parts: [{ text: systemPrompt }] } }
        : {}),
    };

    const attempts: string[] = [];
    let successPayload: any = null;
    let successText: string | null = null;
    let successModel: string | null = null;
    let lastFailure: { status: number; details: string; retryAfter?: number } | null = null;
    // #350 N2: OR the key-limit signal across attempts (see orKeyLimitSignal).
    let keyLimitSeen = false;
    let availableModels: Set<string> | null = null;
    // LLM_STRICT_BRANCH_VALIDATION=shadow: count of accepted replies that failed the full schema.
    let schemaShadowInvalid = 0;
    // #46: attempts that failed because the reply hit its own token limit. That says nothing
    // about the provider, so a chain of only such failures does not count for the breaker.
    let truncatedFailures = 0;
    let unusableReplies = 0;

    for (let index = 0; index < candidateModels.length; index += 1) {
      const candidate = candidateModels[index];
      const version = pickGeminiApiVersion(candidate);
      for (let retry = 0; retry < (responseSchema ? 2 : 1); retry += 1) {
        attempts.push(`${candidate} [${version}]`);
        let response: Response;
        try {
          response = await llmFetch(
            `https://generativelanguage.googleapis.com/${version}/models/${encodeURIComponent(candidate)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(geminiBody),
              signal: AbortSignal.timeout(textProviderTimeoutMs()),
            },
          );
        } catch (error) {
          lastFailure = {
            status: 503,
            details: error instanceof Error ? error.message : String(error),
            retryAfter: 1,
          };
          keyLimitSeen = orKeyLimitSignal(keyLimitSeen, lastFailure.status, lastFailure.details);
          break;
        }

        if (response.ok) {
          const payload = await response.json();
          // The parts join is computed once, here: validation, narration
          // normalization and the returned text all read this same string.
          const candidateText = ((payload as any)?.candidates?.[0]?.content?.parts || [])
            .map((part: { text?: string }) => part?.text)
            .filter(Boolean)
            .join('\n');
          let attemptText = candidateText;
          if (responseSchema) {
            // #875: normalize the narration BEFORE validation, like the
            // OpenRouter strict branch, so the validated text is the text
            // that ships (appendix stripped, nested envelope unwrapped).
            attemptText = repairToolCallMarkup(candidateText, 'gemini', candidate);
            const normalized = normalizeStructuredReplyText(attemptText);
            if (normalized.kind) {
              logger.info({
                msg: 'LLM_REPLY_NARRATION_NORMALIZED',
                path: 'gemini',
                model: candidate,
                kind: normalized.kind,
              });
              attemptText = normalized.text;
            }
            try {
              const strictInvalid = validateStrictBranchText(
                attemptText,
                responseSchema,
                candidate,
                responseSchemaPhase,
              );
              schemaShadowInvalid += strictInvalid;
              // #782 HOLD item 1 (true shadow): only compare against the
              // phase when the reply is valid under today's schema.
              if (strictInvalid === 0) {
                schemaShadowInvalid += countPhaseMismatchForText(
                  attemptText,
                  responseSchema,
                  responseSchemaPhase,
                  candidate,
                );
              }
            } catch (validationError) {
              unusableReplies += 1;
              if (isTruncatedFinishReason(payload?.candidates?.[0]?.finishReason)) {
                truncatedFailures += 1;
              }
              lastFailure = {
                status: 502,
                details:
                  validationError instanceof Error
                    ? validationError.message
                    : String(validationError),
              };
              // #350 FIX round 2: validation text is local, not upstream —
              // never feed it into the key-limit verdict (a model reply
              // containing "limit" must not page). The 502 status also gates
              // message matching in isProviderKeyLimitError.
              logToolCallMarkupRejected(lastFailure.details, 'gemini', candidate);
              logger.warn({
                msg: 'LLM_GEMINI_STRUCTURED_RESPONSE_INVALID',
                model: candidate,
                retry: retry + 1,
                error: lastFailure.details,
              });
              continue;
            }
          }
          successPayload = payload;
          successModel = candidate;
          successText = attemptText;
          break;
        }

        const errText = await response.text();
        lastFailure = {
          status: response.status,
          details: errText,
          retryAfter: retryAfterSeconds(response),
        };
        keyLimitSeen = orKeyLimitSignal(keyLimitSeen, lastFailure.status, lastFailure.details);

        if (isModelUnavailableError(response.status, errText)) {
          if (!availableModels) {
            try {
              availableModels = await getGeminiModelIds(apiKey);
            } catch (fetchErr) {
              logger.warn({ msg: 'LLM_GEMINI_MODEL_LIST_FETCH_FAILED', error: fetchErr });
            }
          }
          if (availableModels && !availableModels.has(candidate)) {
            logger.warn({
              msg: 'LLM_GEMINI_MODEL_UNAVAILABLE',
              candidate,
              available: Array.from(availableModels).join(', '),
            });
          } else {
            logger.warn({ msg: 'LLM_GEMINI_MODEL_REJECTED', candidate, errText });
          }
          break;
        }

        logger.warn({
          msg: 'LLM_GEMINI_REQUEST_FAILED',
          candidate,
          status: response.status,
          errText,
        });
        break;
      }
      if (successPayload && successModel) break;
      const nextCandidate = candidateModels[index + 1];
      if (nextCandidate) logFailover(candidate, nextCandidate, lastFailure?.status);
    }

    if (!successPayload || !successModel) {
      if (attempts.length === 0 || truncatedFailures < attempts.length) breaker.onFailure();
      const status = lastFailure?.status ?? 400;
      const details =
        lastFailure?.details || `All Gemini model attempts failed. Tried: ${attempts.join(', ')}`;
      const retryable = isRetryableUpstreamStatus(status);
      // #350 B2: compute the key-limit verdict once — OR'd across every model
      // attempt (N2) — and carry it on the result, so the alert and the route
      // honor the same determination.
      const keyLimit = orKeyLimitSignal(keyLimitSeen, status, lastFailure?.details);
      setProviderKeyLimitActive('gemini', keyLimit);
      logger.error({
        msg: 'LLM_GEMINI_CHAIN_EXHAUSTED',
        provider: 'gemini',
        model: preferredModel,
        upstreamStatus: status,
        retryable,
        attempts,
        keyLimit,
        details,
      });
      // #350: a dead provider key degrades every turn silently; page once per 15 min.
      if (keyLimit) {
        alertProviderKeyLimit({ provider: 'gemini', upstreamStatus: status });
      }
      return {
        error: 'LLM request failed',
        status,
        provider: 'gemini',
        model: preferredModel,
        upstreamStatus: status,
        retryable,
        providerKeyLimit: keyLimit,
        unusableReply: attempts.length > 1 && unusableReplies === attempts.length,
        details: process.env.NODE_ENV !== 'production' ? details : undefined,
        attempts: process.env.NODE_ENV !== 'production' ? attempts : undefined,
        retryAfter: lastFailure?.retryAfter ?? (retryable ? 2 : undefined),
        text: '',
      };
    }

    if (successModel !== preferredModel) {
      logger.warn({
        msg: 'LLM_GEMINI_FALLBACK',
        requested: preferredModel,
        using: successModel,
        attempts: attempts.join(', '),
      });
    }

    breaker.onSuccess();
    // #350 B1: the key works again — drop the key-limit signal so a
    // later breaker-open (from unrelated failures) is not misread.
    setProviderKeyLimitActive('gemini', false);
    const data = successPayload as any;
    const candidates = data?.candidates || [];
    const first = candidates[0];
    const parts: Array<{ text?: string }> = first?.content?.parts || [];
    const joinedText = parts
      .map((p) => p?.text)
      .filter(Boolean)
      .join('\n');
    // The winning attempt's text (already narration-normalized when a schema
    // was requested); the join above is only the fallback.
    const text = successText ?? joinedText;
    const metadata = data?.usageMetadata || {};
    const inputTokens = Number(metadata.promptTokenCount || 0);
    const outputTokens = Number(metadata.candidatesTokenCount || 0);
    // #750 step 2: Gemini reports `candidates[0].finishReason`; MAX_TOKENS
    // means the reply was cut at maxOutputTokens. Never logs reply text.
    if (isTruncatedFinishReason(first?.finishReason)) {
      logger.warn({
        msg: 'LLM_REPLY_TRUNCATED',
        provider: 'gemini',
        model: successModel,
        finishReason: first.finishReason,
        maxTokens,
        ...(outputTokens > 0 ? { outputTokens } : {}),
      });
    }
    return {
      text: text || '',
      model: successModel,
      provider: 'gemini',
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: Number(metadata.totalTokenCount || inputTokens + outputTokens),
        // #352: Gemini's implicit cache read count for this turn.
        cachedInputTokens: Number(metadata.cachedContentTokenCount || 0),
        // #782 item 4: Gemini always takes the strict schema path, when a
        // schema was requested.
        ...(responseSchema ? { schemaDelivery: 'strict-json-schema' as const } : {}),
        ...(schemaShadowInvalid > 0 ? { schemaShadowInvalid } : {}),
      },
    };
  }

  /**
   * Extract memories via LLM
   */
  static async extract(options: LLMExtractOptions): Promise<LLMResponse> {
    const { prompt, maxTokens = 1000 } = options;

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return { error: 'Service unavailable', status: 500, text: '' };
    }

    const models = getOpenRouterExtractionModelCandidates();
    let lastFailure: { model: string; status: number; details: string } | null = null;

    const messages: ChatMessage[] = [{ role: 'user', content: prompt }];

    for (let index = 0; index < models.length; index += 1) {
      const model = models[index];
      try {
        const reqBody = {
          model,
          messages,
          max_tokens: maxTokens,
          // Lower temp for structured extraction. #783: omitted for vendors
          // that reject `temperature` (same gate as the chat path).
          ...(getVendorCapabilityProfile(model).supportsTemperature ? { temperature: 0.3 } : {}),
        };

        const response = await llmFetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': process.env.APP_ORIGIN || 'http://localhost:5173',
            'X-Title': 'AI Adventure Scribe - Memory Extraction',
          },
          body: JSON.stringify(reqBody),
          signal: AbortSignal.timeout(textProviderTimeoutMs()),
        });

        if (!response.ok) {
          const errText = await response.text();
          lastFailure = { model, status: response.status, details: errText };
          logger.warn({ msg: 'LLM_EXTRACT_MODEL_FAILED', model, status: response.status, errText });
          const nextModel = models[index + 1];
          if (nextModel) logFailover(model, nextModel, lastFailure.status);
          continue; // Try next model
        }

        type ORChatResp = {
          choices?: { message?: { content?: string } }[];
          usage?: OpenRouterStreamUsage;
        };
        const data = (await response.json()) as ORChatResp;
        const text: string = data.choices?.[0]?.message?.content ?? '';

        logger.info({
          msg: 'LLM_EXTRACT_SUCCESS',
          model,
          promptLength: prompt.length,
          responseLength: text.length,
        });
        const inputTokens = data.usage?.prompt_tokens ?? 0;
        const outputTokens = data.usage?.completion_tokens ?? 0;
        return {
          text,
          model,
          provider: 'openrouter',
          usage: {
            inputTokens,
            outputTokens,
            totalTokens: data.usage?.total_tokens ?? inputTokens + outputTokens,
            cachedInputTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
            cacheWriteTokens: data.usage?.prompt_tokens_details?.cache_write_tokens ?? 0,
          },
        };
      } catch (err) {
        lastFailure = {
          model,
          status: 503,
          details: err instanceof Error ? err.message : String(err),
        };
        logger.warn({ msg: 'LLM_EXTRACT_ERROR', model, error: err });
        const nextModel = models[index + 1];
        if (nextModel) logFailover(model, nextModel, lastFailure.status);
        continue; // Try next model
      }
    }

    // All models failed. Keep the final provider status for the route-level 502 mapping.
    const lastModel = lastFailure?.model || models[models.length - 1];
    const upstreamStatus = lastFailure?.status || 503;
    const retryable = isRetryableUpstreamStatus(upstreamStatus);
    logger.error({ msg: 'LLM_EXTRACT_ALL_FAILED', models });
    return {
      error: 'All extraction models failed',
      status: upstreamStatus,
      provider: 'openrouter',
      model: lastModel,
      upstreamStatus,
      retryable,
      details: process.env.NODE_ENV !== 'production' ? lastFailure?.details : undefined,
      text: '',
    };
  }
}
