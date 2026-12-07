/**
 * Ledger of one-off data repairs (#253).
 *
 * A repair script writes one row here in the SAME transaction as the repair, so the
 * row itself proves the repair happened. A second run reads the ledger (and the
 * insert's primary key refuses a duplicate), so a repair cannot be applied twice
 * even when the local progress file is lost. `previous` and `new` hold the values
 * the repair changed, so a revert can restore them.
 */

import { jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const dataRepairs = pgTable(
  'data_repairs',
  {
    repairName: text('repair_name').notNull(),
    characterId: uuid('character_id').notNull(),
    previous: jsonb('previous').notNull(),
    new: jsonb('new').notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.repairName, table.characterId] }),
  }),
);
