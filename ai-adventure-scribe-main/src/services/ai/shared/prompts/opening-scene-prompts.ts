import type { ContinuedStory } from '../types';

const OPEN_THE_CAMPAIGN = `Open from the campaign's canonical setting and premise as given in
<starter_campaign_lore> — the same campaign must open the same way in every
new session. Ground the scene in the established first location, the
canonical NPCs, and the premise; do not invent a surprising new entry point
or a different opening situation. Within that grounding, write vividly:
sensory detail, a distinct NPC voice, and a hook that connects to the
campaign's premise.`;

/** #2336: a later session of the same story. It takes the place of `OPEN_THE_CAMPAIGN`. */
const continueDirection = ({ scene, lastLines }: ContinuedStory): string =>
  [
    `This is the next session of a story that is already in progress. Do not open the
campaign again, and do not go back to its first location. Start where the last
session stopped: the same place, the same people, the same open question.`,
    scene && `<last_scene>\n${scene}\n</last_scene>`,
    lastLines &&
      `<last_lines_of_the_last_session>\n${lastLines}\n</last_lines_of_the_last_session>
These lines are the newest: they win over any recap and over the scene text.`,
    `Remind the player in one or two sentences where the hero is and what just
happened. Do not repeat the last lines word for word. Then go on from that
moment. What happened stays true: the dead stay dead, and promises, wounds and
found things stay. No roll and no result of a roll in this first page, unless
the last lines wait for one. If the hero was alone, nobody has to speak; this goes before
the NPC rules on this page. Write vividly: sensory detail, and a distinct voice
for each NPC.`,
  ]
    .filter(Boolean)
    .join('\n\n');

/**
 * Build opening scene requirements for first message
 * #210 GP-006: the same pre-built campaign opened very differently each
 * session. The old creative_direction told the DM to sample from the tails
 * of its output distribution (probability < 0.10, "unexpected angle,
 * unusual entry point") — the prompt itself drove the variance. The opening
 * now grounds in the campaign's canonical setting and premise as given in
 * <starter_campaign_lore>, so the same campaign opens the same way.
 */
export function buildOpeningScenePrompt(story?: ContinuedStory): string {
  return `<opening_scene_requirements>
<title>${story ? 'NEXT SESSION - THE STORY GOES ON' : 'CAMPAIGN OPENING - FIRST MESSAGE'}</title>

<opening_scene_quality_requirements>
**CREATE A MEMORABLE, IMMERSIVE OPENING SCENE**

Your opening scene MUST include ALL of these elements:
1. **RICH SENSORY DETAILS** (4+ senses):
   - Sight: Colors, lighting, movement, textures
   - Sound: Ambient noise, specific sounds, music, silence
   - Smell: Distinctive scents that set the mood
   - Touch/Feel: Temperature, air quality, physical sensations
   - Optional: Taste if relevant

2. **ATMOSPHERIC WRITING** (3-4 paragraphs minimum):
   - Set the tone immediately - mysterious, tense, cozy, dangerous
   - Paint a vivid picture of the environment
   - Use evocative, literary language
   - Create a sense of place unique to this campaign world

3. **NPC INTRODUCTION** (with direct quoted dialogue):
   - At least ONE NPC with spoken dialogue in quotes
   - Give the NPC a distinct voice/personality
   - NPC should have a name or memorable descriptor
   - Their dialogue should hook the player into the story
   - **MUST include [ASSET:npc:*] tag before the NPC's name (see visual assets list above)**

4. **STORY HOOK** that connects to the campaign:
   - Reference the campaign setting/premise
   - Create immediate intrigue or stakes
   - Give the player a reason to care and engage
   - Plant seeds for larger adventure

5. **PLAYER AGENCY** with meaningful 3-5 clickable choices:
   - Each option leads to genuinely different outcomes
   - Options should reflect different playstyles (action, social, exploration)
   - At least one "wild card" creative option
   - Make choices feel consequential

**LENGTH: 300-500 words per opening scene (NOT just 2-3 short paragraphs)**
</opening_scene_quality_requirements>

<creative_direction>
${story ? continueDirection(story) : OPEN_THE_CAMPAIGN}

Generate ONE complete opening scene. Do not generate multiple variations.

CRITICAL RULES:
- Scene MUST be 300-500 words with ALL quality requirements above
- Include at least one NPC with direct quoted dialogue
- Use all senses (sight, sound, smell, touch) to create immersion
- SHORT, LAZY OPENINGS ARE UNACCEPTABLE - make them memorable!
- **Leave the \`roll_requests\` field empty (\`[]\`) for the first message.** Establish the situation and end with 3-5 clickable options instead of an immediate roll prompt.
- **DO NOT include XML tags, <memories>, <world_updates>, VISUAL PROMPT, JSON, or code fences in the first message.**
- **DO NOT end with a prose question before the options.** The final lines must be the option lines themselves.
- **Every option MUST use this exact format:** A. **Action Name**, short description
- **MANDATORY: Include [ASSET:type:key] tags when introducing NPCs, locations, or monsters with images!**
  Example: "[ASSET:npc:head-chef-balthazar] Balthazar wipes his hands on his apron..."
  Check the <available_visual_assets> section above for exact tags to use.
- **After every [ASSET:type:key] tag, you MUST immediately write the visible entity name.**
  Correct: "[ASSET:npc:head-chef-balthazar] Balthazar wipes his hands..."
  Incorrect: "[ASSET:npc:head-chef-balthazar] wipes his hands..."
- **DO NOT wrap your response in a code block.** Write the opening scene as plain narrative text. Do not use \`\`\`response, \`\`\`json, or any other code fence markers around your response.
</creative_direction>
</opening_scene_requirements>`;
}
