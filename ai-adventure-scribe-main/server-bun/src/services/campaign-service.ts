/**
 * Campaign Service
 *
 * Handles CRUD operations for D&D campaigns using Drizzle ORM.
 * Ensures proper authorization by always filtering by userId.
 *
 * @module server/services/campaign-service
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { starterPremises } from './starter-copy.js';
import { db } from '../../../db/client';
import { campaigns, gameSessions, type Campaign, type NewCampaign } from '../../../db/schema/index';
import { InternalServerError, NotFoundError } from '../lib/errors.js';

export type CampaignListRow = Omit<
  Campaign,
  'settingDetails' | 'thematicElements' | 'styleConfig' | 'rulesConfig'
> &
  Partial<Pick<Campaign, 'settingDetails' | 'thematicElements' | 'styleConfig' | 'rulesConfig'>>;

type CampaignTemplateRow = Pick<
  Campaign,
  | 'id'
  | 'name'
  | 'description'
  | 'genre'
  | 'tone'
  | 'campaignLength'
  | 'difficultyLevel'
  | 'thumbnailUrl'
  | 'templateVersion'
  | 'publishedAt'
>;

export class CampaignService {
  static async listPublicTemplates(): Promise<CampaignTemplateRow[]> {
    const templates = await db.query.campaigns.findMany({
      where: and(eq(campaigns.template, true), eq(campaigns.visibility, 'public')),
      // ⚡ Bolt: Exclude heavy JSONB fields by default for discovery templates to reduce payload size and database overhead.
      columns: {
        settingDetails: false,
        thematicElements: false,
        styleConfig: false,
        rulesConfig: false,
      },
      orderBy: [desc(campaigns.publishedAt), desc(campaigns.templateVersion)],
    });

    return templates.map((template) => ({
      id: template.id,
      name: template.name,
      description: template.description,
      genre: template.genre,
      tone: template.tone,
      campaignLength: template.campaignLength,
      difficultyLevel: template.difficultyLevel,
      thumbnailUrl: template.thumbnailUrl,
      templateVersion: template.templateVersion,
      publishedAt: template.publishedAt,
    }));
  }

  /**
   * List all campaigns for a user
   * Optimized to exclude heavy JSONB fields by default for list view
   */
  static async listForUser(userId: string): Promise<CampaignListRow[]> {
    return db.query.campaigns.findMany({
      where: eq(campaigns.userId, userId),
      orderBy: [desc(campaigns.createdAt)],
      columns: {
        id: true,
        userId: true,
        name: true,
        description: true,
        genre: true,
        difficultyLevel: true,
        campaignLength: true,
        tone: true,
        status: true,
        backgroundImage: true,
        artStyle: true,
        createdAt: true,
        updatedAt: true,
        // Exclude heavy fields:
        settingDetails: false,
        thematicElements: false,
        styleConfig: false,
        rulesConfig: false,
        era: true,
        location: true,
        atmosphere: true,
        publishedAt: true,
        template: true,
        visibility: true,
        templateVersion: true,
        thumbnailUrl: true,
      },
    });
  }

  /**
   * #2336: when each campaign was last played, by the rule of `lastSessionActivity` in the client:
   * the newest activity or start of any of its sessions. A campaign with no session has no entry.
   * Callers pass only campaigns the user owns.
   */
  static async lastPlayedAt(campaignIds: string[]): Promise<Map<string, Date>> {
    if (campaignIds.length === 0) return new Map();
    const rows = await db
      .select({
        campaignId: gameSessions.campaignId,
        playedAt: sql`max(greatest(${gameSessions.updatedAt}, ${gameSessions.startTime}))`.mapWith(
          gameSessions.updatedAt,
        ),
      })
      .from(gameSessions)
      .where(inArray(gameSessions.campaignId, campaignIds))
      .groupBy(gameSessions.campaignId);
    return new Map(
      rows.flatMap((row): [string, Date][] =>
        row.campaignId && row.playedAt ? [[row.campaignId, row.playedAt]] : [],
      ),
    );
  }

  /**
   * #1974: a starter campaign's story for the player's own copy of it. "Play as" copies the
   * template premise into campaigns.description once, so an old copy keeps a story the re-ingest
   * has since replaced. A copy shows the template's current premise. What makes a campaign a copy,
   * and the window before it is one, is in `starter-copy.ts`. Callers pass only campaigns the user
   * owns.
   */
  static async withStarterStory<T extends { id: string; description: string | null }>(
    rows: T[],
  ): Promise<T[]> {
    const premises = await starterPremises(rows.map((row) => row.id));
    return rows.map((row) => {
      const premise = premises.get(row.id);
      return premise ? { ...row, description: premise } : row;
    });
  }

  /**
   * Get a single campaign by ID with ownership verification
   */
  static async getById(id: string, userId: string): Promise<Campaign | null> {
    const campaign = await db.query.campaigns.findFirst({
      where: and(eq(campaigns.id, id), eq(campaigns.userId, userId)),
    });

    return campaign || null;
  }

  /**
   * Create a new campaign
   */
  static async create(userId: string, data: Partial<NewCampaign>): Promise<Campaign> {
    const [campaign] = await db
      .insert(campaigns)
      .values({
        ...data,
        userId,
        name: data.name || 'Unnamed Campaign',
      } as NewCampaign)
      .returning();

    if (!campaign) {
      throw new InternalServerError('Failed to create campaign');
    }

    return campaign;
  }

  /**
   * Update an existing campaign with ownership verification
   */
  static async update(id: string, userId: string, data: Partial<NewCampaign>): Promise<Campaign> {
    // 🛡️ Sentinel: Explicitly destructure to prevent Mass Assignment of sensitive fields
    const { id: _id, userId: _userId, ...safeUpdates } = data;

    const [updated] = await db
      .update(campaigns)
      .set({
        ...safeUpdates,
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, id), eq(campaigns.userId, userId)))
      .returning();

    if (!updated) {
      // 🛡️ Sentinel: Throw NotFoundError for unauthorized access to mask resource existence.
      throw new NotFoundError('Campaign', id);
    }

    return updated;
  }

  /**
   * Delete a campaign with ownership verification
   */
  static async delete(id: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(campaigns)
      .where(and(eq(campaigns.id, id), eq(campaigns.userId, userId)))
      .returning({ id: campaigns.id });

    if (result.length === 0) {
      // 🛡️ Sentinel: Throw NotFoundError for unauthorized access to mask resource existence.
      throw new NotFoundError('Campaign', id);
    }

    return true;
  }
}
