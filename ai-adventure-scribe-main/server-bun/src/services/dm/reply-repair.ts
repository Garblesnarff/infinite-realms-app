/**
 * #782: small faults in a DM reply that are repaired before validation, so they do not cost a
 * second model call. Only two kinds: the text "null" where the field may be empty, and an
 * unknown value in a display-only field. Required fields and the values the engine acts on
 * are not touched.
 */
import { getCanonicalVoiceCategory } from './dm-response-schema.js';

/** Haiku's spelling of "no value". */
export const isNullText = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().toLowerCase() === 'null';

type Schema = Record<string, unknown>;

const isObject = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The non-null branch of a `anyOf: [schema, null]` pad, else the schema itself. */
const unwrap = (schema: Schema): { schema: Schema; nullable: boolean } => {
  const branches = schema.anyOf;
  if (!Array.isArray(branches)) return { schema, nullable: false };
  const rest = branches.filter((b) => !(isObject(b) && b.type === 'null'));
  // A union of several shapes is never guessed at.
  return rest.length === 1 && rest.length < branches.length && isObject(rest[0])
    ? { schema: rest[0], nullable: true }
    : { schema: {}, nullable: rest.length < branches.length };
};

export interface ReplyRepair {
  value: unknown;
  /** Repairs made, counted by field path without array indexes. */
  repaired: Record<string, number>;
  /** Writes the null for a required display field, after the schema has passed the reply. */
  finish: (validated: unknown) => void;
}

export function repairReply(input: unknown, responseSchema: Schema): ReplyRepair {
  const repaired: Record<string, number> = {};
  const count = (path: string): void => {
    repaired[path] = (repaired[path] ?? 0) + 1;
  };

  const walk = (value: unknown, raw: Schema, path: string): unknown => {
    const { schema } = unwrap(raw);
    if (Array.isArray(value)) {
      const items = schema.items;
      return isObject(items) ? value.map((entry) => walk(entry, items, path)) : value;
    }
    const properties = schema.properties;
    if (!isObject(value) || !isObject(properties)) return value;
    const required = Array.isArray(schema.required) ? schema.required : [];
    const out: Schema = {};
    for (const [key, child] of Object.entries(value)) {
      const property = Object.prototype.hasOwnProperty.call(properties, key)
        ? properties[key]
        : undefined;
      const at = `${path}/${key}`;
      // #782: a map action's "null" stays as sent. Its one loose item schema would let the
      // repair turn a refused move into an accepted one with no square, and the reverse.
      if (!isObject(property) || at === '/map_actions') {
        out[key] = child;
        continue;
      }
      const { nullable } = unwrap(property);
      if (isNullText(child) && (nullable || !required.includes(key))) {
        count(at);
        if (nullable) out[key] = null;
        continue;
      }
      out[key] = walk(child, property, at);
    }
    return out;
  };

  const value = walk(input, responseSchema, '');
  const reply = isObject(value) ? value : {};

  if (Array.isArray(reply.narration_segments)) {
    for (const segment of reply.narration_segments) {
      if (!isObject(segment) || typeof segment.voice_category !== 'string') continue;
      const known = getCanonicalVoiceCategory(segment.voice_category);
      if (known === segment.voice_category) continue;
      if (known) segment.voice_category = known;
      else delete segment.voice_category;
      count('/narration_segments/voice_category');
    }
  }

  // scene_spec.environment is required, so the schema would refuse a null. Validate with a
  // known value in its place and write the null afterwards. The entry gate then builds its
  // default room, as it does for any scene it cannot use.
  let clearEnvironment = false;
  const scene = reply.scene_spec;
  const environments = environmentValues(responseSchema);
  if (isObject(scene) && typeof scene.environment === 'string' && environments.length > 0) {
    const known = scene.environment.trim().toLowerCase();
    if (known !== scene.environment && environments.includes(known)) {
      scene.environment = known;
      count('/scene_spec/environment');
    } else if (!environments.includes(scene.environment)) {
      scene.environment = environments[0];
      clearEnvironment = true;
      count('/scene_spec/environment');
    }
  }

  return {
    value,
    repaired,
    finish: (validated) => {
      if (clearEnvironment && isObject(validated) && isObject(validated.scene_spec)) {
        validated.scene_spec.environment = null;
      }
    },
  };
}

function environmentValues(responseSchema: Schema): unknown[] {
  const properties = responseSchema.properties;
  if (!isObject(properties) || !isObject(properties.scene_spec)) return [];
  const scene = unwrap(properties.scene_spec).schema.properties;
  if (!isObject(scene) || !isObject(scene.environment)) return [];
  return Array.isArray(scene.environment.enum) ? scene.environment.enum : [];
}
