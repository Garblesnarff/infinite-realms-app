import React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { wizardSteps } from './constants';
import { saveCharacterAndNavigate } from './save-character-and-navigate';
import { WizardNeedsProvider } from './step-needs';
import { useWizardDraft } from './use-wizard-draft';
import { hasWizardDraftData, withRaceOfToday, type WizardDraft } from './wizard-draft';
import {
  pointsLeftToSpend,
  stepGap,
  validateStep,
  validateCharacterForSave,
} from './wizard-validators';
import { firstLevelSubclassRefusal } from '../../../../shared/class-feature-choices';
import CharacterPreview from '../shared/CharacterPreview';
import ProgressIndicator from '../shared/ProgressIndicator';
import StepNavigation from '../shared/StepNavigation';

import { LegendGateCard } from '@/components/character-creation/LegendGateCard';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Card } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { initialState as initialCharacterState } from '@/contexts/character/character-reducer';
import { useCharacter } from '@/contexts/CharacterContext';
import { authLoginUrl } from '@/features/auth/components/auth-login-url';
import { useAutoScroll } from '@/hooks/use-auto-scroll';
import { useCharacterSave } from '@/hooks/use-character-save';
import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
import { getTokenUserId, loadCachedSession, persistSession } from '@/services/auth/TokenService';
import { storedHeroText } from '@/utils/character/new-hero-inputs';

/** URL param carrying the wizard step, so browser Back/Forward moves one step. */
const STEP_PARAM = 'step';

function readStepParam(searchParams: URLSearchParams): number {
  const raw = searchParams.get(STEP_PARAM);
  if (raw === null) return 0;
  // Bounded at parse time; the sync effect clamps to the filtered step list too.
  return Math.max(0, Math.min(Number.parseInt(raw, 10) || 0, 9999));
}

function formatDraftDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'recently' : d.toLocaleString();
}

/**
 * Main content component for the character creation wizard
 * Handles step navigation, validation, and character saving
 */
const WizardContent: React.FC = () => {
  const { state, dispatch } = useCharacter();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [currentStep, setCurrentStep] = React.useState<number>(() => readStepParam(searchParams));
  const { saveCharacter, isSaving } = useCharacterSave();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { scrollToTop } = useAutoScroll();
  const [cancelDialogOpen, setCancelDialogOpen] = React.useState(false);
  const [pendingNavigation, setPendingNavigation] = React.useState<string | null>(null);
  // #1344: the server refused a custom hero on a free plan; show the Legend gate.
  const [legendRequired, setLegendRequired] = React.useState(false);
  // #2313: another person signed in while the wizard was open, and the player stayed on the page.
  const [otherAccount, setOtherAccount] = React.useState(false);

  // #2373: the step where Continue found a gap, and how often it was pressed there.
  const [gap, setGap] = React.useState<{ label: string; press: number } | null>(null);
  const shownFor = React.useRef(0);
  const goingToGap = React.useRef(false);

  const [pointsDialogOpen, setPointsDialogOpen] = React.useState(false);
  const pointsLeft = pointsLeftToSpend(state.character);

  // #2373: a step keeps the picks it read when it opened. When another hero comes in (a draft that is
  // resumed, or thrown away), the open step reads again; if not, it saves the old picks over him.
  const [heroCount, setHeroCount] = React.useState(0);

  const isWizardPath = React.useCallback((pathname: string) => {
    return pathname === '/wizard' || /\/characters\/(?:create|new)$/.test(pathname);
  }, []);

  // Filter steps based on character state
  const getFilteredSteps = React.useCallback(() => {
    return wizardSteps.filter((step) => {
      if (step.skipCondition) {
        return !step.skipCondition(state.character);
      }
      return true;
    });
  }, [state.character]);

  const filteredSteps = getFilteredSteps();

  // #210 QA-053: the track renders the FULL 16-step list with a stable total.
  // Navigation still moves by filtered index (currentStep, the URL param and
  // the draft all store that), but what the user sees is the position in the
  // full list, with steps not on this path greyed. Before this the badge,
  // percentage and dot row all derived from filteredSteps.length, so the
  // total jumped 12 -> 13 -> 14 as Subrace/Personality/Advanced Spellcasting
  // appeared — and the "Currently:" heading moved with it.
  const currentFullStep = Math.max(
    0,
    wizardSteps.findIndex((step) => step.label === filteredSteps[currentStep]?.label),
  );
  const skippedStepIndexes = wizardSteps
    .map((step, index) => (filteredSteps.includes(step) ? -1 : index))
    .filter((index) => index >= 0);

  /** Move to a step, recording it in the URL (new history entry by default). */
  const goToStep = React.useCallback(
    (step: number, opts?: { replace?: boolean }) => {
      setCurrentStep(step);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set(STEP_PARAM, String(step));
          return next;
        },
        { replace: opts?.replace },
      );
    },
    [setSearchParams],
  );

  // Draft persistence (#208): autosave locally per user, offer resume on return.
  const { pendingDraft, resumeDraft, discardDraft, clearDraft } = useWizardDraft({
    character: state.character,
    currentStep,
    userId: user?.id ?? null,
    campaignId: searchParams.get('campaign'),
    onRestore: (draft: WizardDraft) => {
      const hero = withRaceOfToday(draft.character);
      dispatch({ type: 'SET_CHARACTER', payload: hero });
      setHeroCount((count) => count + 1);
      // #210 QA-026: restore the background-image opt-out too — a resumed
      // draft must not silently switch image generation back on.
      dispatch({
        type: 'SET_GENERATE_BACKGROUND_IMAGE',
        payload: draft.generateBackgroundImage ?? true,
      });
      const steps = wizardSteps.filter((step) => !step.skipCondition?.(hero));
      // #2413: a draft past the class step can hold a subclass that the server refuses. The step
      // takes the one the game has.
      const featuresStep = steps.findIndex((step) => step.label === 'Class Features');
      const oldSubclass = firstLevelSubclassRefusal(
        hero.class?.name,
        undefined,
        hero.classFeatures,
      );
      if (oldSubclass && featuresStep >= 0 && draft.step > featuresStep) {
        toast({
          title: 'Your class feature changed',
          description: validateStep('Class Features', hero).message,
          variant: 'default',
        });
        goToStep(featuresStep, { replace: true });
        return;
      }
      // #2327: the race of an old draft can now give one more pick, after the player passed the step.
      const picksStep = steps.findIndex((step) => step.label === 'Proficiencies & Languages');
      const picks = validateStep('Proficiencies & Languages', hero);
      const goBack = picksStep >= 0 && draft.step > picksStep && !picks.isValid;
      if (goBack) {
        toast({
          title: 'Your race gives you one more pick',
          description: picks.message,
          variant: 'default',
        });
      }
      goToStep(goBack ? picksStep : draft.step, { replace: true });
    },
    generateBackgroundImage: state.generateBackgroundImage,
  });

  const handleDiscardDraft = React.useCallback(() => {
    discardDraft();
    // Reset the form too: otherwise the stale character stays on screen and
    // the next edit would resurrect the "discarded" draft via autosave.
    dispatch({ type: 'SET_CHARACTER', payload: { ...initialCharacterState.character } });
    setHeroCount((count) => count + 1);
    // #210 QA-026: a discarded draft starts over with image generation on.
    dispatch({ type: 'SET_GENERATE_BACKGROUND_IMAGE', payload: true });
    goToStep(0, { replace: true });
  }, [discardDraft, dispatch, goToStep]);

  // Ensure the step param exists on first mount (replace, no history entry).
  // The step state itself is initialized from the URL above.
  const didInitStepParam = React.useRef(false);
  React.useEffect(() => {
    if (didInitStepParam.current) return;
    didInitStepParam.current = true;
    if (searchParams.get(STEP_PARAM) === null) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set(STEP_PARAM, '0');
          return next;
        },
        { replace: true },
      );
    }
  }, [searchParams, setSearchParams]);

  // Sync the step from the URL (browser Back/Forward) and clamp to the
  // filtered step list.
  React.useEffect(() => {
    const maxStep = Math.max(0, filteredSteps.length - 1);
    const clamped = Math.min(readStepParam(searchParams), maxStep);
    setCurrentStep((prev) => (prev === clamped ? prev : clamped));
  }, [searchParams, filteredSteps.length]);

  // Warn before the tab is closed or refreshed while the draft has data.
  React.useEffect(() => {
    if (!hasWizardDraftData(state.character) || isSaving || otherAccount) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [state.character, isSaving, otherAccount]);

  // React Router's BrowserRouter does not expose a navigation blocker. Capture
  // in-app links while the wizard has data so the draft is not silently lost.
  React.useEffect(() => {
    if (!hasWizardDraftData(state.character) || isSaving) return;

    const handleLinkClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(target instanceof HTMLAnchorElement) || target.target === '_blank' || target.download)
        return;
      const destination = new URL(target.href, window.location.href);
      if (destination.origin !== window.location.origin || isWizardPath(destination.pathname))
        return;
      event.preventDefault();
      event.stopPropagation();
      setPendingNavigation(`${destination.pathname}${destination.search}${destination.hash}`);
    };

    document.addEventListener('click', handleLinkClick, true);
    return () => document.removeEventListener('click', handleLinkClick, true);
  }, [isSaving, isWizardPath, state.character]);

  // Scroll to top whenever the step changes, but not away from a gap that the player was sent to
  React.useEffect(() => {
    if (goingToGap.current) {
      goingToGap.current = false;
      return;
    }
    scrollToTop();
  }, [currentStep, scrollToTop]);

  const handleCancelClick = () => {
    if (hasWizardDraftData(state.character)) {
      setCancelDialogOpen(true);
    } else {
      confirmCancel();
    }
  };

  const confirmCancel = () => {
    clearDraft();
    setCancelDialogOpen(false);
    navigate('/app/characters');
  };

  const confirmLeave = () => {
    const destination = pendingNavigation;
    setPendingNavigation(null);
    if (destination) navigate(destination);
  };

  /**
   * Handles navigation to the next step
   * Validates current step before proceeding, on final step validates and saves the complete character
   * @returns {Promise<void>}
   */
  const handleNext = async () => {
    logger.debug('handleNext called at step:', currentStep);
    logger.debug('Current step info:', filteredSteps[currentStep]);

    // Enhanced error boundary for navigation
    try {
      if (currentStep < filteredSteps.length - 1) {
        // Validate current step before proceeding
        const validation = state.character
          ? validateStep(filteredSteps[currentStep]?.label || '', state.character)
          : { isValid: false, message: 'No character data found' };
        logger.debug('Step validation result:', validation);

        if (!validation.isValid) {
          const label = filteredSteps[currentStep]?.label ?? '';
          setGap((last) => ({ label, press: (last?.press ?? 0) + 1 }));
          toast({
            title: 'Please Complete This Step',
            description: validation.message,
            variant: 'destructive',
          });
          return;
        }

        // #2373: unspent points are allowed, but not without a word.
        if (filteredSteps[currentStep]?.label === 'Ability Scores' && pointsLeft > 0) {
          setPointsDialogOpen(true);
          return;
        }

        // Find the next valid step (accounting for filtered steps)
        const nextStepIndex = currentStep + 1;
        logger.info('Navigating to next step:', nextStepIndex);

        // Enhanced safety check: ensure the next step exists in filtered steps
        if (nextStepIndex < filteredSteps.length && filteredSteps[nextStepIndex]) {
          goToStep(nextStepIndex);
        } else {
          logger.error(
            'Next step does not exist in filtered steps:',
            nextStepIndex,
            filteredSteps.length,
          );
          toast({
            title: 'Navigation Error',
            description:
              'Unable to navigate to the next step. The wizard may need to be restarted.',
            variant: 'destructive',
          });
          // Attempt recovery by resetting to the last valid step
          const lastValidStep = Math.max(0, filteredSteps.length - 1);
          if (currentStep !== lastValidStep) {
            goToStep(lastValidStep, { replace: true });
          }
        }
      } else {
        logger.info('Final step - attempting to save character');

        // Enhanced character existence check
        if (!state.character) {
          logger.error('No character data to save');
          toast({
            title: 'No Character Data',
            description:
              'Character data appears to be missing. Please restart the character creation process.',
            variant: 'destructive',
          });
          return;
        }

        // #2313: requests go out as the person who is signed in now. A hero that was made on the old
        // person's page is not saved to the new one's account.
        const signedIn = getTokenUserId(loadCachedSession()?.access_token ?? '');
        if (user && signedIn && signedIn !== user.id) {
          setOtherAccount(true);
          return;
        }

        // #2327: an old draft or the browser's Forward can pass the spell steps. A hero saved
        // without his spells is hard to repair, so the player goes back to the step.
        for (const label of ['Spells', 'Advanced Spellcasting']) {
          const step = filteredSteps.findIndex((entry) => entry.label === label);
          const validation = validateStep(label, state.character);
          if (step >= 0 && !validation.isValid) {
            toast({
              title: 'Your spells are not complete',
              description: validation.message,
              variant: 'destructive',
            });
            setGap((last) => ({ label, press: (last?.press ?? 0) + 1 }));
            goingToGap.current = true;
            goToStep(step);
            return;
          }
        }

        // Enhanced validation with detailed feedback
        logger.debug('Character data for save:', state.character);
        const isValid = validateCharacterForSave(state.character);
        logger.debug('Character validation result:', isValid);

        if (!isValid) {
          // Check for critical missing fields
          const criticalMissing = [];
          if (!validateStep('Basic Info', state.character).isValid) criticalMissing.push('name');
          if (!state.character.race) criticalMissing.push('race');
          if (!state.character.class) criticalMissing.push('class');
          if (!state.character.background) criticalMissing.push('background');
          if (!validateStep('Background', state.character).isValid) {
            criticalMissing.push('background gaming set');
          }
          if (!validateStep('Ability Scores', state.character).isValid) {
            criticalMissing.push('ability scores');
          }

          if (criticalMissing.length > 0) {
            toast({
              title: 'Critical Fields Missing',
              description: `Please complete these required fields: ${criticalMissing.join(', ')}. Character cannot be saved without them.`,
              variant: 'destructive',
            });
            return;
          } else {
            toast({
              title: 'Character Validation Issues',
              description:
                'Some parts of your hero are not complete. The hero is saved without them.',
              variant: 'default',
            });
          }
        }

        // Enhanced save with better error handling
        // #2327: the hero has his id before the first try, and the draft keeps it for the next one.
        // It also keeps what the tries sent, so a change after a lost answer is not hidden.
        const { newHeroId: triedId, newHeroSent: sentBefore } = state.character;
        const newHeroId = triedId ?? crypto.randomUUID();
        const sentNow = storedHeroText(state.character);
        const changedSinceFirstTry = triedId !== undefined && sentBefore !== sentNow;
        dispatch({
          type: 'UPDATE_CHARACTER',
          payload: { newHeroId, newHeroSent: changedSinceFirstTry ? 'changed' : sentNow },
        });
        await saveCharacterAndNavigate({
          character: { ...state.character, newHeroId },
          saveCharacter: (hero, options) =>
            saveCharacter(hero, {
              ...options,
              // The next press makes a hero of its own.
              ...(changedSinceFirstTry && {
                onOtherHeroSaved: () =>
                  dispatch({
                    type: 'UPDATE_CHARACTER',
                    payload: { newHeroId: undefined, newHeroSent: undefined },
                  }),
              }),
            }),
          navigate,
          searchParams,
          toast,
          // #210 QA-026: the Finalization toggle rides the wizard state, not
          // the Character row — it is a creation-time choice, not stored data.
          generateBackgroundImage: state.generateBackgroundImage,
          onSaved: () => clearDraft(),
          onLegendRequired: () => setLegendRequired(true),
        });
      }
    } catch (unexpectedError) {
      // Catch-all error handler for any unexpected errors in navigation
      logger.error('Unexpected error in handleNext:', unexpectedError);
      toast({
        title: 'Unexpected Error',
        description:
          'An unexpected error occurred during navigation. Please refresh the page and try again.',
        variant: 'destructive',
      });
    }
  };

  /**
   * Handles navigation to the previous step
   * Allows users to move backwards through the creation process
   */
  const handlePrevious = () => {
    if (currentStep > 0) {
      goToStep(currentStep - 1);
    }
  };

  // Get the component for the current step
  const CurrentStepComponent = filteredSteps[currentStep]?.component;
  // Read again at each change: the line goes away, or names the next gap, as the player chooses.
  const missing =
    gap && state.character && gap.label === filteredSteps[currentStep]?.label
      ? stepGap(gap.label, state.character)
      : null;
  const needs = gap && missing ? { ...missing, press: gap.press, shownFor } : null;

  // Handle case where no steps are available
  if (!CurrentStepComponent) {
    return (
      <div className="container mx-auto px-4 py-8">
        <Card className="p-6 glass-strong">
          <div className="text-center">
            <h1 className="text-3xl font-bold mb-4">Character Creation</h1>
            <p className="text-muted-foreground">Loading character creation steps...</p>
          </div>
        </Card>
      </div>
    );
  }

  if (legendRequired) {
    return <LegendGateCard backTarget="/app/characters" backLabel="Back to characters" />;
  }

  return (
    <div className="min-h-screen bg-[image:var(--gradient-cosmic)]">
      <div className="container mx-auto px-4 py-8">
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
          {/* Main Character Creation Area */}
          <div className="xl:col-span-2">
            {/* A tap leaves the hover on. A card that grows moves the Continue row away (#2337). */}
            <Card className="p-6 glass-strong rounded-2xl hover-lift shadow-xl border-2 border-white/20 max-sm:hover:!transform-none">
              <h1 className="text-3xl font-bold text-center mb-8 bg-gradient-to-r from-infinite-purple via-infinite-gold to-infinite-teal bg-clip-text text-transparent">
                Create Your Character
              </h1>
              <ProgressIndicator
                currentStep={currentFullStep}
                totalSteps={wizardSteps.length}
                steps={wizardSteps}
                skippedSteps={skippedStepIndexes}
              />
              <div className="min-h-[600px] transition-all duration-500 ease-in-out">
                <div
                  key={currentStep}
                  className="animate-in fade-in slide-in-from-right-4 duration-500"
                >
                  <WizardNeedsProvider value={needs}>
                    <CurrentStepComponent key={heroCount} />
                  </WizardNeedsProvider>
                </div>
              </div>
              <StepNavigation
                currentStep={currentFullStep}
                totalSteps={wizardSteps.length}
                onNext={handleNext}
                onPrevious={handlePrevious}
                onCancel={handleCancelClick}
                isLoading={isSaving}
                skippedSteps={skippedStepIndexes}
              />
            </Card>
          </div>

          {/* Character Preview Sidebar */}
          <div className="xl:col-span-1">
            <div className="sticky top-8 transition-all duration-300">
              <CharacterPreview />
            </div>
          </div>
        </div>
      </div>

      {/* Resume draft dialog (#208): explicit choice, not dismissible by backdrop */}
      <AlertDialog open={pendingDraft !== null}>
        <AlertDialogContent onEscapeKeyDown={(e) => e.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Resume your character?</AlertDialogTitle>
            <AlertDialogDescription>
              You have an unfinished character draft
              {pendingDraft ? ` from ${formatDraftDate(pendingDraft.updatedAt)}` : ''}. Pick up
              where you left off, or start over.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleDiscardDraft}>Start over</AlertDialogCancel>
            <AlertDialogAction onClick={resumeDraft}>Resume draft</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={otherAccount} onOpenChange={setOtherAccount}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Another account is signed in now</AlertDialogTitle>
            <AlertDialogDescription>
              This hero was made with {user?.email || 'your first account'} and is not saved yet.
              The draft is kept in this browser for that account. Sign in with it again to save the
              hero.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {/* The dialog stays until the page is left, so the browser does not ask once more. */}
            <AlertDialogCancel
              onClick={(event) => {
                event.preventDefault();
                window.location.assign('/app');
              }}
            >
              Go on with the other account
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                // Without this the callback page can load the other account over the new sign-in.
                persistSession(null);
                window.location.assign(
                  authLoginUrl(
                    import.meta.env?.VITE_API_URL || '',
                    `${window.location.pathname}${window.location.search}`,
                  ),
                );
              }}
            >
              Sign in again
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Cancel confirm dialog (#208) */}
      <AlertDialog open={cancelDialogOpen} onOpenChange={setCancelDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel character creation?</AlertDialogTitle>
            <AlertDialogDescription>
              Your unfinished draft will be discarded. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={confirmCancel}>Discard draft</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingNavigation !== null}
        onOpenChange={(open) => {
          if (!open) setPendingNavigation(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave character creation?</AlertDialogTitle>
            <AlertDialogDescription>
              Your unfinished character draft will be saved. Leave this page anyway?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={confirmLeave}>Leave page</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={pointsDialogOpen} onOpenChange={setPointsDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              You have {pointsLeft} {pointsLeft === 1 ? 'point' : 'points'} left to spend
            </AlertDialogTitle>
            <AlertDialogDescription>
              Spend them to raise your ability scores, or go on without them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => goToStep(currentStep + 1)}>
              Go on without them
            </AlertDialogCancel>
            <AlertDialogAction>Spend them</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default WizardContent;
