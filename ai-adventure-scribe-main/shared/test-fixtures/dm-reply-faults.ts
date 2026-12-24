/**
 * #782: the faults seen in real Haiku 5.5 replies, as fields to lay over a valid reply.
 * The two "null" texts and the `bridge` environment are from Hetzner's probes (#2197, #2184);
 * the unknown voice category is from the server log's field name, its value made up.
 */
export const NULL_TEXT_FAULT = { final_beat_reached: 'null', tracker_changes: 'null' };

export const UNKNOWN_ENUM_FAULT = {
  combat_transition: 'start',
  scene_spec: { environment: 'bridge', seed: null, sceneDescription: 'A rope bridge.' },
  narration_segments: [{ type: 'dm', text: 'The ropes creak.', voice_category: 'troll_chieftain' }],
};
