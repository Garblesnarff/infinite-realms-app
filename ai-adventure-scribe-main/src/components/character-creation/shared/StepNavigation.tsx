import { Loader2, ArrowLeft, ArrowRight, CheckCircle, Sparkles } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface StepNavigationProps {
  currentStep: number;
  totalSteps: number;
  onNext: () => void;
  onPrevious: () => void;
  isLoading?: boolean;
  /** When provided, renders a Cancel button that calls this handler. */
  onCancel?: () => void;
  /**
   * #210 QA-053: full-track indexes of steps not on the current path.
   * currentStep/totalSteps are full-track positions (total is always 15);
   * skipped dots render muted and never show the completed check.
   */
  skippedSteps?: number[];
}

/** How much of the page's lower end an open keyboard covers. The page itself keeps its height. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const measure = (): void => {
      // A page that is zoomed in with two fingers also has a smaller view.
      const covered = view.scale > 1.01 ? 0 : window.innerHeight - view.height - view.offsetTop;
      setHeight(Math.max(0, Math.round(covered)));
    };
    measure();
    view.addEventListener('resize', measure);
    view.addEventListener('scroll', measure);
    return () => {
      view.removeEventListener('resize', measure);
      view.removeEventListener('scroll', measure);
    };
  }, []);
  return height;
}

/**
 * Enhanced navigation component for the character creation wizard
 * Features smooth animations, better visual feedback, and modern design
 */
const StepNavigation: React.FC<StepNavigationProps> = ({
  currentStep,
  totalSteps,
  onNext,
  onPrevious,
  isLoading = false,
  onCancel,
  skippedSteps = [],
}) => {
  const isFirstStep = currentStep === 0;
  const isLastStep = currentStep === totalSteps - 1;
  const skipped = new Set(skippedSteps);
  const keyboardHeight = useKeyboardHeight();
  const continueRow = useRef<HTMLDivElement>(null);

  // On a phone the Continue row stands over the end of the page. The field that the player types in
  // stays above it (#2337).
  useEffect(() => {
    const keepFieldInView = (): void => {
      const row = continueRow.current;
      const field = document.activeElement;
      if (!row || !field?.matches('input, textarea, select')) return;
      if (getComputedStyle(row).position !== 'sticky') return;
      const hidden = field.getBoundingClientRect().bottom + 8 - row.getBoundingClientRect().top;
      const isAboveRow = field.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (isAboveRow && hidden > 0) window.scrollBy({ top: hidden });
    };
    keepFieldInView();
    document.addEventListener('focusin', keepFieldInView);
    return () => document.removeEventListener('focusin', keepFieldInView);
  }, [keyboardHeight]);

  return (
    // On a phone these rows are children of the card, so the Continue row can stick to its lower end.
    <div className="mt-8 space-y-4 max-sm:contents" data-testid="step-navigation">
      {/* Progress Summary */}
      <div className="flex items-center justify-center space-x-4 text-sm text-muted-foreground max-sm:mt-8">
        <Badge variant="outline" className="px-3 py-1">
          Step {currentStep + 1} of {totalSteps}
        </Badge>
        <div className="flex items-center space-x-2">
          <div className="w-16 h-1 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-infinite-purple to-infinite-gold transition-all duration-500 ease-out"
              style={{ width: `${((currentStep + 1) / totalSteps) * 100}%` }}
            />
          </div>
          <span className="font-medium">{Math.round(((currentStep + 1) / totalSteps) * 100)}%</span>
        </div>
      </div>

      {/* Navigation Buttons */}
      {/* #2337: one row was wider than a phone, so Continue was cut and the page slid sideways. */}
      <div className="flex gap-3 max-sm:contents sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center justify-between space-x-3 max-sm:mt-4 sm:justify-start">
          <Button
            variant="outline"
            onClick={onPrevious}
            disabled={isFirstStep || isLoading}
            className="transition-all duration-200 hover:scale-105 disabled:opacity-50"
          >
            <ArrowLeft className="mr-2 h-4 w-4" />
            Previous
          </Button>
          {onCancel && (
            <Button
              variant="ghost"
              onClick={onCancel}
              disabled={isLoading}
              className="transition-all duration-200 hover:scale-105 disabled:opacity-50"
            >
              Cancel
            </Button>
          )}
        </div>

        <div
          ref={continueRow}
          data-continue-row
          style={{ bottom: keyboardHeight }}
          className="flex items-center max-sm:sticky max-sm:z-20 max-sm:-mx-6 max-sm:mt-3 max-sm:border-t max-sm:border-border max-sm:bg-background max-sm:px-6 max-sm:py-2 sm:space-x-4"
        >
          {/* Step indicators */}
          <div className="hidden sm:flex items-center space-x-2">
            {Array.from({ length: Math.min(totalSteps, 5) }, (_, i) => {
              const stepIndex = i + Math.max(0, currentStep - 2);
              if (stepIndex >= totalSteps) return null;

              const isActive = stepIndex === currentStep;
              const isSkipped = skipped.has(stepIndex);
              const isCompleted = stepIndex < currentStep && !isSkipped;

              return (
                <div
                  key={stepIndex}
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-medium transition-all duration-300 ${
                    isActive
                      ? 'bg-primary text-primary-foreground scale-110'
                      : isCompleted
                        ? 'bg-green-500 text-white'
                        : 'bg-muted text-muted-foreground'
                  } ${isSkipped ? 'opacity-50' : ''}`}
                >
                  {isCompleted ? <CheckCircle className="w-4 h-4" /> : stepIndex + 1}
                </div>
              );
            })}
          </div>

          <Button
            onClick={onNext}
            disabled={isLoading}
            className="w-full sm:w-auto transition-all duration-200 hover:scale-105 bg-infinite-gold text-infinite-dark hover:bg-infinite-purple"
          >
            {isLoading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Saving Character...
              </>
            ) : isLastStep ? (
              <>
                <Sparkles className="mr-2 h-4 w-4" />
                Complete Character
              </>
            ) : (
              <>
                Continue
                <ArrowRight className="ml-2 h-4 w-4" />
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Motivational Message */}
      {isLastStep && !isLoading && (
        <div className="text-center">
          <p className="text-sm text-muted-foreground">
            🎉 Almost there! Your character is ready to come to life.
          </p>
        </div>
      )}
    </div>
  );
};

export default StepNavigation;
