/**
 * #2234: two turns of one fight, where the first story is saved after the second turn's engine line.
 *
 * Shared on purpose. The client test asserts that the save queue sends exactly `lateStoryWireBody`;
 * the server test posts that same body through the real route.
 */
export const LATE_STORY_IDS = {
  player1: '22340000-0000-4000-8000-000000000001',
  engine1: '22340000-0000-4000-8000-000000000002',
  npc1: '22340000-0000-4000-8000-000000000003',
  engine2: '22340000-0000-4000-8000-000000000004',
  story1: '22340000-0000-4000-8000-000000000005',
} as const;

export const LATE_STORY = {
  text: 'Your blade finds the goblin, and it answers with a wild cut.',
  timestamp: '2026-12-24T19:00:30.000Z',
  context: {
    emotion: 'neutral',
    intent: 'response',
    combat_transition: 'none' as const,
    tellsThroughRowId: LATE_STORY_IDS.npc1,
  },
};

/** The first story as the client saves it. */
export const lateStoryWireBody = {
  id: LATE_STORY_IDS.story1,
  message: LATE_STORY.text,
  speaker_type: 'dm',
  context: {
    location: null,
    emotion: 'neutral',
    intent: 'response',
    tellsThroughRowId: LATE_STORY_IDS.npc1,
    handouts: null,
    combat_transition: 'none',
    scene_spec: false,
    combat_engine_blocks: null,
    combat_ended: false,
    narration_segments: null,
  },
  timestamp: LATE_STORY.timestamp,
};
