import React from 'react';
import { v4 as uuidv4 } from 'uuid';

import { isUnansweredReply } from './unanswered-reply';

import type { ExtendedGameSession, SessionStateUpdater } from '../../../types/session';
import type { TextReadyOptions } from '@/hooks/use-ai-response';
import type { ChatMessage } from '@/types/game';

import { useCharacter } from '@/contexts/CharacterContext';
import { useMemoryContext } from '@/contexts/MemoryContext';
import { useMessageContext } from '@/contexts/MessageContext';
import { useAIResponse } from '@/hooks/use-ai-response';
import logger from '@/lib/logger';
import { clearPendingInput } from '@/services/auth/TokenService';
import { parseDiceCommand } from '@/utils/diceCommandParser';
import { rollDice } from '@/utils/diceUtils';
import { stripEngineGeneratedLines } from '@/utils/engine-lines';
import { handleAsyncError } from '@/utils/error-handler';
import { checkSafetyCommands, processSafetyCommand } from '@/utils/safetyCommands';

interface UseMessageCommandHandlerProps {
  sessionId: string;
  updateGameSessionState: (newStateOrUpdater: SessionStateUpdater) => Promise<void>;
  onAIResponse?: (message: ChatMessage) => Promise<void>;
}

type TextReadyHandler = (message: ChatMessage, options: TextReadyOptions) => Promise<void> | void;

export const useMessageCommandHandler = ({
  sessionId,
  updateGameSessionState,
  onAIResponse,
}: UseMessageCommandHandlerProps) => {
  const { sendMessage, messages } = useMessageContext();
  const { extractMemories } = useMemoryContext();
  const { getAIResponse } = useAIResponse();
  const { state: characterState } = useCharacter();
  const character = characterState.character;

  const messagesRef = React.useRef(messages);
  React.useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const handleSafetyCommand = async (
    playerInput: string,
    aiResponseText?: string,
  ): Promise<{ isSafetyCommand: boolean }> => {
    const safetyCheck = await checkSafetyCommands(playerInput, sessionId, aiResponseText);

    if (safetyCheck.isSafetyCommand && safetyCheck.command) {
      logger.info(
        `🛡️ [Safety] ${aiResponseText ? 'Auto-triggered' : 'Manual'} safety command detected:`,
        safetyCheck.command,
      );

      // Current session state for safety command processor
      const currentSessionState = { is_paused: false }; // Simplified for now

      // Send safety command response
      let safetyResponse: ChatMessage;
      if (safetyCheck.response) {
        safetyResponse = safetyCheck.response;
        await sendMessage(safetyResponse);
      } else {
        safetyResponse = await processSafetyCommand(
          safetyCheck.command,
          sessionId,
          playerInput,
          aiResponseText,
          currentSessionState,
        );
        await sendMessage(safetyResponse);
      }

      // Store safety event in memory. extractMemories(content) takes the text only;
      // the options object it used to get was ignored (#450).
      await extractMemories(
        `${aiResponseText ? 'Auto-triggered safety' : 'Safety'} command ${safetyCheck.command.type} activated: ${safetyCheck.command.context}`,
      );

      // Handle pause/resume state changes
      if (safetyCheck.shouldPause) {
        await updateGameSessionState((prev: ExtendedGameSession) => ({
          ...prev,
          is_paused: true,
        }));
      } else if (safetyCheck.shouldResume) {
        await updateGameSessionState((prev: ExtendedGameSession) => ({
          ...prev,
          is_paused: false,
        }));
      }

      return { isSafetyCommand: true };
    }

    return { isSafetyCommand: false };
  };

  const handleDiceCommand = async (
    playerInput: string,
    onTextReady?: TextReadyHandler,
  ): Promise<{ isDiceCommand: boolean; unansweredRoll?: ChatMessage }> => {
    const diceCommand = parseDiceCommand(playerInput);
    if (!diceCommand) {
      return { isDiceCommand: false };
    }

    if (!diceCommand.isValid) {
      const errorMessage: ChatMessage = {
        text: diceCommand.error || 'Invalid dice command',
        sender: 'system',
        context: { intent: 'dice_command_error' },
      };
      await sendMessage(errorMessage);
      return { isDiceCommand: true };
    }

    let rollSent = false;
    try {
      const rollResult = rollDice(diceCommand.dieType, diceCommand.count, diceCommand.modifier, {
        advantage: diceCommand.advantage,
        disadvantage: diceCommand.disadvantage,
      });

      // #2134: the roll has its own id from the start. Without one, its unsaved copy in the history
      // matched the next identical roll, and that turn was skipped as a repeat.
      const diceRollMessage: ChatMessage = {
        id: uuidv4(),
        timestamp: new Date().toISOString(),
        text: `Rolled ${diceCommand.formula}${diceCommand.label ? ` for ${diceCommand.label}` : ''}`,
        sender: 'player',
        characterName: character?.name,
        characterAvatar: character?.avatar_url,
        context: {
          intent: 'dice_roll',
          diceRoll: {
            formula: diceCommand.formula,
            count: diceCommand.count,
            dieType: diceCommand.dieType,
            modifier: diceCommand.modifier,
            advantage: diceCommand.advantage,
            disadvantage: diceCommand.disadvantage,
            results: rollResult.results,
            keptResults: rollResult.keptResults,
            total: rollResult.total,
            naturalRoll: rollResult.naturalRoll,
            critical: rollResult.critical,
            label: diceCommand.label,
            timestamp: new Date().toISOString(),
          },
        },
      };

      await sendMessage(diceRollMessage);
      rollSent = true;

      // #354: the dice path returns early from handleSendMessage, so the
      // accept-time clear in use-message-handler-logic never runs. Clear the
      // pending-input snapshot here so a reload mid-turn cannot resurrect
      // "/roll 1d20" into the composer. If sendMessage threw, this line is
      // never reached and the snapshot stays for the true-drop retry.
      clearPendingInput();

      let earlyResponse: ChatMessage | null = null;
      const turn = new AbortController();
      const aiResponseMessage = await getAIResponse(
        // The chat may already hold the unsaved copy of this roll; the DM gets it once.
        [...messagesRef.current.filter((row) => row.id !== diceRollMessage.id), diceRollMessage],
        sessionId,
        undefined,
        undefined,
        onTextReady
          ? async (message, textReadyOptions) => {
              earlyResponse = message;
              await onTextReady(message, textReadyOptions);
            }
          : undefined,
        undefined,
        undefined,
        turn.signal,
      );

      if (isUnansweredReply(aiResponseMessage)) {
        // The duplicate-turn guard keeps this turn as done until it is aborted, and would skip Retry.
        turn.abort();
        return { isDiceCommand: true, unansweredRoll: diceRollMessage };
      }

      // The save route refuses an empty message (422), which would report a good roll as failed.
      if (
        aiResponseMessage.text.trim() &&
        (!earlyResponse || (earlyResponse as ChatMessage).text !== aiResponseMessage.text)
      ) {
        await sendMessage(aiResponseMessage);
      }

      // A turn the engine refused has no DM text, only its notice (rest in combat, dead foe).
      if (!aiResponseMessage.text.trim()) {
        for (const notice of aiResponseMessage.localNotices ?? []) {
          await sendMessage({
            text: notice.text,
            sender: 'system',
            persist: notice.persist,
            context: { intent: 'combat_pending_intent' },
          });
        }
      }

      if (onAIResponse) {
        try {
          await onAIResponse({
            ...aiResponseMessage,
            text: stripEngineGeneratedLines(aiResponseMessage.text),
          });
        } catch (combatError) {
          handleAsyncError(combatError, {
            userMessage: 'Failed to process combat response after dice roll',
            logLevel: 'warn',
            showToast: false,
            context: { location: 'MessageHandler.diceRoll.combatDetection' },
          });
        }
      }

      return { isDiceCommand: true };
    } catch (rollError) {
      // #2134: once the roll is in the story, only the DM's answer is missing.
      const failureText = rollSent
        ? 'Your roll is saved, but the DM did not answer. You can keep playing.'
        : 'Failed to execute dice roll. Please try again.';
      handleAsyncError(rollError, {
        userMessage: failureText,
        context: { location: 'MessageHandler.diceCommand', command: playerInput },
      });
      const errorMessage: ChatMessage = {
        text: failureText,
        sender: 'system',
        context: { intent: 'dice_roll_error' },
      };
      await sendMessage(errorMessage);
      return { isDiceCommand: true };
    }
  };

  return {
    handleSafetyCommand,
    handleDiceCommand,
  };
};
