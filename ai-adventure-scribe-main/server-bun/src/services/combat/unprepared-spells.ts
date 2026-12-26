/**
 * A spell that the hero holds and did not prepare today (#2327): what the Cast menu and a refused
 * cast say about it. The rule itself is `spellsNotPrepared`; the engine reads it through
 * `getParticipantAbilityProfile`.
 *
 * @module server/services/combat/unprepared-spells
 */
import { resolveCatalogSpell } from '../../data/spellData.js';
import { BusinessLogicError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { spellsNotPrepared } from '../dm/castable-spells.js';

const WHY = 'After the fight, prepare it on your sheet, under Spells.';

export const notPreparedMessage = (spellName: string): string =>
  `Spell refused: ${spellName} is not prepared today. Prepare it after a long rest`;

/** These are only words beside the engine's answer: a failed read must not take the answer away. */
const orElse = async <T>(read: () => Promise<T>, fallback: T, encounterId: string): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    logger.warn({ msg: 'UNPREPARED_SPELLS_READ_FAILED', encounterId, error });
    return fallback;
  }
};

// Database imports stay inside: route tests load this module without an application database.
const heroesOf = async (encounterId: string, actorId?: string) => {
  const { and, eq } = await import('drizzle-orm');
  const { db } = await import('../../../../db/client');
  const { characters, combatParticipants } = await import('../../../../db/schema/index');
  return (
    await db
      .select({ character: characters })
      .from(combatParticipants)
      .innerJoin(characters, eq(combatParticipants.characterId, characters.id))
      .where(
        and(
          eq(combatParticipants.encounterId, encounterId),
          ...(actorId ? [eq(combatParticipants.id, actorId)] : []),
        ),
      )
  ).map((row) => row.character);
};

/** Greyed rows for the Cast menu. A greyed row shows its reason, and a click on it does nothing. */
export async function unpreparedCastRows(encounterId: string, actorId: string) {
  const ids = await orElse(
    async () => {
      const [hero] = await heroesOf(encounterId, actorId);
      return hero ? spellsNotPrepared(hero) : [];
    },
    [],
    encounterId,
  );
  return ids.map((id) => ({
    type: 'spell' as const,
    label: resolveCatalogSpell(id)!.name,
    spellId: id,
    narrated: true,
    refusal: WHY,
  }));
}

/** The engine knows only that the spell is not among those the hero can cast now. This says why. */
export async function explainUnprepared(error: unknown, encounterId: string): Promise<unknown> {
  if (!(error instanceof BusinessLogicError)) return error;
  const details = error.details as { reason?: string; spellId?: string } | undefined;
  const spell = resolveCatalogSpell(details?.spellId);
  if (details?.reason !== 'spell_not_known' || !spell) return error;
  const isUnprepared = await orElse(
    async () => {
      for (const hero of await heroesOf(encounterId)) {
        if ((await spellsNotPrepared(hero)).includes(spell.id)) return true;
      }
      return false;
    },
    false,
    encounterId,
  );
  if (!isUnprepared) return error;
  return new BusinessLogicError(notPreparedMessage(spell.name), {
    ...details,
    reason: 'spell_not_prepared',
  });
}
