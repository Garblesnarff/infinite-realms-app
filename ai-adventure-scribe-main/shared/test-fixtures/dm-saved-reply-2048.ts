/**
 * #2048: one resumed old session and one DM turn whose reply never reached the screen.
 *
 * The server test (`server-bun/src/routes/v1/__tests__/dm-saved-reply-2048.real-db.test.ts`)
 * seeds this history, plays `BREATH_TURN` through the real `POST /v1/llm/generate` with the
 * stream cut before `done`, and reads the session back through the real
 * `GET /v1/sessions/:id/messages` and `GET /v1/sessions/:id/trackers`. It asserts the reply row
 * has exactly `SAVED_REPLY_ROW_KEYS` and the trackers equal `BREATH_AFTER_TURN`.
 *
 * The client test (`saved-reply-recovery.test.tsx`) feeds `savedReplyPage` and
 * `BREATH_AFTER_TURN` to the client as those two routes' bodies, so both halves agree on the wire.
 *
 * "October shape": 29 earlier turns stamped in October 2026, as the QA session was, with the
 * older snake_case `roll_requests` context key on some DM rows. The text is invented; no row is
 * copied from production.
 */

/** The client reads this many newest rows when it looks for the turn's saved reply. */
export const SAVED_REPLY_WINDOW = 20;

export const OCTOBER_TURN_COUNT = 29;

export interface OctoberRow {
  speakerType: 'player' | 'dm';
  message: string;
  timestamp: Date;
  context: Record<string, unknown> | null;
}

/** 29 turns (58 rows), one per ten minutes from 2026-10-14 19:00Z. */
export const octoberHistory = (): OctoberRow[] => {
  const start = Date.parse('2026-10-14T19:00:00.000Z');
  const rows: OctoberRow[] = [];
  for (let turn = 0; turn < OCTOBER_TURN_COUNT; turn += 1) {
    const at = start + turn * 10 * 60_000;
    rows.push({
      speakerType: 'player',
      message: `I hold my breath and push deeper into the flooded passage (turn ${turn + 1}).`,
      timestamp: new Date(at),
      context: null,
    });
    rows.push({
      speakerType: 'dm',
      message: `The water presses in from every side, and the Breath Clock ticks on (turn ${turn + 1}).`,
      timestamp: new Date(at + 60_000),
      context:
        turn % 3 === 0
          ? { intent: 'response', roll_requests: [] }
          : { emotion: 'neutral', intent: 'response' },
    });
  }
  return rows;
};

/** The clock as it stood before the turn (Hark saw 1/6 on screen). */
export const BREATH_BEFORE_TURN = { name: 'Breath', value: 1, limit: 6 } as const;

/** The server's clock after the turn (Hark saw 0/6 only after a reload). */
export const BREATH_AFTER_TURN = [{ name: 'Breath', value: 0, limit: 6 }];

export const BREATH_TURN = {
  playerInput: 'I surface in the air pocket and take a long, slow breath.',
  reply: {
    text: 'You break the surface into a pocket of stale air. Your lungs fill, and the panic loosens its grip.',
    options: [],
    narration_segments: [],
    roll_requests: [],
    combat_transition: 'none',
    combatants: [],
    combat_actions: [],
    map_actions: [],
    handout_actions: [],
    scene_spec: null,
    tracker_changes: [{ name: 'Breath', set: 0 }],
  },
};

/** The keys of one row of `GET /v1/sessions/:id/messages` (session-messages.ts `mapMessage`). */
export const SAVED_REPLY_ROW_KEYS = [
  'context',
  'created_at',
  'game_sessions',
  'id',
  'images',
  'message',
  'sequence_number',
  'session_id',
  'speaker_id',
  'speaker_type',
  'timestamp',
  'updated_at',
];

/** One `GET /v1/sessions/:id/messages` page whose newest row is the turn's saved reply. */
export const savedReplyPage = (params: {
  sessionId: string;
  replyId: string;
  playerRowId: string;
}): {
  messages: Array<Record<string, unknown>>;
  total: number;
  hasMore: boolean;
} => {
  const gameSessions = { id: params.sessionId, character_id: 'character-2048', characters: null };
  const total = OCTOBER_TURN_COUNT * 2 + 2;
  return {
    messages: [
      {
        id: params.playerRowId,
        session_id: params.sessionId,
        speaker_type: 'player',
        speaker_id: null,
        message: BREATH_TURN.playerInput,
        context: null,
        images: null,
        sequence_number: total - 1,
        timestamp: '2026-12-15T03:20:00.000Z',
        created_at: '2026-12-15T03:20:00.000Z',
        updated_at: '2026-12-15T03:20:00.000Z',
        game_sessions: gameSessions,
      },
      {
        id: params.replyId,
        session_id: params.sessionId,
        speaker_type: 'dm',
        speaker_id: null,
        message: BREATH_TURN.reply.text,
        context: {
          emotion: 'neutral',
          intent: 'response',
          combat_transition: 'none',
          provisional: true,
        },
        images: null,
        sequence_number: total,
        timestamp: '2026-12-15T03:20:40.000Z',
        created_at: '2026-12-15T03:20:40.000Z',
        updated_at: '2026-12-15T03:20:40.000Z',
        game_sessions: gameSessions,
      },
    ],
    total,
    hasMore: true,
  };
};
