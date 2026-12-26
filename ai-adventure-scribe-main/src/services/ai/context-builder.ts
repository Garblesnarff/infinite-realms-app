import { ContextBuilderPrompts } from './context-builder-prompts';
import { extractCampaignDetails } from './prompt-assembly';
import { CombatRulesPrompts } from './prompts/combat-rules-prompts';
import { RulesPrompts } from './prompts/rules-prompts';

import type { Memory } from '../memory-manager';
import type { SessionVoiceContext } from '../voice-consistency-service';
import type { GameContext, ChatMessage } from './shared/types';
import type { CombatDetectionResult } from '@/utils/combatDetection';

export class ContextBuilder {
  static async build(params: {
    context: GameContext;
    message: string;
    conversationHistory?: ChatMessage[];
    relevantMemories: Memory[];
    combatDetection?: CombatDetectionResult;
    voiceContext?: SessionVoiceContext | null;
    isFirstMessage?: boolean;
    /**
     * #2450: pre-rendered starter-campaign lore section (see
     * GameContextPrompts.buildGameContextSection). When undefined, the legacy
     * internal lore fetch runs.
     */
    loreSection?: string;
  }): Promise<string> {
    const { context, combatDetection, voiceContext, isFirstMessage, relevantMemories } = params;

    let contextPrompt = ContextBuilderPrompts.buildPersonaSection();
    // #2450: pass loreSection only when pre-rendered; the legacy 2-arg call
    // shape must be preserved for existing callers/tests.
    contextPrompt +=
      params.loreSection !== undefined
        ? await ContextBuilderPrompts.buildGameContextSection(
            context,
            relevantMemories,
            params.loreSection,
          )
        : await ContextBuilderPrompts.buildGameContextSection(context, relevantMemories);

    if (isFirstMessage) {
      if (context.previousSessionRecap) {
        contextPrompt += ContextBuilderPrompts.buildPreviousSessionRecapSection(
          context.previousSessionRecap,
        );
      }
      contextPrompt += ContextBuilderPrompts.buildOpeningSceneSection(context.continuedStory);
      contextPrompt += ContextBuilderPrompts.buildOpeningResponseStructureSection();
      contextPrompt += ContextBuilderPrompts.buildOpeningFinalRemindersSection();
      return contextPrompt;
    }

    // While combat is active the engine resolves attacks, spells and saves and the client drops
    // every DM roll_request (#2385), so every section sent then is its combat variant (#2400).
    const inCombat = combatDetection?.isCombat === true;
    contextPrompt += RulesPrompts.buildRulesOfPlaySection({ inCombat });

    if (combatDetection) {
      contextPrompt += CombatRulesPrompts.formatCombatContext(combatDetection);
      if (combatDetection.isCombat) {
        contextPrompt += CombatRulesPrompts.buildCombatRollRequirementsSection();
        contextPrompt += CombatRulesPrompts.buildSpatialTurnContractSection();
      }
    }

    if (voiceContext) {
      contextPrompt += ContextBuilderPrompts.buildVoiceOptimizationSection();
    }

    contextPrompt += ContextBuilderPrompts.buildResponseStructureSection({
      inCombat,
      oneShotCampaign: extractCampaignDetails(context).oneShotCampaign,
    });

    if (voiceContext) {
      contextPrompt += `\n**REMEMBER: Always respond in the JSON format with narration_segments for voice synthesis!**`;
    }

    contextPrompt += ContextBuilderPrompts.buildFinalRemindersSection({ inCombat });

    return contextPrompt;
  }
}
