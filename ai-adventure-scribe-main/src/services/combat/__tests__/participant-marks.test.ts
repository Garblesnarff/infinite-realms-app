import { describe, expect, it } from 'vitest';

import { participantMarks } from '../participant-marks';

const participant = (over: Record<string, unknown>) =>
  ({ conditions: [], isDead: false, currentHitPoints: 7, ...over }) as never;
const held = { spellId: 'hold-person', label: 'Held', text: 'is held and cannot move or act.' };

describe('what lies on a creature (#2271)', () => {
  it('names the spell once, not the spell and its condition', () => {
    const marks = participantMarks(
      participant({ spellMarks: [held], conditions: [{ name: 'Paralyzed' }, { name: 'prone' }] }),
    );
    expect(marks.map(({ label }) => label)).toEqual(['Held', 'Prone']);
  });

  it('is empty for a creature with nothing on it, and for a body', () => {
    expect(participantMarks(participant({}))).toEqual([]);
    expect(participantMarks(participant({ spellMarks: [held], isDead: true }))).toEqual([]);
    expect(participantMarks(participant({ spellMarks: [held], currentHitPoints: 0 }))).toEqual([]);
  });
});
