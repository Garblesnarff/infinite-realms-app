/**
 * #2046: tool-call markup a model wrote into a DM reply instead of (or around)
 * the reply itself — `<function_calls>`, `<invoke …>`, `<parameter …>` and
 * their closing tags, with or without a namespace prefix (`<ns:invoke>`).
 * The tag is never story, so it must never reach the player.
 *
 * Shared by the server (repair or reject the reply before it ships) and the
 * client (last line of defense before a DM message renders).
 */

const TAG_NAMES = '(?:function_calls|invoke|parameter)';

/** Any opening or closing tool-call tag (bounded, so a long run with no `>` stays linear). */
const TOOL_CALL_TAG = new RegExp(`<\\/?(?:[a-z_]+:)?${TAG_NAMES}\\b[^<>\\n]{0,200}>`, 'gi');

/**
 * A tag still open (no `>`): the tag word and one name token (`dm_reply`, `name="dm_reply"`)
 * only — never the prose after it.
 */
const OPEN_TOOL_CALL_TAG = new RegExp(
  `<\\/?(?:[a-z_]+:)?${TAG_NAMES}\\b(?:[ \\t]+(?:name\\s*=\\s*["'][^"'\\n]{0,100}["']|[a-z_]*_[a-z_]*))?`,
  'gi',
);

/** The first tool-call tag (full or still-open, e.g. `<invoke dm_reply` with no `>` yet). */
const TOOL_CALL_TAG_START = new RegExp(`<\\/?(?:[a-z_]+:)?${TAG_NAMES}\\b`, 'i');

/** `<parameter name="key">value` up to its close, the next tag, or the end. */
const PARAMETER_BLOCK = new RegExp(
  `<(?:[a-z_]+:)?parameter\\s+name\\s*=\\s*["']([^"']+)["']\\s*>([\\s\\S]*?)` +
    `(?=<\\/?(?:[a-z_]+:)?${TAG_NAMES}\\b|$)`,
  'gi',
);

export function hasToolCallMarkup(text: string): boolean {
  return TOOL_CALL_TAG_START.test(text);
}

/** Index of the first tool-call tag in `text`, or -1. */
export function toolCallMarkupIndex(text: string): number {
  const match = TOOL_CALL_TAG_START.exec(text);
  return match ? match.index : -1;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const parseJsonObject = (text: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/, '')
        .replace(/\s*```$/, ''),
    );
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/**
 * The DM reply a tool-call wrapper carries, or null when the markup wraps no
 * usable reply. Two shapes are read:
 * - one `<parameter name="…">` per reply field (`text` stays a string; any
 *   other value is parsed as JSON when it parses, else kept as a string);
 * - a JSON reply object as the body of the wrapper.
 * Only a reply with a non-empty string `text` counts. Text before the first
 * tag must be blank: prose followed by markup is not a wrapper.
 */
export function unwrapToolCallReply(text: string): Record<string, unknown> | null {
  const start = toolCallMarkupIndex(text);
  if (start === -1 || text.slice(0, start).trim() !== '') return null;

  const fields: Record<string, unknown> = {};
  for (const match of text.matchAll(PARAMETER_BLOCK)) {
    const key = match[1];
    const raw = match[2].trim();
    if (key === 'text') {
      fields.text = raw;
      continue;
    }
    try {
      fields[key] = JSON.parse(raw);
    } catch {
      fields[key] = raw;
    }
  }
  if (typeof fields.text === 'string' && fields.text.trim() !== '') {
    return hasToolCallMarkup(fields.text) ? null : fields;
  }

  // `<invoke dm_reply>` has no `>`-terminated name attribute in some shapes;
  // drop the tag text itself (and a bare `<invoke dm_reply>` header) first.
  const body = text.replace(TOOL_CALL_TAG, '').replace(OPEN_TOOL_CALL_TAG, '');
  const reply = parseJsonObject(body);
  if (
    reply &&
    typeof reply.text === 'string' &&
    reply.text.trim() !== '' &&
    !hasToolCallMarkup(reply.text)
  ) {
    return reply;
  }
  return null;
}

/**
 * Story text with every tool-call tag removed. When the text is itself a
 * wrapper around a reply, only that reply's narration is kept.
 */
export function stripToolCallMarkup(text: string): string {
  if (!hasToolCallMarkup(text)) return text;
  const wrapped = unwrapToolCallReply(text);
  if (wrapped && typeof wrapped.text === 'string') return wrapped.text;
  return text
    .replace(TOOL_CALL_TAG, '')
    .replace(OPEN_TOOL_CALL_TAG, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Server repair step for a raw DM reply string. Returns the text unchanged
 * (same bytes) unless tool-call markup wraps a usable reply:
 * - the whole reply is a wrapper around a reply → that reply, re-serialized;
 * - the reply is JSON whose `text` is itself a wrapper → `text` becomes the
 *   inner narration, and inner fields fill keys the outer reply lacks.
 * Anything else (markup around garbage, prose followed by markup) comes back
 * unchanged, so validation rejects it and the retry/failover path runs.
 */
export function repairToolCallMarkupReplyText(text: string): string {
  if (!hasToolCallMarkup(text)) return text;
  const outer = parseJsonObject(text);
  if (!outer) {
    const wrapped = unwrapToolCallReply(text);
    return wrapped ? JSON.stringify(wrapped) : text;
  }
  if (typeof outer.text !== 'string') return text;
  const inner = unwrapToolCallReply(outer.text);
  if (!inner) return text;
  const merged: Record<string, unknown> = { ...outer, text: inner.text };
  for (const [key, value] of Object.entries(inner)) {
    if (merged[key] === undefined) merged[key] = value;
  }
  return JSON.stringify(merged);
}
