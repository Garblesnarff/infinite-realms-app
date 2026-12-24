import { deadPersonSpellings } from '../../../shared/dead-person-spellings';

import logger from '@/lib/logger';
import { reportNarrationShadowHit } from '@/services/client-failure-reporting';

/** #1595 shadow: a DM reply narrates a ledger-dead named NPC acting. Reports only; changes nothing. */
export const NARRATED_DEAD_NPC_SHADOW_REASON = 'narrated_dead_npc_acting';

/**
 * Acting verbs a reply can give a dead NPC (#1595, Run M16: "Dutch Pellam steps into the ring").
 * Present and past forms. Each pattern carries a name; the shadow logs and reports names only.
 */
const ACTING_PATTERNS: ReadonlyArray<{ name: string; verbs: string }> = [
  {
    name: 'attack',
    // `hit`/`hits` count only when "you", a pronoun, or a non-ground object follows.
    verbs:
      '(?:attacks?|attacked|attacking|strikes?|struck|swings?|swung|slash(?:es|ed)?|lunges?|lunged|stabs?|stabbed|shoots?|shot|hurls?|hurled|fights?|fought|fighting|engages?|engaged|parr(?:y|ies|ied)|(?:hits?|hit)\\s+(?:you|your|him|her|them|(?:the|a|an)\\s+(?!(?:sand|ground|floor|stone|rock|dirt|wall|water|earth|ice|dust|mud|cobbles?)\\b)[a-z]+))',
  },
  {
    name: 'speech',
    verbs:
      '(?:says?|said|speaks?|spoke|replies|replied|shouts?|shouted|growls?|growled|asks?|asked|whispers?|whispered|answers?|answered|calls? out|called out)',
  },
  {
    name: 'return_or_entry',
    verbs:
      '(?:(?:steps?|stepped)(?: back)? (?:into|onto|forward|out)|enters?|entered|returns?|returned|comes? back|came back|rises?|rose|stands? up|stood up|approaches|approached|advances?|advanced|climbs?|climbed)',
  },
  // #2177: what only the living do while nothing else happens.
  {
    name: 'presence',
    verbs: '(?:grins?|smiles?|laughs?|nods?|waits?|watches|stands(?! up)|sits|warns?)',
  },
];

/** "X is alive": the copula that the act patterns step around (#2177). */
const stateRe = (name: string): RegExp =>
  new RegExp(
    `\\b${escapeRegExp(name)}\\b(?:,[^,.]{0,60},)?\\s+(?:is|remains)\\s+(?:still\\s+)?(?:alive|here|standing|waiting)\\b`,
    'i',
  );

/** Double- and curly-quoted speech, stripped before the act and negation checks. */
const QUOTED_RE = /"[^"]*"|“[^”]*”/g;

/** A negated sentence ("does not attack") is not an act. */
const NEGATION_RE = /\b(?:not|never|no longer|cannot|nothing|nor)\b|n['’]t\b/i;

/** "kneels beside Dutch and smiles": the name is not the one who acts. */
const NAME_IS_OBJECT_RE = /\b(?:beside|over|of|for)\s+$/i;

/** A status line the engine wrote and the scene shows as TRUE (not a `believes` line). */
const ENGINE_DEAD_STATUS_RE = /^\s*status = \{[^}]*"state":"dead"[^}]*\}\s+\(engine\b/m;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The names of the NPCs the rendered `<scene_state>` marks dead by an engine-written status fact
 * (narrative-ledger-core.ts `renderSceneStateFromFacts`). A `believes` line does not count.
 */
export function deadNpcNamesFromSceneState(block: string | null | undefined): string[] {
  if (!block) return [];
  const names: string[] = [];
  for (const entity of block.matchAll(/<entity type="npc" name="([^"]+)">([\s\S]*?)<\/entity>/g)) {
    if (ENGINE_DEAD_STATUS_RE.test(entity[2] ?? '')) names.push(entity[1] ?? '');
  }
  return names.filter(Boolean);
}

/**
 * The acting-pattern for a dead NPC who is the subject of the sentence: the name, not followed by
 * a copula, then a verb later in the same sentence (a comma clause or "and" may sit between).
 * "X's body hits", "X is dead, and ... shouts" and a bare mention ("the late X") do not match.
 */
function subjectActRe(name: string, verbs: string): RegExp {
  return new RegExp(
    `\\b${escapeRegExp(name)}\\s+(?!(?:is|was|were|are|lies|lay|be)\\b)[^]*?\\b${verbs}\\b`,
    'i',
  );
}

/**
 * The full name is read as its short form, so "Dutch Pellam's body" stays a possessive and a
 * surname is never the start of the act. A creature name has no short form.
 */
function shortened(sentence: string, dead: string): { text: string; name: string } {
  const [full, short] = deadPersonSpellings(dead);
  if (!full || !short) return { text: sentence, name: dead };
  const whole = new RegExp(`\\b${escapeRegExp(full)}\\b`, 'gi');
  return { text: sentence.replace(whole, (match) => match.split(/\s+/)[0]!), name: short };
}

/**
 * The pattern matches, the name is written with a capital, and nothing up to the act negates it.
 * A later "not a killing blow" does not.
 */
function claims(sentence: string, pattern: RegExp): boolean {
  const match = pattern.exec(sentence);
  if (!match || match[0][0] !== match[0][0]!.toUpperCase()) return false;
  if (NAME_IS_OBJECT_RE.test(sentence.slice(0, match.index))) return false;
  return !NEGATION_RE.test(sentence.slice(0, match.index + match[0].length));
}

/** The acting-pattern names found in a reply, sorted. Narration only: quoted speech is ignored. */
export function narratedDeadNpcActingPatterns(
  text: string | null | undefined,
  deadNames: readonly string[],
): string[] {
  if (!text || deadNames.length === 0) return [];
  const names = new Set<string>();
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    const narration = sentence.replace(QUOTED_RE, ' ');
    for (const dead of deadNames) {
      const { text: claim, name: spelling } = shortened(narration, dead);
      for (const { name, verbs } of ACTING_PATTERNS) {
        if (claims(claim, subjectActRe(spelling, verbs))) names.add(name);
      }
      if (claims(claim, stateRe(spelling))) names.add('alive');
    }
  }
  return [...names].sort();
}

export interface NarratedDeadNpcShadowParams {
  narration: string | null | undefined;
  sessionId: string | undefined;
  sceneStateBlock: string | null | undefined;
}

/**
 * #1595 shadow: logs `DM_NARRATION_SHADOW` and reports `narrated_dead_npc_acting` (pattern names
 * only) when a reply narrates a dead NPC acting. It returns nothing and never edits the reply.
 * Fails open: any error is swallowed, so the turn goes through as it would without the shadow.
 */
export function shadowNarratedDeadNpcActing(params: NarratedDeadNpcShadowParams): void {
  try {
    const dead = deadNpcNamesFromSceneState(params.sceneStateBlock);
    if (dead.length === 0) return;
    const patterns = narratedDeadNpcActingPatterns(params.narration, dead);
    if (patterns.length === 0) return;
    logger.warn('DM_NARRATION_SHADOW', {
      reason: NARRATED_DEAD_NPC_SHADOW_REASON,
      sessionId: params.sessionId,
      branch: 'narrative',
      patterns,
    });
    reportNarrationShadowHit('narrated_dead_npc_acting', params.sessionId, patterns);
  } catch {
    // Fail open: a shadow must never break the turn.
  }
}
