import { logger } from '../../lib/logger.js';

/**
 * #2046 (SHADOW): a narration line that speaks AS the player — the DM wrote
 * the hero's words or action for them. Shapes, at line start (markdown
 * emphasis allowed around the label):
 * - `Player:` followed by anything (that label is never narration);
 * - `You:` or `<hero name>:` followed by quoted speech.
 * A line whose quoted words the player actually sent this turn is not
 * counted. Shadow only: callers log and count, the reply is not changed.
 */
export type PlayerVoiceKind = 'player_label' | 'you_label' | 'hero_label';

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const QUOTE_OPEN = `["“'‘]`;

const squash = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function findPlayerVoiceLines(
  narration: string,
  opts: { heroName?: string | null; playerInput?: string | null } = {},
): PlayerVoiceKind[] {
  const hero = opts.heroName?.trim();
  const sent = squash(opts.playerInput ?? '');
  const labels: Array<{ kind: PlayerVoiceKind; pattern: RegExp }> = [
    { kind: 'player_label', pattern: /^[*_\s]*player[*_]*\s*:[*_]*\s*(.+)$/i },
    {
      kind: 'you_label',
      pattern: new RegExp(`^[*_\\s]*you[*_]*\\s*:[*_]*\\s*(${QUOTE_OPEN}.+)$`, 'i'),
    },
  ];
  if (hero) {
    labels.push({
      kind: 'hero_label',
      pattern: new RegExp(
        `^[*_\\s]*${escapeRegExp(hero)}[*_]*\\s*:[*_]*\\s*(${QUOTE_OPEN}.+)$`,
        'i',
      ),
    });
  }
  const found: PlayerVoiceKind[] = [];
  for (const line of narration.split('\n')) {
    for (const { kind, pattern } of labels) {
      const match = pattern.exec(line);
      if (!match) continue;
      const spoken = squash(match[1]);
      if (spoken !== '' && sent !== '' && sent.includes(spoken)) break;
      found.push(kind);
      break;
    }
  }
  return found;
}

/** Log and count only (no text, no ids); the reply is never changed. */
export function logPlayerVoiceShadow(
  narration: unknown,
  opts: { heroName?: string | null; playerInput?: string | null; model?: string },
): number {
  if (typeof narration !== 'string' || narration === '') return 0;
  const kinds = findPlayerVoiceLines(narration, opts);
  if (kinds.length > 0) {
    logger.warn({
      msg: 'DM_PLAYER_VOICE_SHADOW',
      lines: kinds.length,
      kinds: [...new Set(kinds)].sort(),
      ...(opts.model ? { model: opts.model } : {}),
    });
  }
  return kinds.length;
}
