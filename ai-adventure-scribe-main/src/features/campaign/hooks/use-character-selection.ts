import { useQuery } from '@tanstack/react-query';
import { useState, useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';

import { abilityModifier } from '../../../../shared/ability-modifier';
import { resolveStarterCampaignIdFromSessionList } from '../../../../shared/session-list-contract';

import type { SessionListApiRow } from '../../../../shared/session-list-contract';

import { useAuth } from '@/contexts/AuthContext';
import {
  type CampaignListRow,
  useCampaignsList,
} from '@/features/campaign/hooks/use-campaigns-list';
import { loadStories, storyTarget } from '@/features/campaign/running-stories';
import { listStartableHeroRows } from '@/features/campaign/start-heroes';
import {
  loadPairSessionStart,
  sessionStartGameTarget,
} from '@/features/session-start/session-start-decision';
import { isFreePlan } from '@/features/session-start/use-free-hero-adventures';
import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
import { type ContinuePrompt } from '@/pages/ContinueOrStartOverDialog';
import {
  buildSavedPlaythroughs,
  loadPlaythroughCharacters,
  type SavedPlaythrough,
  startablePlaythroughs,
} from '@/pages/saved-playthroughs';
import { seedStarterCharacter } from '@/services/character/starter-character-seeding';
import { userDataApi } from '@/services/user-data-api';

export interface Character {
  id: string;
  name: string;
  race: string;
  class: string;
  level: number;
  /** The campaign the hero was made for. */
  campaign_id?: string | null;
  avatar_url?: string | null;
  background_image?: string | null;
  character_stats?: {
    strength?: number;
    dexterity?: number;
    constitution?: number;
    intelligence?: number;
    wisdom?: number;
    charisma?: number;
    armor_class?: number;
    max_hit_points?: number;
    vital_state?: string | null;
  };
}

export interface StarterTemplate {
  id: string;
  starter_campaign_id: string;
  template_key: string;
  name: string;
  tagline: string | null;
  race: string;
  subrace: string | null;
  class: string;
  background: string | null;
  level: number;
  ability_scores: {
    strength: number;
    dexterity: number;
    constitution: number;
    intelligence: number;
    wisdom: number;
    charisma: number;
  };
  personality: Record<string, string[]>;
  skills: string[];
  languages: string[];
  equipment: string[];
  adapted_backstory: string | null;
  campaign_hook: string | null;
  portrait_url: string | null;
  card_image_url: string | null;
  portrait_prompt: string | null;
  display_order: number;
}

export interface UseCharacterSelectionProps {
  isOpen: boolean;
  onClose: () => void;
  campaignId: string;
  campaignName: string;
}

export interface UseCharacterSelectionReturn {
  isCreating: boolean;
  isLoading: boolean;
  isStarterCampaign: boolean;
  templates: StarterTemplate[] | undefined;
  characters: Character[] | undefined;
  /**
   * The whole account roster, loaded only when the campaign-bound list came
   * back empty (#2142). Undefined otherwise, including starter campaigns: their
   * heroes are the campaign's templates only (#1740).
   */
  accountCharacters: Character[] | undefined;
  /** On Free, next to the roster: a hero's own campaign counts only while it exists (#2314). */
  allCampaigns?: CampaignListRow[];
  /** The stories that go on in this campaign, the last played first (#2344). */
  runningStories?: SessionListApiRow[];
  continueStory?: (story: SessionListApiRow) => void;
  loadError: Error | null;
  retryLoad: () => void;
  starterCampaignId: string | null | undefined;
  handleSelectTemplate: (
    template: StarterTemplate,
    heroName?: string,
    fresh?: boolean,
  ) => Promise<void>;
  startGameWithCharacter: (character: Character) => Promise<void>;
  handleCreateCharacter: () => void;
  getModifier: (score?: number) => string;
  /**
   * #1380: set when a template pick finds more than one saved playthrough
   * for that hero name. The modal renders the "Choose a saved playthrough"
   * picker for these rows; choosing one continues that character, closing
   * the picker without choosing seeds nothing.
   */
  playthroughChoices: SavedPlaythrough[] | null;
  choosePlaythrough: (choice: SavedPlaythrough) => void;
  clearPlaythroughChoices: () => void;
  /** #2118: set when a template pick finds exactly one saved playthrough; the modal asks first. */
  continuePrompt: ContinuePrompt | null;
  continueSavedGame: () => void;
  /** A new hero and game; the saved ones are not touched. Also closes the picker. */
  startOver: () => void;
  dismissContinuePrompt: () => void;
}

export function useCharacterSelection({
  isOpen,
  onClose,
  campaignId,
  campaignName,
}: UseCharacterSelectionProps): UseCharacterSelectionReturn {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user, userPlan } = useAuth();
  const [isCreating, setIsCreating] = useState(false);
  // #209: synchronous in-flight guard. setIsCreating is async, so two fast
  // clicks (double-click / double-tap) both read isCreating=false and create
  // twice — the duplicate-premade root cause. The ref flips synchronously.
  const creatingRef = useRef(false);
  // The hero's living games, waiting for the player to continue one or start over (#2118).
  const [resume, setResume] = useState<{
    rows: SavedPlaythrough[];
    template: StarterTemplate;
    heroName?: string;
    opener: HTMLElement | null;
  } | null>(null);
  const playthroughChoices = resume && resume.rows.length > 1 ? resume.rows : null;
  const continuePrompt =
    resume && resume.rows.length === 1 ? { row: resume.rows[0], opener: resume.opener } : null;

  // A picker closed from outside must not come back with an old question.
  useEffect(() => {
    if (!isOpen) setResume(null);
  }, [isOpen]);

  // Check if this campaign is linked to a starter campaign
  const {
    data: starterCampaignId,
    isLoading: starterLoading,
    error: starterLinkError,
    refetch: refetchStarterLink,
  } = useQuery({
    queryKey: ['campaign', campaignId, 'starterLink'],
    queryFn: async () => {
      if (!user?.id) return null;

      const sessions = await userDataApi.listSessions({ campaignId, starterOnly: true, limit: 1 });
      return resolveStarterCampaignIdFromSessionList(sessions);
    },
    enabled: !!user?.id && isOpen,
  });

  // Fetch starter character templates (only when linked to starter campaign)
  const {
    data: templates,
    isLoading: templatesLoading,
    error: templatesError,
    refetch: refetchTemplates,
  } = useQuery({
    queryKey: ['starterTemplates', starterCampaignId],
    queryFn: async () => {
      if (!starterCampaignId) return [];

      return listStartableHeroRows(starterCampaignId) as Promise<StarterTemplate[]>;
    },
    enabled: !!starterCampaignId,
  });

  // Fetch available characters (only when NOT linked to starter campaign)
  const {
    data: characters,
    isLoading: charactersLoading,
    error: charactersError,
    refetch: refetchCharacters,
  } = useQuery({
    queryKey: ['campaign', campaignId, 'characters', 'play', user?.id],
    queryFn: async () => {
      if (!user?.id) return [];

      return userDataApi.listCharacters(campaignId) as Promise<Character[]>;
    },
    enabled: !!user?.id && !starterCampaignId && !starterLoading && !starterLinkError,
  });

  const boundLoading = starterLoading || (starterCampaignId ? templatesLoading : charactersLoading);
  const isStarterCampaign = !!starterCampaignId;
  const boundError = (starterLinkError ||
    (starterCampaignId ? templatesError : charactersError)) as Error | null;
  const boundList = starterCampaignId ? templates : characters;
  // #2142: a campaign with nothing bound to it (an old or brand-new custom campaign)
  // must not hide the account's characters behind "no characters yet".
  const boundListEmpty = !boundLoading && !boundError && boundList?.length === 0;

  // The account roster is only for a campaign with nothing bound to it (#2142).
  // A starter campaign never loads it: its heroes are its templates, the same
  // list the explore page shows (#1740).
  const {
    data: accountCharacters,
    isLoading: accountLoading,
    error: accountError,
    refetch: refetchAccountCharacters,
  } = useQuery({
    queryKey: ['characters', 'account', user?.id],
    queryFn: async () => userDataApi.listCharacters() as Promise<Character[]>,
    enabled: !!user?.id && isOpen && !isStarterCampaign && boundListEmpty,
  });

  const { data: allCampaigns, isLoading: campaignsLoading } = useCampaignsList({
    enabled: isFreePlan(userPlan) && isOpen && !isStarterCampaign && boundListEmpty,
  });

  // When this read fails the heroes are offered as before, and a pick still asks about a saved game.
  const { data: runningStories, isLoading: storiesLoading } = useQuery({
    queryKey: ['campaign', campaignId, 'runningStories', user?.id],
    queryFn: ({ client }) => loadStories({ client, userId: user?.id }, campaignId),
    enabled: !!user?.id && isOpen,
    staleTime: 0, // The player comes back to this page from the game.
    retry: false,
  });
  const continueStory = (story: SessionListApiRow): void => {
    const target = storyTarget(story);
    if (!target) return;
    onClose();
    navigate(target);
  };

  const isLoading =
    storiesLoading || boundLoading || (boundListEmpty && (accountLoading || campaignsLoading));
  const loadError = boundError || (boundListEmpty ? (accountError as Error | null) : null);
  const retryLoad = (): void => {
    if (starterLinkError) {
      void refetchStarterLink();
    } else if (boundError) {
      void (starterCampaignId ? refetchTemplates() : refetchCharacters());
    } else {
      void refetchAccountCharacters();
    }
  };

  /**
   * Create character from starter template and start game
   */
  const handleSelectTemplate = async (
    template: StarterTemplate,
    heroName?: string,
    fresh = false,
  ): Promise<void> => {
    if (!user || creatingRef.current) return;

    creatingRef.current = true;
    // Read before the cards are disabled, which can drop focus.
    const opener = document.activeElement as HTMLElement | null;
    setIsCreating(true);

    try {
      // #1380: a template pick must not blind-seed over a saved playthrough
      // of the same hero name. List the campaign's sessions and build the
      // saved rows for this template's name — the same builder the explore
      // page's picker uses. A list failure fails closed (no seed): seeding
      // blind would strand the unread playthrough behind a fresh hero.
      if (!fresh) {
        let saved: SavedPlaythrough[];
        try {
          const campaignSessions: unknown[] = [];
          const pageSize = 100;
          for (let offset = 0; ; offset += pageSize) {
            const page = await userDataApi.listSessions({
              campaignId,
              limit: pageSize,
              offset,
            });
            campaignSessions.push(...page);
            if (page.length < pageSize) break;
          }
          const base = {
            sessions: campaignSessions,
            starterCampaignId: starterCampaignId ?? '',
            starterTemplateId: template.id,
            heroName: template.name,
            campaignId,
          };
          // #2015: a hero who finished the one-shot starts a new playthrough, not its end screen.
          // #2080: so does a fallen hero, not its death screen.
          saved = await startablePlaythroughs(buildSavedPlaythroughs({ ...base, characters: [] }));
          if (saved.length > 1) {
            // Second pass with vitals, exactly like the explore page: the
            // picker rows show HP, and a missing roster leaves HP unknown.
            const startable = new Set(saved.map((row) => row.characterId));
            saved = buildSavedPlaythroughs({
              ...base,
              characters: await loadPlaythroughCharacters(campaignId),
            }).filter((row) => startable.has(row.characterId));
          }
        } catch (err) {
          logger.error('Error finding saved playthroughs:', err);
          toast({
            title: 'Error',
            description: 'We could not check your saved games. Please try again.',
            variant: 'destructive',
          });
          return;
        }

        if (saved.length > 0) {
          setResume({ rows: saved, template, heroName, opener });
          return;
        }
      }

      try {
        // #1741: the typed name goes on the player's copy only; the template is not changed.
        const seedTemplate = heroName ? { ...template, name: heroName } : template;
        const character = await seedStarterCharacter(seedTemplate, campaignId, (payload) =>
          userDataApi.createCharacter(payload),
        );

        toast({
          title: 'Starting Adventure!',
          description: `Beginning your journey with ${seedTemplate.name} in ${campaignName}.`,
        });

        onClose();

        // Navigate to game with starter campaign reference
        setTimeout(() => {
          navigate(
            `/app/game/${campaignId}?character=${character.id}&starterCampaign=${starterCampaignId}&new=true`,
          );
        }, 0);
      } catch (err) {
        logger.error('Error starting with character:', err);
        toast({
          title: 'Error',
          description: 'Failed to create character. Please try again.',
          variant: 'destructive',
        });
      }
    } finally {
      creatingRef.current = false;
      setIsCreating(false);
    }
  };

  /**
   * Handles starting a game with an existing character.
   * #1380: the pair goes through the shared session-start decision first —
   * an active session resumes, a completed one continues through the game
   * route, and only no sessions at all takes the old force-new path. On a
   * starter-linked campaign the starter id rides along (#321), exactly
   * like handleSelectTemplate: the session needs starter_campaign_id for
   * the DM's starter lore, combat difficulty, and the choose-hero flow.
   * A list failure fails closed (toast, no navigate, no create).
   */
  const startGameWithCharacter = async (character: Character): Promise<void> => {
    onClose();

    let decision;
    try {
      decision = await loadPairSessionStart({
        campaignId,
        characterId: character.id,
        fallbackStarterCampaignId: starterCampaignId ?? null,
      });
    } catch (err) {
      logger.error('Error finding existing sessions:', err);
      toast({
        title: 'Error',
        description: 'We could not check your saved games. Please try again.',
        variant: 'destructive',
      });
      return;
    }
    const target = sessionStartGameTarget({ campaignId, characterId: character.id, decision });
    if (target) {
      navigate(target);
      return;
    }

    const starterParam = starterCampaignId ? `&starterCampaign=${starterCampaignId}` : '';
    navigate(`/app/game/${campaignId}?character=${character.id}${starterParam}&new=true`);
    toast({
      title: 'Starting Adventure!',
      description: `Beginning your journey with ${character.name} in ${campaignName}.`,
    });
  };

  /**
   * #1380: continue the chosen playthrough. The game route resumes the row's
   * active session or creates its N+1 continuation, so no session id and no
   * ?new=true ride along.
   */
  const choosePlaythrough = (choice: SavedPlaythrough): void => {
    setResume(null);
    onClose();
    const starterParam = starterCampaignId ? `&starterCampaign=${starterCampaignId}` : '';
    navigate(`/app/game/${campaignId}?character=${choice.characterId}${starterParam}`);
  };

  const continueSavedGame = (): void => {
    if (continuePrompt) choosePlaythrough(continuePrompt.row);
  };

  const startOver = (): void => {
    if (!resume) return;
    setResume(null);
    void handleSelectTemplate(resume.template, resume.heroName, true);
  };

  const clearPlaythroughChoices = (): void => {
    setResume(null);
  };

  /**
   * Handles creating a new character.
   *
   * Deliberately synchronous, unlike the setTimeout(0) in handleSelectTemplate and
   * startGameWithCharacter. The onClose()-first ordering inside a single task is the
   * #2142 fix itself: CampaignHub's onClose navigates with { replace: true } to drop
   * ?startSession, and the old navigate-then-onClose order let that replace cancel
   * this navigation. Keeping both calls in one synchronous sequence makes the ordering
   * explicit instead of hiding it behind a timer. (The existing "handles
   * handleCreateCharacter" test also asserts the navigate happens in the same task.)
   */
  const handleCreateCharacter = (): void => {
    // Close first: CampaignHub's onClose navigates (replace) to drop ?startSession,
    // and running it after this navigation cancelled it, so Create only closed
    // the modal (#2142).
    onClose();
    navigate(`/app/characters/create?campaign=${encodeURIComponent(campaignId)}`);
  };

  /**
   * Helper function to calculate ability modifier.
   * ⚡ Bolt: Wrapped in useCallback with empty dependency array to stabilize identity.
   */
  const getModifier = useCallback((score?: number): string => {
    if (!score) return '+0';
    const mod = abilityModifier(score);
    return mod >= 0 ? `+${mod}` : `${mod}`;
  }, []);

  return {
    isCreating,
    isLoading,
    isStarterCampaign,
    templates,
    characters,
    accountCharacters: boundListEmpty ? accountCharacters : undefined,
    allCampaigns,
    runningStories,
    continueStory,
    loadError,
    retryLoad,
    starterCampaignId,
    handleSelectTemplate,
    startGameWithCharacter,
    handleCreateCharacter,
    getModifier,
    playthroughChoices,
    choosePlaythrough,
    clearPlaythroughChoices,
    continuePrompt,
    continueSavedGame,
    startOver,
    dismissContinuePrompt: clearPlaythroughChoices,
  };
}
