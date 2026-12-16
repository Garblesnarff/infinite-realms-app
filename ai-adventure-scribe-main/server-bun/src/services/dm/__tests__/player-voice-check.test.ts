import { describe, expect, it } from 'bun:test';

import { findPlayerVoiceLines } from '../player-voice-check.js';

describe('#2046 findPlayerVoiceLines (shadow)', () => {
  it('finds a Player: line whatever follows', () => {
    expect(findPlayerVoiceLines('The door opens.\nPlayer: I step inside.')).toEqual([
      'player_label',
    ]);
    expect(findPlayerVoiceLines('**Player:** "Who goes there?"')).toEqual(['player_label']);
  });

  it('finds You: and hero-name lines only with quoted speech', () => {
    expect(findPlayerVoiceLines('You: "I draw my blade."')).toEqual(['you_label']);
    expect(findPlayerVoiceLines('You: hear a scream.')).toEqual([]);
    expect(findPlayerVoiceLines('Mara: "Stay back!"', { heroName: 'Mara' })).toEqual([
      'hero_label',
    ]);
    expect(findPlayerVoiceLines('Mara: "Stay back!"')).toEqual([]);
  });

  it('does not count words the player actually sent this turn', () => {
    expect(
      findPlayerVoiceLines('You: "Who goes there?"', { playerInput: 'I shout "Who goes there?"' }),
    ).toEqual([]);
  });

  it('leaves mid-line labels and NPC speech alone', () => {
    expect(
      findPlayerVoiceLines('The keeper says: "Mind the marsh."\nShe asks the player: "Ready?"'),
    ).toEqual([]);
  });
});
