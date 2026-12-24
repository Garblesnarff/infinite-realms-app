import React from 'react';

import { JournalFactEntry } from './JournalFactEntry';
import { StorySoFarLink } from './StorySoFarLink';
import {
  joinJournalPeople,
  joinJournalPlaces,
  journalFactGroup,
} from '../../../../../shared/journal-fact-group';

import type { EndSessionTarget } from './game-content/EndSessionButton';
import type { JournalName, JournalPlace } from '../../../../../shared/journal-fact-group';
import type { JournalFact, JournalHandoutEntry } from '@/services/user-data-api';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useOptionalCampaign } from '@/contexts/CampaignContext';
import { HandoutCard } from '@/features/game-session/components/handouts/HandoutCard';
import { wholePremise } from '@/pages/campaign-story-preview';

const FACT_GROUPS: Array<{ type: JournalFact['type']; label: string }> = [
  { type: 'npc', label: 'People' },
  { type: 'item', label: 'Items' },
  { type: 'quest', label: 'Quests and promises' },
  { type: 'location', label: 'Places' },
  { type: 'plot_point', label: 'Plot' },
];

export interface JournalTabContentProps {
  sessionId?: string;
  endSession?: EndSessionTarget;
  isFallen?: boolean;
  sessionNotesId: string;
  localSessionNotes: string;
  setLocalSessionNotes: (notes: string) => void;
  handleSaveNotes: () => void;
  notesPlaceholder: string;
  journalEntries: JournalHandoutEntry[];
  journalLoading: boolean;
  /** Facts and items the DM memory holds for this playthrough (#318), newest first. */
  journalFacts?: JournalFact[];
  /** Places this hero has visited, from the story map (#2079), newest visit first. */
  journalPlaces?: JournalPlace[];
  /** The people this story has named (#2079), most recently named first. */
  journalPeople?: JournalName[];
  /** Whether the facts request is running or failed; a failure shows one line, not nothing. */
  journalFactsStatus?: 'loading' | 'error' | 'ready';
}

/** One empty list for every absent prop, so the memo below holds. */
const NONE: never[] = [];

/**
 * Journal tab body shared by the desktop panel and the mobile sheet (#1429,
 * Panels board): handouts, the objective, MY NOTES, and the "Story so far" link.
 * Session notes moved here from the Memory tab; the Save button stays because
 * notes have no autosave. The objective is the campaign description, the only
 * producer in the app (useOverhaulViewModel falls back to "Your adventure awaits.").
 */
export const JournalTabContent: React.FC<JournalTabContentProps> = ({
  sessionId,
  endSession,
  isFallen,
  sessionNotesId,
  localSessionNotes,
  setLocalSessionNotes,
  handleSaveNotes,
  notesPlaceholder,
  journalEntries,
  journalLoading,
  journalFacts = NONE,
  journalPlaces = NONE,
  journalPeople = NONE,
  journalFactsStatus = 'ready',
}) => {
  const campaign = useOptionalCampaign()?.state.campaign;
  const objective =
    (campaign?.description && wholePremise(campaign.description)) || 'Your adventure awaits.';
  const objectiveId = React.useId();

  // The joins read every name against every fact; typing in My Notes must not redo them.
  const factGroups = React.useMemo(
    () =>
      FACT_GROUPS.map(({ type, label }) => {
        // A row the server filed under a name keeps the group the server gave it.
        const facts = journalFacts.filter(
          (fact) => (fact.entry ? fact.type : journalFactGroup(fact.type, fact.content)) === type,
        );
        const entries =
          type === 'npc'
            ? joinJournalPeople(journalPeople, facts)
            : type === 'location'
              ? joinJournalPlaces(journalPlaces, facts)
              : facts.map((fact) => ({ key: fact.id, name: null, facts: [fact] }));
        return { type, label, entries };
      }),
    [journalFacts, journalPeople, journalPlaces],
  );

  const seenHandouts = new Set<string>();
  const uniqueHandouts = journalEntries.filter((entry) => {
    const identity =
      entry.mode === 'authored' && entry.key
        ? JSON.stringify(['authored', entry.key, entry.recipient || entry.giver])
        : JSON.stringify([
            entry.sessionId,
            entry.title,
            entry.body,
            entry.assetPath,
            entry.recipient || entry.giver,
          ]);
    if (seenHandouts.has(identity)) return false;
    seenHandouts.add(identity);
    return true;
  });

  return (
    <div className="space-y-5 p-4">
      <h2 className="text-lg font-semibold [body.ir-table-look_&]:font-['Cinzel',serif] [body.ir-table-look_&]:text-[19px] [body.ir-table-look_&]:text-[#f3deb0]">
        Journal
      </h2>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground [body.ir-table-look_&]:tracking-[0.14em] [body.ir-table-look_&]:!text-[#aab3cc]">
          Handouts
        </h3>
        {journalLoading && <p className="text-xs text-muted-foreground">Loading journal...</p>}
        {!journalLoading && journalEntries.length === 0 && (
          <p className="text-xs text-muted-foreground">No handouts delivered yet.</p>
        )}
        {Object.entries(
          uniqueHandouts.reduce<Record<string, JournalHandoutEntry[]>>((groups, entry) => {
            const label =
              entry.sessionNumber == null ? 'This campaign' : `Session ${entry.sessionNumber}`;
            (groups[label] ||= []).push(entry);
            return groups;
          }, {}),
        ).map(([session, entries]) => (
          <section key={session} className="space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground [body.ir-table-look_&]:tracking-[0.14em] [body.ir-table-look_&]:!text-[#aab3cc]">
              {session}
            </h4>
            {entries.map((entry) => (
              <HandoutCard key={entry.id} entry={entry} />
            ))}
          </section>
        ))}
      </section>

      {(journalFacts.length > 0 ||
        journalPlaces.length > 0 ||
        journalPeople.length > 0 ||
        journalFactsStatus !== 'ready') && (
        <section className="space-y-2" aria-label="What the story knows">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground [body.ir-table-look_&]:tracking-[0.14em] [body.ir-table-look_&]:!text-[#aab3cc]">
            What the story knows
          </h3>
          {journalFactsStatus === 'loading' && journalFacts.length === 0 && (
            <p className="text-xs text-muted-foreground">Loading what the story knows...</p>
          )}
          {journalFactsStatus === 'error' && (
            <p className="text-xs text-muted-foreground">
              The journal could not load. Try again later.
            </p>
          )}
          {factGroups.map(({ type, label, entries }) => {
            if (entries.length === 0) return null;
            return (
              <div key={type} className="space-y-1">
                <h4 className="text-xs font-semibold text-muted-foreground [body.ir-table-look_&]:!text-[#aab3cc]">
                  {label}
                </h4>
                <ul className="list-disc space-y-1 pl-5 text-sm [body.ir-table-look_&]:text-[#eaeefa]">
                  {entries.map((entry) => (
                    <JournalFactEntry
                      key={entry.key}
                      // A named entry leads with its name. The same text twice is one line.
                      contents={[
                        ...new Set([
                          ...(entry.name ? [entry.name] : []),
                          ...entry.facts.map((fact) => fact.content.trim()),
                        ]),
                      ]}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
      )}

      {campaign && (
        // The region's name is the heading and the whole objective, so a reader that lists
        // names gets the full text (#1974).
        <section className="space-y-2" aria-labelledby={`${objectiveId}-h ${objectiveId}-p`}>
          <h3
            id={`${objectiveId}-h`}
            className="text-xs font-semibold uppercase tracking-wider text-muted-foreground [body.ir-table-look_&]:tracking-[0.14em] [body.ir-table-look_&]:!text-[#aab3cc]"
          >
            Objective
          </h3>
          <p
            id={`${objectiveId}-p`}
            className="text-base leading-relaxed [body.ir-table-look_&]:text-[#eaeefa]"
          >
            {objective}
          </p>
        </section>
      )}

      <section className="space-y-2">
        <Label
          htmlFor={sessionNotesId}
          className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground [body.ir-table-look_&]:tracking-[0.14em] [body.ir-table-look_&]:!text-[#aab3cc]"
        >
          My Notes
        </Label>
        <Textarea
          id={sessionNotesId}
          value={localSessionNotes}
          onChange={(e) => setLocalSessionNotes(e.target.value)}
          placeholder={notesPlaceholder}
          rows={5}
          className="resize-none rounded-lg border-white/10 bg-white/[0.03] text-sm focus:border-infinite-teal/50 focus:ring-2 focus:ring-infinite-teal/20 [body.ir-table-look_&]:rounded-[10px] [body.ir-table-look_&]:border-[rgba(213,176,112,0.35)] [body.ir-table-look_&]:bg-[#070b14] [body.ir-table-look_&]:font-['EB_Garamond',Georgia,serif] [body.ir-table-look_&]:text-[18px] [body.ir-table-look_&]:leading-[1.45] [body.ir-table-look_&]:text-[#eaeefa]"
        />
        <p className="text-[13px] text-muted-foreground [body.ir-table-look_&]:!text-[#98a3c2]">
          Only you can see your notes.
        </p>
        <Button onClick={handleSaveNotes} size="sm" variant="ir-gold" className="w-full">
          Save Notes
        </Button>
      </section>

      {sessionId && (
        <StorySoFarLink sessionId={sessionId} endSession={endSession} isFallen={isFallen} />
      )}
    </div>
  );
};
