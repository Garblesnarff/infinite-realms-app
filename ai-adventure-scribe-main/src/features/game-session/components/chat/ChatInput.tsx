import { Send, Paperclip, Smile, Dice6, Loader2, Feather } from 'lucide-react';
import React, { useState, useRef, useEffect, useId } from 'react';

import { useClearComposerDraft, useComposerDraft } from './composer-draft';
import { PlayerInDangerCard } from './PlayerInDangerCard';
import { isAboutThePlayersOwnLife } from '../../../../../shared/player-in-danger';
import { PLAYER_INPUT_MAX_CHARS } from '../../../../../shared/player-input-cap';
import { ATTACK_WAIT_RESOLVING } from '../game/message/turn-wait-copy';

import { SendFeedbackModal } from '@/components/feedback/SendFeedbackModal';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Z_INDEX } from '@/constants/z-index';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import {
  clearPendingInput,
  isSessionEnded,
  loadPendingInput,
  savePendingInput,
  SIGN_IN_AGAIN_EVENT,
} from '@/services/auth/TokenService';
import {
  getDiceCommandSuggestions,
  mightBeDiceCommand,
  parseDiceCommand,
} from '@/utils/diceCommandParser';

interface ChatInputProps {
  /** The game this composer is in. Unsent text is kept only with it (#2313). */
  sessionId?: string;
  retryInFlight?: boolean;
  onSendMessage: (message: string) => void | Promise<void>;
  isDisabled: boolean;
  isReconnecting?: boolean;
  isStillThinking?: boolean;
  /**
   * Staged turn wait (#2536). Shown in this composer until the roll prompt or the reply
   * replaces it. "Resolving your attack…" only after an attack die.
   */
  attackWaitLabel?: string | null;
  sendError?: string;
  /** Resolves true when the text was not sent, so it stays in the composer. */
  onRetry?: (input: string) => void | Promise<boolean | void>;
  /**
   * Why the input is disabled, when it is not because a message is sending. A roll lock used to
   * read "Sending message..." here, which a stranger took for a hung send (#2280).
   */
  disabledReason?: string;
  /** #90: the combat copy; the default prompt otherwise. */
  placeholder?: string;
}

/**
 * ChatInput Component
 * Enhanced input component with multi-line support and better UX
 *
 * ⚡ Bolt: Wrapped in React.memo to prevent redundant re-renders of the input area
 * when unrelated game state (like messages or combat status) updates.
 *
 * @param onSendMessage - Callback function to handle message submission
 * @param isDisabled - Boolean to disable input during message processing
 */
export const ChatInput: React.FC<ChatInputProps> = React.memo((props) => {
  const {
    sessionId,
    onSendMessage,
    isDisabled,
    isReconnecting = false,
    isStillThinking = false,
    attackWaitLabel = null,
    sendError,
    onRetry,
    retryInFlight = false,
    disabledReason,
    placeholder,
  } = props;
  const userId = useOptionalAuth()?.user?.id;
  const [input, setInput] = useState(() => loadPendingInput({ userId, sessionId }));
  const [isExpanded, setIsExpanded] = useState(false);
  /** The dice button offers the player's last roll again (#2134). */
  const [quickRoll, setQuickRoll] = useState('/roll 1d20');
  const [showDiceSuggestions, setShowDiceSuggestions] = useState(false);
  const [diceSuggestions, setDiceSuggestions] = useState<string[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isRetrying, setIsRetrying] = useState(false);
  const [isReporting, setIsReporting] = useState(false);
  const retryErrorRef = useRef<string | undefined>(sendError);
  useEffect(() => {
    if (sendError || !retryInFlight) retryErrorRef.current = sendError;
  }, [sendError, retryInFlight]);
  const visibleSendError = sendError ?? (retryInFlight ? retryErrorRef.current : undefined);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // #66: a message that is probably about the player's own life waits here for his answer.
  const [askedBefore, setAskedBefore] = useState<'send' | 'retry' | null>(null);
  const meantHeroRef = useRef(new Set<string>());
  const mustAsk = (text: string): boolean =>
    !meantHeroRef.current.has(text) && isAboutThePlayersOwnLife(text);
  const draft = useComposerDraft();
  const clearDraft = useClearComposerDraft();
  const baseId = useId();
  const suggestionsHeaderId = `${baseId}-header`;
  const listboxId = `${baseId}-listbox`;

  // An option click replaces the composer text and focuses it (#760). The player
  // still sends with Send or Enter. A later edit is left alone.
  // A draft that asks for a send (#2179, "Travel here") goes now and leaves typed text alone.
  // While the composer cannot send, it waits in the box like any other draft.
  const travelInFlightRef = useRef(false);
  // A send request staged before this composer existed (the dying panel stood in its place) is
  // old: it is dropped, never sent.
  const staleSendRef = useRef(draft?.send ? draft : null);
  useEffect(() => {
    if (!draft) return;
    if (draft === staleSendRef.current) {
      clearDraft?.();
      return;
    }
    // The travel line goes under anything the player has typed, never over it.
    const addToBox = (): void =>
      setInput((typed) => {
        if (!typed.trim()) return draft.text;
        return typed.endsWith(draft.text) ? typed : `${typed}\n${draft.text}`;
      });
    // A send request is used one time: a remount must not send a draft that waited in the box.
    if (draft.send) clearDraft?.();
    if (
      draft.send &&
      !isDisabled &&
      draft.text.length <= PLAYER_INPUT_MAX_CHARS &&
      !mustAsk(draft.text)
    ) {
      if (travelInFlightRef.current) return;
      travelInFlightRef.current = true;
      savePendingInput(draft.text, { userId, sessionId });
      void (async (): Promise<void> => {
        try {
          await onSendMessage(draft.text);
          if (!isSessionEnded()) clearPendingInput();
        } catch {
          addToBox();
        } finally {
          travelInFlightRef.current = false;
        }
      })();
      return;
    }
    if (draft.send) addToBox();
    else setInput(draft.text);
    // Only a new draft acts: a later change of the composer's state must not send an old one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  useEffect(() => {
    if (!draft || (draft.send ? !input.endsWith(draft.text) : input !== draft.text)) return;
    const field = textareaRef.current;
    if (!field) return;
    field.focus();
    const end = field.value.length;
    field.setSelectionRange(end, end);
  }, [draft, input]);

  // "Sign in again" leaves the page: the text that is typed but not sent comes back after it (#2313).
  useEffect(() => {
    const keepText = (): void => {
      if (input.trim()) savePendingInput(input, { userId, sessionId });
    };
    window.addEventListener(SIGN_IN_AGAIN_EVENT, keepText);
    return () => window.removeEventListener(SIGN_IN_AGAIN_EVENT, keepText);
  }, [input, userId, sessionId]);

  /**
   * Auto-resize textarea based on content and handle dice command suggestions
   */
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;

      // Expand if content is multi-line
      setIsExpanded(textareaRef.current.scrollHeight > 48);
    }

    // Check for dice command and show suggestions
    const isDiceCommand = mightBeDiceCommand(input);
    setShowDiceSuggestions(isDiceCommand);

    if (isDiceCommand) {
      const suggestions = getDiceCommandSuggestions(input);
      setDiceSuggestions(suggestions);
      setSelectedIndex(0);
    } else {
      setDiceSuggestions([]);
      setSelectedIndex(0);
    }
  }, [input]);

  // One shared player-turn cap (#1307): over it, the composer says so and
  // refuses to send instead of letting the turn 422 at generate/intents.
  // The cap is on the text that is sent, which is the trimmed text (see handleSubmit).
  const isOverCap = input.trim().length > PLAYER_INPUT_MAX_CHARS;

  /**
   * Handles message submission and clears input
   */
  const handleSubmit = async (): Promise<void> => {
    if (!input.trim() || isDisabled || isOverCap) return;

    const submittedInput = input.trim();
    if (mustAsk(submittedInput)) {
      setAskedBefore('send');
      return;
    }
    // Keep the exact text in this tab until the request completes. If the
    // refresh terminal state unmounts the game, the composer can restore it
    // after the player signs in again.
    savePendingInput(submittedInput, { userId, sessionId });
    setIsExpanded(false);
    setShowDiceSuggestions(false);

    try {
      await onSendMessage(submittedInput);
      if (isSessionEnded()) return;
      clearPendingInput();
      clearDraft?.();
      setInput('');
      if (parseDiceCommand(submittedInput)?.isValid) setQuickRoll(submittedInput);
    } catch {
      // Keep the pending input available for retry after a failed request.
    }
  };

  const handleRetry = async (): Promise<void> => {
    if (!onRetry || isRetrying || retryInFlight || isOverCap) return;
    if (mustAsk(input.trim())) {
      setAskedBefore('retry');
      return;
    }

    setIsRetrying(true);
    try {
      const textNotSent = await onRetry(input);
      if (isSessionEnded() || textNotSent) return;
      clearPendingInput();
      clearDraft?.();
      setInput('');
    } catch {
      // Keep the pending input available for another explicit retry.
    } finally {
      setIsRetrying(false);
    }
  };

  const handleMeantHero = (): void => {
    if (!askedBefore) return;
    meantHeroRef.current.add(input.trim());
    setAskedBefore(null);
    void (askedBefore === 'retry' ? handleRetry() : handleSubmit());
  };

  /**
   * Handle clicking on a dice suggestion
   */
  const handleSuggestionClick = (suggestion: string): void => {
    setInput(suggestion);
    setShowDiceSuggestions(false);
    textareaRef.current?.focus();
  };

  const quickRollLabel = `Quick dice roll (${quickRoll.replace(/^\/\S+\s+/, '')})`;

  /**
   * Add quick dice roll button
   */
  const handleQuickDiceRoll = (): void => {
    if (input.trim()) return; // Don't override existing input
    setInput(quickRoll);
    textareaRef.current?.focus();
  };

  /**
   * Handle keyboard shortcuts
   */
  const handleKeyDown = (e: React.KeyboardEvent): void => {
    // Handle dice suggestion navigation
    if (showDiceSuggestions && diceSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % diceSuggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + diceSuggestions.length) % diceSuggestions.length);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSuggestionClick(diceSuggestions[selectedIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowDiceSuggestions(false);
        return;
      }
    }

    if (e.key === 'Enter') {
      if (e.shiftKey) {
        // Shift+Enter for new line
        return;
      } else {
        // Enter to send
        e.preventDefault();
        handleSubmit();
      }
    }
  };

  const canSend = input.trim().length > 0 && !isDisabled && !isOverCap;
  const sendLabel = isReconnecting
    ? 'Reconnecting…'
    : isDisabled
      ? (disabledReason ?? 'Sending message...')
      : 'Send message';

  return (
    <TooltipProvider>
      <PlayerInDangerCard
        open={askedBefore !== null}
        onMeantHero={handleMeantHero}
        onGoBack={() => setAskedBefore(null)}
        onClosed={() => textareaRef.current?.focus()}
      />
      <SendFeedbackModal
        open={isReporting}
        onOpenChange={setIsReporting}
        page={window.location.pathname}
        sessionId={sessionId}
      />
      <div className="ir-ts-composer-wrap px-4 pb-4 max-[699px]:px-2">
        <div className="chat-composer transition-all duration-300 focus-within:ring-2 focus-within:ring-infinite-purple/30 focus-within:ring-offset-2 focus-within:ring-offset-background rounded-2xl bg-card/90 border border-border/60 hover:border-border hover:shadow-lg">
          {/* First in the box: under it, a small phone cut it off with its Retry (#2160). */}
          {visibleSendError && (
            <div
              className="flex items-center justify-between gap-3 px-3 pt-2 text-sm text-destructive"
              role="alert"
            >
              <span>{visibleSendError}</span>
              {onRetry && (
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setIsReporting(true)}
                  >
                    Report this
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleRetry}
                    disabled={isRetrying || retryInFlight || isOverCap}
                  >
                    {isRetrying || retryInFlight ? 'Retrying…' : 'Retry'}
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="ir-ts-composer-row flex items-end gap-3 p-3 max-[699px]:flex-wrap max-[699px]:gap-x-1 max-[699px]:gap-y-0 max-[699px]:py-1">
            {/* Enhanced Quick action buttons with better touch targets */}
            <div className="flex items-center gap-1 pb-1 max-[699px]:order-2 max-[699px]:flex-1">
              <Tooltip delayDuration={300}>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-10 w-10 p-0 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg ir-hit touch-manipulation"
                    disabled={isDisabled}
                    aria-label="Attach file"
                  >
                    <Paperclip className="h-5 w-5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Attach file</p>
                </TooltipContent>
              </Tooltip>

              <Tooltip delayDuration={300}>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-10 w-10 p-0 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg ir-hit touch-manipulation"
                    disabled={isDisabled}
                    aria-label="Insert emoji"
                  >
                    <Smile className="h-5 w-5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Insert emoji</p>
                </TooltipContent>
              </Tooltip>

              <Tooltip delayDuration={300}>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleQuickDiceRoll}
                    className="h-10 w-10 p-0 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg ir-hit touch-manipulation"
                    disabled={isDisabled}
                    aria-label={quickRollLabel}
                  >
                    <Dice6 className="h-5 w-5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{quickRollLabel}</p>
                </TooltipContent>
              </Tooltip>
            </div>

            {/* Input area */}
            <div className="flex-1 relative max-[699px]:order-1 max-[699px]:basis-full">
              <Textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  isDisabled && disabledReason
                    ? disabledReason
                    : (placeholder ?? 'Describe what your character would like to do...')
                }
                className="min-h-[20px] max-h-28 resize-none border-0 shadow-none focus:ring-0 focus:border-0 p-0 text-base leading-snug placeholder:text-gray-600 max-lg:placeholder:text-sm bg-transparent lg:text-sm lg:leading-relaxed"
                disabled={isDisabled}
                rows={1}
                aria-label="Describe what your character would like to do"
                aria-autocomplete="list"
                aria-controls={showDiceSuggestions ? listboxId : undefined}
                aria-activedescendant={
                  showDiceSuggestions && diceSuggestions.length > 0
                    ? `${baseId}-option-${selectedIndex}`
                    : undefined
                }
              />

              {/* Character count indicator */}
              {input.length > 500 && (
                <div className="absolute -top-6 right-0 text-xs text-gray-400">
                  {input.length}/1000
                </div>
              )}

              {/* Dice command suggestions */}
              {showDiceSuggestions && diceSuggestions.length > 0 && (
                <div
                  id={listboxId}
                  className="absolute bottom-full left-0 right-0 mb-2 bg-popover border border-border rounded-lg shadow-lg max-h-40 overflow-y-auto"
                  style={{ zIndex: Z_INDEX.DROPDOWN }}
                  role="listbox"
                  aria-labelledby={suggestionsHeaderId}
                >
                  <div className="p-2">
                    <div
                      id={suggestionsHeaderId}
                      className="text-xs text-muted-foreground mb-2 flex items-center gap-1"
                    >
                      <Dice6 className="w-3 h-3" aria-hidden="true" />
                      Dice Roll Suggestions
                    </div>
                    {diceSuggestions.map((suggestion, index) => (
                      <button
                        key={index}
                        id={`${baseId}-option-${index}`}
                        type="button"
                        onClick={() => handleSuggestionClick(suggestion)}
                        className={cn(
                          'w-full text-left px-2 py-1 text-sm rounded font-mono transition-colors',
                          index === selectedIndex
                            ? 'bg-accent text-accent-foreground'
                            : 'hover:bg-accent/50',
                        )}
                        disabled={isDisabled}
                        role="option"
                        aria-selected={index === selectedIndex}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Enhanced Send button with better touch targets */}
            <Tooltip delayDuration={300}>
              <TooltipTrigger asChild>
                <Button
                  onClick={handleSubmit}
                  disabled={!canSend}
                  className={`h-12 w-12 p-0 rounded-xl transition-all duration-200 min-h-[48px] min-w-[48px] touch-manipulation max-[699px]:order-3 ${
                    canSend
                      ? 'bg-primary text-primary-foreground shadow-lg hover:shadow-xl hover:scale-105 active:scale-95'
                      : 'bg-gray-100 text-gray-400 cursor-not-allowed'
                  }`}
                  aria-label={sendLabel}
                >
                  {!canSend && isDisabled ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <>
                      <Send className="ir-ts-send-plane h-5 w-5" />
                      <Feather aria-hidden="true" className="ir-ts-send-quill hidden h-5 w-5" />
                    </>
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" align="end">
                <p>{sendLabel}</p>
              </TooltipContent>
            </Tooltip>
          </div>

          {attackWaitLabel === ATTACK_WAIT_RESOLVING ? (
            <div
              className="px-3 pb-2 text-sm text-muted-foreground"
              role="status"
              aria-live="polite"
              data-testid="attack-wait-status"
            >
              {attackWaitLabel}
            </div>
          ) : isStillThinking ? (
            <div
              className="px-3 pb-2 text-sm text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              The DM is still thinking…
            </div>
          ) : (
            attackWaitLabel && (
              <div
                className="px-3 pb-2 text-sm text-muted-foreground"
                role="status"
                aria-live="polite"
                data-testid="attack-wait-status"
              >
                {attackWaitLabel}
              </div>
            )
          )}

          {isOverCap && (
            <div className="px-3 pb-2 text-sm text-destructive" role="alert">
              Message too long — {input.trim().length.toLocaleString()} of{' '}
              {PLAYER_INPUT_MAX_CHARS.toLocaleString()} characters. Shorten it to send.
            </div>
          )}

          {/* Helper text */}
          <div
            className={cn(
              'flex justify-between items-center mt-3 text-xs text-gray-400',
              !isReconnecting && 'ir-ts-composer-hint max-[699px]:hidden',
            )}
          >
            <span role={isReconnecting ? 'status' : undefined} aria-live="polite">
              {isReconnecting ? (
                'Reconnecting…'
              ) : showDiceSuggestions ? (
                <>
                  Type <code className="bg-gray-100 px-1 rounded">/roll 1d20</code> for dice rolls
                </>
              ) : (
                <>
                  Press Enter to send, Shift+Enter for new line •{' '}
                  <code className="bg-gray-100 px-1 rounded">/roll</code> for dice
                </>
              )}
            </span>
            {isExpanded && <span className="text-gray-500">{input.length}/1000 characters</span>}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
});
