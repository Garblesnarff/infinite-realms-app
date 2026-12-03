/* eslint-disable @typescript-eslint/no-explicit-any, max-lines */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { HELP_REFUSAL, READY_REFUSAL } from '../../../../shared/combat-object-action';
import { DASH_ACTOR_ID } from '../../../../shared/test-fixtures/combat-dash-intent';
import {
  COMBAT_INTENT_REQUEST_ID_HEADER,
  combatIntentMoveBody,
} from '../../../../shared/test-fixtures/combat-intent-move';
import {
  COMBAT_OBJECT_ACTOR_ID,
  combatObjectIntentBody,
} from '../../../../shared/test-fixtures/combat-object-intent';
import {
  CUNNING_ACTOR_ID,
  cunningActionIntentBody,
} from '../../../../shared/test-fixtures/cunning-action-intent';
import {
  FIGHTER_FEATURE_ACTOR_ID,
  fighterFeatureChipIntentBody,
} from '../../../../shared/test-fixtures/fighter-feature-intent';
import { postHitSmiteAttack, postHitSmiteBody, postHitSmiteDecision } from '../../../../shared/test-fixtures/post-hit-smite-intent';
import {
  ACTION_MISSING_DESTINATION_REASON,
  ACTION_MISSING_TARGET_REASON,
  ACTION_NOT_SUPPORTED_REASON,
  CombatIntentRefusedError,
  HIDE_CHECK_UNROUTABLE_REASON,
  executeAuthoritativeCombatIntent,
  executeStructuredCombatActionWithBoundary,
  type StructuredCombatAction,
  type StructuredCombatActionExecution,
} from '../combat-action-executor';

const { mockReportClientFailure, mockToast } = vi.hoisted(() => ({
  mockReportClientFailure: vi.fn(),
  mockToast: vi.fn(),
}));

// Mock getAuthHeaders
vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer test-token' })),
}));

vi.mock('@/services/user-data-api', () => ({
  userDataApi: { reportClientFailure: mockReportClientFailure },
}));

vi.mock('@/hooks/use-toast', () => ({ toast: mockToast }));

describe('combat-action-executor', () => {
  const encounterId = 'encounter-123';
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  describe('executeAuthoritativeCombatIntent', () => {
    it('still publishes engine rows to browser history (#934)', async () => {
      const dispatch = vi.spyOn(window, 'dispatchEvent');
      const engineRows = [{ id: 'row-934', sessionId: 'session-1', text: 'The guard moves.' }];
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: { engineRows } }),
      });
      try {
        await executeAuthoritativeCombatIntent(
          encounterId,
          { type: 'dash', actorId: 'npc-1', expectedVersion: 1 },
          'dm',
        );
        expect(dispatch).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'session-engine-rows', detail: engineRows }),
        );
      } finally {
        dispatch.mockRestore();
      }
    });

    it('should execute combat intent directly when expectedVersion is provided', async () => {
      const intent = { type: 'dash' as const, actorId: 'actor-1', expectedVersion: 5 };
      const mockResponse = { ok: true, json: async () => ({ result: 'dash-success' }) };
      (globalThis.fetch as any).mockResolvedValue(mockResponse);

      const result = await executeAuthoritativeCombatIntent(encounterId, intent, 'player', 12345);

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-token',
          }),
          body: JSON.stringify({ intent, source: 'player', dmStartedAt: 12345 }),
        }),
      );
      expect(result).toBe('dash-success');
    });

    it('should post a use_item intent with its itemId intact (#1147)', async () => {
      const intent = { type: 'use_item' as const, actorId: 'actor-1', itemId: 'potion-1' };
      const mockResponse = { ok: true, json: async () => ({ result: 'use-item-success' }) };
      (globalThis.fetch as any).mockResolvedValue(mockResponse);

      const result = await executeAuthoritativeCombatIntent(encounterId, intent, 'dm', 12345);

      // The dm source skips the version fill: the hook sends the chip as-is, and the server's
      // dm dialect carries expectedVersion as optional.
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ intent, source: 'dm', dmStartedAt: 12345 }),
        }),
      );
      expect(result).toBe('use-item-success');
    });

    it('sends one x-request-id per intent submission, fresh on each call (#51)', async () => {
      const intent = { type: 'dash' as const, actorId: 'actor-1', expectedVersion: 5 };
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: 'dash-success' }),
      });

      await executeAuthoritativeCombatIntent(encounterId, intent, 'player', 12345);
      await executeAuthoritativeCombatIntent(encounterId, intent, 'player', 12345);

      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      const firstHeaders = (globalThis.fetch as any).mock.calls[0][1].headers;
      const secondHeaders = (globalThis.fetch as any).mock.calls[1][1].headers;
      // The id is the server's dedup key: a UUID, minted once per call, so a
      // retry of the same call resends it while a fresh call gets a new one.
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(firstHeaders['x-request-id']).toMatch(uuid);
      expect(secondHeaders['x-request-id']).toMatch(uuid);
      expect(secondHeaders['x-request-id']).not.toBe(firstHeaders['x-request-id']);
    });

    it('resends the same x-request-id when fetchWithAuth retries a dropped response (#51)', async () => {
      const intent = { type: 'dash' as const, actorId: 'actor-1', expectedVersion: 5 };
      (globalThis.fetch as any)
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ result: 'dash-success' }),
        });

      const result = await executeAuthoritativeCombatIntent(encounterId, intent, 'player', 12345);

      expect(result).toBe('dash-success');
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      const firstHeaders = (globalThis.fetch as any).mock.calls[0][1].headers;
      const secondHeaders = (globalThis.fetch as any).mock.calls[1][1].headers;
      // The retry is the same submission, so the server dedupes on it: a
      // dropped response (server executed, reply lost) replays the stored
      // response instead of re-executing the intent.
      expect(secondHeaders['x-request-id']).toBe(firstHeaders['x-request-id']);
    });

    it('sends exactly the shared Move fixture body with a UUID x-request-id (#51)', async () => {
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ result: 'move-success' }),
      });

      const result = await executeAuthoritativeCombatIntent(
        encounterId,
        { type: 'move', actorId: DASH_ACTOR_ID, x: 1, y: 0 },
        'dm',
        1_700_000_000_000,
        'typed',
      );

      expect(result).toBe('move-success');
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const [, init] = (globalThis.fetch as any).mock.calls[0];
      // The wire body is the shared fixture's: the server test posts this
      // same body through the real route, so the body the server approves
      // is the one the executor actually sends (AGENTS.md §4, #2286).
      expect(init.body).toBe(JSON.stringify(combatIntentMoveBody(DASH_ACTOR_ID, 1, 0)));
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(init.headers[COMBAT_INTENT_REQUEST_ID_HEADER]).toMatch(uuid);
    });

    it('retries a 409 once the first attempt lands and resends the same id (#51)', async () => {
      const conflict = {
        ok: false,
        status: 409,
        json: async () => ({
          error: 'Combat intent already in flight — retry with the same x-request-id',
          code: 'COMBAT_INTENT_IN_FLIGHT',
        }),
      };
      (globalThis.fetch as any).mockResolvedValueOnce(conflict).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: 'move-success' }),
      });

      const result = await executeAuthoritativeCombatIntent(
        encounterId,
        { type: 'move', actorId: 'actor-1', x: 1, y: 0 },
        'dm',
        1_700_000_000_000,
        'typed',
      );

      expect(result).toBe('move-success');
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      const firstHeaders = (globalThis.fetch as any).mock.calls[0][1].headers;
      const secondHeaders = (globalThis.fetch as any).mock.calls[1][1].headers;
      // The 409 means the first attempt is still executing under this id:
      // the retry resends the same id, and the server replays the stored
      // response instead of executing twice.
      expect(secondHeaders['x-request-id']).toBe(firstHeaders['x-request-id']);
    }, 10_000);

    it('surfaces a 409 after the conflict retries are exhausted (#51)', async () => {
      const conflict = {
        ok: false,
        status: 409,
        json: async () => ({
          error: 'Combat intent already in flight — retry with the same x-request-id',
          code: 'COMBAT_INTENT_IN_FLIGHT',
        }),
      };
      (globalThis.fetch as any).mockResolvedValue(conflict);

      let caught: unknown;
      try {
        await executeAuthoritativeCombatIntent(
          encounterId,
          { type: 'move', actorId: 'actor-1', x: 1, y: 0 },
          'dm',
          1_700_000_000_000,
          'typed',
        );
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(CombatIntentRefusedError);
      expect((caught as CombatIntentRefusedError).status).toBe(409);
      // One first attempt plus three retries, all under the same id: a
      // first attempt stuck past ~3 s does not hang the turn forever.
      expect(globalThis.fetch).toHaveBeenCalledTimes(4);
      const ids = (globalThis.fetch as any).mock.calls.map(
        (call: any[]) => call[1].headers['x-request-id'],
      );
      expect(new Set(ids).size).toBe(1);
    }, 10_000);

    it('replays the stored response after the first attempt times out instead of reporting a failure (#1805)', async () => {
      // The 10 s per-attempt abort fires while the server is still
      // executing: the first POST's reply is lost, not the intent. The
      // mock rejects like fetchWithTimeout does — a DOMException
      // AbortError — and the second POST is the server's stored-response
      // replay for the same id.
      (globalThis.fetch as any)
        .mockRejectedValueOnce(new DOMException('The request was aborted.', 'AbortError'))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ result: 'move-success' }),
        });

      const result = await executeAuthoritativeCombatIntent(
        encounterId,
        { type: 'move', actorId: 'actor-1', x: 1, y: 0 },
        'dm',
        1_700_000_000_000,
        'typed',
      );

      expect(result).toBe('move-success');
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      const firstHeaders = (globalThis.fetch as any).mock.calls[0][1].headers;
      const secondHeaders = (globalThis.fetch as any).mock.calls[1][1].headers;
      expect(secondHeaders['x-request-id']).toBe(firstHeaders['x-request-id']);
      // No failure was reported: no toast, no client-failure log.
      expect(mockReportClientFailure).not.toHaveBeenCalled();
      expect(mockToast).not.toHaveBeenCalled();
    });

    it('waits out a 409 after a timeout while the first attempt finishes (#1805)', async () => {
      const conflict = {
        ok: false,
        status: 409,
        json: async () => ({
          error: 'Combat intent already in flight — retry with the same x-request-id',
          code: 'COMBAT_INTENT_IN_FLIGHT',
        }),
      };
      (globalThis.fetch as any)
        .mockRejectedValueOnce(new DOMException('The request was aborted.', 'AbortError'))
        .mockResolvedValueOnce(conflict)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ result: 'move-success' }),
        });

      // The 409 retry waits 1 s between resends: drive that wait with
      // fake timers instead of real time (#1805 FIX round 1).
      vi.useFakeTimers();
      try {
        const resultPromise = executeAuthoritativeCombatIntent(
          encounterId,
          { type: 'move', actorId: 'actor-1', x: 1, y: 0 },
          'dm',
          1_700_000_000_000,
          'typed',
        );
        await vi.advanceTimersByTimeAsync(1000);
        const result = await resultPromise;

        expect(result).toBe('move-success');
        expect(globalThis.fetch).toHaveBeenCalledTimes(3);
        const ids = (globalThis.fetch as any).mock.calls.map(
          (call: any[]) => call[1].headers['x-request-id'],
        );
        expect(new Set(ids).size).toBe(1);
        expect(mockReportClientFailure).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('surfaces the failure when the recovery attempt times out too (#1805)', async () => {
      (globalThis.fetch as any).mockRejectedValue(
        new DOMException('The request was aborted.', 'AbortError'),
      );

      let caught: unknown;
      try {
        await executeAuthoritativeCombatIntent(
          encounterId,
          { type: 'move', actorId: 'actor-1', x: 1, y: 0 },
          'dm',
          1_700_000_000_000,
          'typed',
        );
      } catch (error) {
        caught = error;
      }

      expect((caught as Error)?.name).toBe('AbortError');
      // One recovery round only: the second timeout surfaces instead of
      // retrying forever while the server keeps executing.
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(mockReportClientFailure).toHaveBeenCalledTimes(1);
      expect(mockToast).toHaveBeenCalledTimes(1);
    });

    it('does not recover a caller cancel (#1805)', async () => {
      const controller = new AbortController();
      controller.abort();
      (globalThis.fetch as any).mockRejectedValueOnce(
        new DOMException('The request was aborted.', 'AbortError'),
      );

      let caught: unknown;
      try {
        await executeAuthoritativeCombatIntent(
          encounterId,
          { type: 'move', actorId: 'actor-1', x: 1, y: 0 },
          'dm',
          1_700_000_000_000,
          'typed',
          controller.signal,
        );
      } catch (error) {
        caught = error;
      }

      expect((caught as Error)?.name).toBe('AbortError');
      // No recovery POST: the caller cancelled, so a same-id re-issue
      // would be work the caller no longer wants. At most the one first
      // attempt reached the wire — the race with the already-aborted
      // signal may or may not have let it through.
      expect((globalThis.fetch as any).mock.calls.length).toBeLessThanOrEqual(1);
    });

    it('should fetch the combat status first if a player intent has no expectedVersion', async () => {
      const intent = { type: 'dash' as const, actorId: 'actor-1', expectedVersion: undefined };

      const statusResponse = {
        ok: true,
        json: async () => ({ encounter: { version: 10 } }),
      };
      const intentResponse = {
        ok: true,
        json: async () => ({ result: 'dash-success-fetched-version' }),
      };

      (globalThis.fetch as any)
        .mockResolvedValueOnce(statusResponse)
        .mockResolvedValueOnce(intentResponse);

      const result = await executeAuthoritativeCombatIntent(encounterId, intent, 'player');

      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(globalThis.fetch).toHaveBeenNthCalledWith(
        1,
        'http://localhost:8888/v1/combat/encounter-123/status',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
        }),
      );
      expect(globalThis.fetch).toHaveBeenNthCalledWith(
        2,
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            intent: { ...intent, expectedVersion: 10 },
            source: 'player',
            dmStartedAt: undefined,
          }),
        }),
      );
      expect(result).toBe('dash-success-fetched-version');
    });

    // The old guard was `'expectedVersion' in intent`, which is false for every object literal
    // that simply omits the field — so no caller ever triggered the status read. Both hooks
    // that build player attacks construct exactly this shape.
    it('should fetch the version for a player attack built without the key at all', async () => {
      const intent = { type: 'attack' as const, actorId: 'actor-1', targetId: 'target-1' };
      (globalThis.fetch as any)
        .mockResolvedValueOnce({ ok: true, json: async () => ({ encounter: { version: 4 } }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ result: 'hit' }) });

      await executeAuthoritativeCombatIntent(encounterId, intent);

      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(globalThis.fetch).toHaveBeenNthCalledWith(
        2,
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: expect.stringContaining('"expectedVersion":4'),
        }),
      );
    });

    // The server dispatch is the authoritative sequencer for DM-sourced intents: it reads the
    // encounter version itself, so the client must not spend a round trip guessing one.
    it('should not read the version for a DM-sourced intent', async () => {
      const intent = { type: 'attack' as const, actorId: 'the-void-maw', targetId: 'the-seeker' };
      (globalThis.fetch as any).mockResolvedValue({ ok: true, json: async () => ({ result: {} }) });

      await executeAuthoritativeCombatIntent(encounterId, intent, 'dm', 12345);

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: JSON.stringify({ intent, source: 'dm', dmStartedAt: 12345 }),
        }),
      );
    });

    it('should fallback to expectedVersion 1 if status response does not contain encounter or version', async () => {
      const intent = { type: 'dash' as const, actorId: 'actor-1', expectedVersion: undefined };

      const statusResponse = {
        ok: true,
        json: async () => ({}), // missing encounter/version
      };
      const intentResponse = {
        ok: true,
        json: async () => ({ result: 'dash-success-fallback-version' }),
      };

      (globalThis.fetch as any)
        .mockResolvedValueOnce(statusResponse)
        .mockResolvedValueOnce(intentResponse);

      const result = await executeAuthoritativeCombatIntent(encounterId, intent);

      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(globalThis.fetch).toHaveBeenNthCalledWith(
        2,
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: JSON.stringify({
            intent: { ...intent, expectedVersion: 1 },
            source: 'player',
            dmStartedAt: undefined,
          }),
        }),
      );
      expect(result).toBe('dash-success-fallback-version');
    });

    it('should throw an error if status check fails when expectedVersion is undefined', async () => {
      const intent = { type: 'dash' as const, actorId: 'actor-1', expectedVersion: undefined };

      const statusResponse = {
        ok: false,
        status: 404,
      };

      (globalThis.fetch as any).mockResolvedValue(statusResponse);

      await expect(executeAuthoritativeCombatIntent(encounterId, intent)).rejects.toThrow(
        'Combat state unavailable (404)',
      );
    });

    it('should throw an error if the intent response is not ok', async () => {
      const intent = { type: 'dash' as const, actorId: 'actor-1', expectedVersion: 3 };

      const intentResponse = {
        ok: false,
        status: 400,
        json: async () => ({ error: 'Invalid actor state' }),
      };

      (globalThis.fetch as any).mockResolvedValue(intentResponse);

      await expect(executeAuthoritativeCombatIntent(encounterId, intent)).rejects.toThrow(
        'Invalid actor state',
      );

      expect(mockReportClientFailure).toHaveBeenCalledWith(
        'combat_intent_failed',
        undefined,
        'encounter=encounter-123; Invalid actor state',
      );
      expect(mockToast).toHaveBeenCalledWith({
        title: 'Combat action failed',
        description: 'The server could not complete that action. Please try again.',
        variant: 'destructive',
      });
    });

    it('should throw a fallback error message if response is not ok and json parsing fails or is empty', async () => {
      const intent = { type: 'dash' as const, actorId: 'actor-1', expectedVersion: 3 };

      const intentResponse = {
        ok: false,
        status: 500,
        json: async () => {
          throw new Error('JSON parse error');
        },
      };

      (globalThis.fetch as any).mockResolvedValue(intentResponse);

      await expect(executeAuthoritativeCombatIntent(encounterId, intent)).rejects.toThrow(
        'Combat action rejected (500)',
      );
    });
  });

  describe('executeStructuredCombatActionWithBoundary', () => {
    it('should handle attack actions correctly', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'attack' as const,
        target_ids: ['target-1'],
        weapon_id: 'weapon-longbow',
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      };

      const mockOutcome = {
        targetNewHp: 15,
        damageType: 'piercing',
        hit: true,
        finalDamage: 8,
        isCritical: false,
      };

      // Mock executeAuthoritativeCombatIntent response
      const intentResponse = {
        ok: true,
        json: async () => ({ result: mockOutcome }),
      };
      (globalThis.fetch as any).mockResolvedValue(intentResponse);

      const { outcomes: result } = await executeStructuredCombatActionWithBoundary(
        encounterId,
        action,
      );

      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: expect.stringContaining('"type":"attack"'),
        }),
      );

      expect(result).toEqual([
        {
          participantId: 'target-1',
          newHp: 15,
          damageType: 'piercing',
          hit: true,
          finalDamage: 8,
          isCritical: false,
        },
      ]);
    });

    it('sends the popup’s dropped die with the kept one (#263 CB-028)', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'attack' as const,
        target_ids: ['target-1'],
        weapon_id: 'weapon-longbow',
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      };

      const intentResponse = {
        ok: true,
        json: async () => ({ result: { hit: true } }),
      };
      (globalThis.fetch as any).mockResolvedValue(intentResponse);

      await executeStructuredCombatActionWithBoundary(encounterId, action, 8, [8, 14], 'dm');

      const body = String((globalThis.fetch as any).mock.calls[0][1].body as string);
      expect(body).toContain('"d20":8');
      expect(body).toContain('"d20Rolls":[8,14]');
    });

    it('omits d20Rolls when the popup rolled a single die (#263)', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'attack' as const,
        target_ids: ['target-1'],
        weapon_id: 'weapon-longbow',
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      };

      const intentResponse = {
        ok: true,
        json: async () => ({ result: { hit: true } }),
      };
      (globalThis.fetch as any).mockResolvedValue(intentResponse);

      await executeStructuredCombatActionWithBoundary(encounterId, action, 8, undefined, 'dm');

      const body = String((globalThis.fetch as any).mock.calls[0][1].body as string);
      expect(body).toContain('"d20":8');
      expect(body).not.toContain('d20Rolls');
    });

    it('should handle spell actions with multiple targets correctly', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'cast_spell' as const,
        target_ids: ['target-1', 'target-2'],
        weapon_id: null,
        spell_id: 'fireball',
        slot_level: 3,
        movement_feet: 0,
      };

      const mockResults = {
        results: [
          { targetNewHp: 5, damageType: 'fire', hit: true, finalDamage: 24, isCritical: false },
          { targetNewHp: 12, damageType: 'fire', hit: false, finalDamage: 12, isCritical: false },
        ],
      };

      const intentResponse = {
        ok: true,
        json: async () => ({ result: mockResults }),
      };
      (globalThis.fetch as any).mockResolvedValue(intentResponse);

      const { outcomes: result } = await executeStructuredCombatActionWithBoundary(
        encounterId,
        action,
      );

      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: expect.stringContaining('"type":"spell"'),
        }),
      );

      expect(result).toEqual([
        {
          participantId: 'target-1',
          newHp: 5,
          damageType: 'fire',
          hit: true,
          finalDamage: 24,
          isCritical: false,
        },
        {
          participantId: 'target-2',
          newHp: 12,
          damageType: 'fire',
          hit: false,
          finalDamage: 12,
          isCritical: false,
        },
      ]);
    });

    it('sends the player attack-popup d20 on a spell intent', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'cast_spell' as const,
        target_ids: ['target-1'],
        weapon_id: null,
        spell_id: 'fire-bolt',
        slot_level: null,
        movement_feet: 0,
      };
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: { results: [] } }),
      });

      await executeStructuredCombatActionWithBoundary(encounterId, action, 17);

      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      expect(body.intent).toEqual(
        expect.objectContaining({
          type: 'spell',
          spellId: 'fire-bolt',
          d20: 17,
        }),
      );
    });

    it('omits d20 on a save-spell payload when the player did not throw one', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'cast_spell' as const,
        target_ids: ['target-1'],
        weapon_id: null,
        spell_id: 'acid-splash',
        slot_level: null,
        movement_feet: 0,
      };
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: { results: [] } }),
      });

      await executeStructuredCombatActionWithBoundary(encounterId, action);

      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      expect(body.intent.type).toBe('spell');
      expect(body.intent).not.toHaveProperty('d20');
    });

    it('should handle dash, dodge, and disengage actions correctly and return empty array', async () => {
      const actions = ['dash', 'dodge', 'disengage'].map((type) => ({
        actor_id: 'actor-1',
        action_type: type as any,
        target_ids: [],
        weapon_id: null,
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      }));

      for (const action of actions) {
        const intentResponse = {
          ok: true,
          json: async () => ({ result: {} }),
        };
        (globalThis.fetch as any).mockResolvedValue(intentResponse);

        const { outcomes: result } = await executeStructuredCombatActionWithBoundary(
          encounterId,
          action,
        );
        expect(result).toEqual([]);
      }
    });

    // #975: a DM-declared Second Wind / Action Surge dispatches to the feature intent
    // (previously the catch-all refused them as "not supported yet"). DM-sourced
    // intents post without a version, like dash — the DM dialect leaves it optional
    // and the server fills it from the encounter.
    it.each(['second_wind', 'action_surge', 'rage'] as const)(
      'dispatches a declared %s to its intent',
      async (type) => {
        const action = {
          actor_id: 'actor-1',
          action_type: type,
          target_ids: [],
          weapon_id: null,
          spell_id: null,
          slot_level: null,
          movement_feet: 0,
        };
        (globalThis.fetch as any).mockResolvedValue({
          ok: true,
          json: async () => ({ result: { applied: true } }),
        });

        const { outcomes } = await executeStructuredCombatActionWithBoundary(encounterId, action);
        expect(outcomes).toEqual([]);
        expect(globalThis.fetch).toHaveBeenCalledWith(
          'http://localhost:8888/v1/combat/encounter-123/intent',
          expect.objectContaining({
            body: expect.stringContaining(`"type":"${type}"`),
          }),
        );
      },
    );

    // #975: the clicked option's call shape, asserted byte for byte against the
    // shared wire fixture the route-schema test parses (the #2286 pattern): the
    // chip calls with source 'dm' and origin 'typed', and the executor posts the
    // intent versionless — the server fills the version for the DM dialect.
    it.each(['second_wind', 'action_surge', 'rage'] as const)(
      'posts exactly the shared fixture body for a clicked %s option',
      async (type) => {
        (globalThis.fetch as any).mockResolvedValue({
          ok: true,
          json: async () => ({ result: { applied: true } }),
        });

        await executeAuthoritativeCombatIntent(
          encounterId,
          { type, actorId: FIGHTER_FEATURE_ACTOR_ID },
          'dm',
          1_700_000_000_000,
          'typed',
        );

        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch).toHaveBeenCalledWith(
          'http://localhost:8888/v1/combat/encounter-123/intent',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify(fighterFeatureChipIntentBody(type)),
          }),
        );
      },
    );

    // #975: the player dialect REQUIRES the version on these intents (the route
    // schema test proves the refusal), so a player-sourced feature intent built
    // without one must fetch it first — the same fill dash gets. No option posts
    // feature intents this way today; this pins the executor's own contract for
    // the types it now versions.
    it.each(['second_wind', 'action_surge'] as const)(
      'fetches the version for a player %s built without one',
      async (type) => {
        const intent = { type, actorId: 'actor-1' };
        (globalThis.fetch as any)
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ encounter: { version: 10 } }),
          })
          .mockResolvedValueOnce({ ok: true, json: async () => ({ result: { applied: true } }) });

        await executeAuthoritativeCombatIntent(encounterId, intent, 'player');

        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
        expect(globalThis.fetch).toHaveBeenNthCalledWith(
          2,
          'http://localhost:8888/v1/combat/encounter-123/intent',
          expect.objectContaining({
            method: 'POST',
            body: expect.stringContaining('"expectedVersion":10'),
          }),
        );
      },
    );

    it('should execute a server-authoritative move action with its planned destination', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'move' as const,
        target_ids: [],
        weapon_id: null,
        spell_id: null,
        slot_level: null,
        movement_feet: 30,
        x: 7,
        y: 0,
      };
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: { success: true, remainingFeet: 0 } }),
      });

      expect(
        (await executeStructuredCombatActionWithBoundary(encounterId, action)).outcomes,
      ).toEqual([]);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: expect.stringContaining('"type":"move"'),
        }),
      );
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: expect.stringContaining('"x":7'),
        }),
      );
    });

    it('posts the shared Use an Object body', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValue(
        Response.json({ result: { engineLine: 'Used an object.' } }),
      );
      await executeStructuredCombatActionWithBoundary(
        encounterId,
        {
          actor_id: COMBAT_OBJECT_ACTOR_ID,
          action_type: 'use_object',
          target_ids: [],
          weapon_id: null,
          spell_id: null,
          slot_level: null,
          movement_feet: 0,
        },
        undefined,
        undefined,
        'typed',
        undefined,
        undefined,
      );
      const [, request] = vi.mocked(globalThis.fetch).mock.calls[0];
      expect(JSON.parse(String(request?.body))).toEqual({
        ...combatObjectIntentBody(COMBAT_OBJECT_ACTOR_ID),
        dmStartedAt: expect.any(Number),
      });
    });

    it('refuses declared action types the engine has no owner for', async () => {
      for (const actionType of ['help', 'ready'] as const) {
        const action = {
          actor_id: 'actor-1',
          action_type: actionType,
          target_ids: [],
          weapon_id: null,
          spell_id: null,
          slot_level: null,
          movement_feet: 0,
        };

        const refusal = await executeStructuredCombatActionWithBoundary(encounterId, action).catch(
          (error: unknown) => error,
        );

        expect(refusal).toBeInstanceOf(CombatIntentRefusedError);
        expect((refusal as CombatIntentRefusedError).message).toBe(
          actionType === 'help' ? HELP_REFUSAL : READY_REFUSAL,
        );
        expect((refusal as CombatIntentRefusedError).details?.reason).toBe(
          ACTION_NOT_SUPPORTED_REASON,
        );
        expect((refusal as CombatIntentRefusedError).details?.intentType).toBe(actionType);
      }
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    // #2606: a declaration the engine cannot execute as-is must refuse, not settle. An
    // attack with no target and a move with no destination used to fall through to the
    // catch-all empty success, which the resolution step settled like an executed action:
    // the turn ended and NPC turns advanced on an action that never ran.
    it('refuses a declared attack that named no target', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'attack' as const,
        target_ids: [],
        weapon_id: 'weapon-longbow',
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      };

      const refusal = await executeStructuredCombatActionWithBoundary(encounterId, action).catch(
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(CombatIntentRefusedError);
      expect((refusal as CombatIntentRefusedError).message).toBe(
        'No target named — pick a target or type who you attack.',
      );
      expect((refusal as CombatIntentRefusedError).details?.reason).toBe(
        ACTION_MISSING_TARGET_REASON,
      );
      expect((refusal as CombatIntentRefusedError).details?.intentType).toBe('attack');
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('refuses a declared move with no destination square', async () => {
      // x/y are optional on the DM's declaration: absent (or only one present) means the
      // DM named no square.
      for (const coords of [{}, { x: 7 }, { y: 0 }] as const) {
        const action = {
          actor_id: 'actor-1',
          action_type: 'move' as const,
          target_ids: [],
          weapon_id: null,
          spell_id: null,
          slot_level: null,
          movement_feet: 30,
          ...coords,
        };

        const refusal = await executeStructuredCombatActionWithBoundary(encounterId, action).catch(
          (error: unknown) => error,
        );

        expect(refusal).toBeInstanceOf(CombatIntentRefusedError);
        expect((refusal as CombatIntentRefusedError).message).toBe(
          'No destination — pick a square on the map.',
        );
        expect((refusal as CombatIntentRefusedError).details?.reason).toBe(
          ACTION_MISSING_DESTINATION_REASON,
        );
        expect((refusal as CombatIntentRefusedError).details?.intentType).toBe('move');
      }
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('routes a DM-declared hide to the check intent with checkKind hide', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'hide' as const,
        target_ids: [],
        weapon_id: null,
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      };
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: { resolvedAs: 'check', success: true } }),
      });

      await executeStructuredCombatActionWithBoundary(encounterId, action);

      // The same check intent the player-initiated Hide posts (#2603): DM-sourced, so no
      // version read — exactly one POST, straight to the intent route.
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: expect.stringContaining('"type":"check"'),
        }),
      );
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://localhost:8888/v1/combat/encounter-123/intent',
        expect.objectContaining({
          body: expect.stringContaining('"checkKind":"hide"'),
        }),
      );
    });

    it('refuses a hide the engine will not route instead of settling it', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'hide' as const,
        target_ids: [],
        weapon_id: null,
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      };
      (globalThis.fetch as any).mockResolvedValue({
        ok: false,
        status: 422,
        json: async () => ({ error: 'nothing to hide behind', details: { reason: 'no_cover' } }),
      });

      const refusal = await executeStructuredCombatActionWithBoundary(encounterId, action).catch(
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(CombatIntentRefusedError);
      // The engine's reason is not actionable here: the player is pointed at the Hide
      // option that owns the die and the popup.
      expect((refusal as CombatIntentRefusedError).message).toBe(
        'Hide needs a Stealth check — use the Hide option.',
      );
      expect((refusal as CombatIntentRefusedError).details?.reason).toBe(
        HIDE_CHECK_UNROUTABLE_REASON,
      );
      expect((refusal as CombatIntentRefusedError).details?.intentType).toBe('hide');
    });

    it('does not translate a non-refusal failure on the hide check route', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'hide' as const,
        target_ids: [],
        weapon_id: null,
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      };
      (globalThis.fetch as any).mockRejectedValue(new TypeError('network down'));

      await expect(executeStructuredCombatActionWithBoundary(encounterId, action)).rejects.toThrow(
        'network down',
      );
    });

    it('refuses an action_type outside the union instead of settling it', async () => {
      // Declared actions arrive as parsed DM JSON: a typo or hallucinated verb reaches
      // the catch-all at runtime. It used to return the empty success, which the
      // resolution step settled like an executed action.
      const action = {
        actor_id: 'actor-1',
        action_type: 'sneak' as unknown as 'attack',
        target_ids: [],
        weapon_id: null,
        spell_id: null,
        slot_level: null,
        movement_feet: 0,
      };

      const refusal = await executeStructuredCombatActionWithBoundary(encounterId, action).catch(
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(CombatIntentRefusedError);
      expect((refusal as CombatIntentRefusedError).message).toBe(
        'That action is not supported yet',
      );
      expect((refusal as CombatIntentRefusedError).details?.reason).toBe(
        ACTION_NOT_SUPPORTED_REASON,
      );
      expect((refusal as CombatIntentRefusedError).details?.intentType).toBe('sneak');
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('should map fallback participantId correctly when results outcome is less than target_ids', async () => {
      const action = {
        actor_id: 'actor-1',
        action_type: 'cast_spell' as const,
        target_ids: ['target-1', 'target-2'],
        weapon_id: null,
        spell_id: 'magic-missile',
        slot_level: 1,
        movement_feet: 0,
      };

      // Suppose API returns fewer result objects than target_ids for some reason (or empty array)
      const mockResults = {
        results: [
          { targetNewHp: 10, damageType: 'force', hit: true, finalDamage: 4, isCritical: false },
        ],
      };

      const intentResponse = {
        ok: true,
        json: async () => ({ result: mockResults }),
      };
      (globalThis.fetch as any).mockResolvedValue(intentResponse);

      const { outcomes: result } = await executeStructuredCombatActionWithBoundary(
        encounterId,
        action,
      );

      expect(result).toEqual([
        {
          participantId: 'target-1',
          newHp: 10,
          damageType: 'force',
          hit: true,
          finalDamage: 4,
          isCritical: false,
        },
      ]);
    });
  });

  describe('a DM-declared player exit needs the player wording (#749)', () => {
    const exitAction = (actionType: 'flee' | 'yield' | 'disengage'): StructuredCombatAction => ({
      actor_id: 'player-1',
      action_type: actionType,
      target_ids: [],
      weapon_id: null,
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
    });
    const intentBody = (): any => JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);

    const run = (
      actionType: 'flee' | 'yield' | 'disengage',
      playerInput?: string,
    ): Promise<StructuredCombatActionExecution> =>
      executeStructuredCombatActionWithBoundary(
        encounterId,
        exitAction(actionType),
        undefined,
        undefined,
        'typed',
        undefined,
        playerInput,
      );

    it.each([
      'I back away slowly, keeping my dagger hand up, edging back toward Kaelen.',
      'I step back.',
      'I edge toward Kaelen.',
    ])('sends the player wording with a DM-declared flee: %s', async (playerInput) => {
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: {} }),
      });

      const execution = await run('flee', playerInput);

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(intentBody().intent).toMatchObject({ type: 'flee', actorId: 'player-1' });
      expect(intentBody().playerInput).toBe(playerInput);
      expect(execution.skipped).toBeUndefined();
    });

    it.each(['flee', 'yield', 'disengage'] as const)(
      'reports skipped when the server refuses a DM-declared %s',
      async (actionType) => {
        (globalThis.fetch as any).mockResolvedValue({
          ok: true,
          json: async () => ({ result: { skipped: 'exit_without_player_wording' } }),
        });

        const execution = await run(actionType, 'I step back.');

        expect(execution).toEqual({ outcomes: [], boundary: null, skipped: true });
      },
    );

    it.each([
      ['flee', 'I flee!'],
      ['flee', 'I run away'],
      ['disengage', 'I disengage and move back'],
    ] as const)('still sends an explicit %s: %s', async (actionType, playerInput) => {
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: {} }),
      });

      const execution = await run(actionType, playerInput);

      expect(execution.skipped).toBeUndefined();
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(intentBody().intent).toMatchObject({ type: actionType, actorId: 'player-1' });
      expect(intentBody().playerInput).toBe(playerInput);
    });

    it('omits playerInput when no player text is supplied (the inline option path)', async () => {
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: {} }),
      });

      const execution = await run('flee', undefined);

      expect(execution.skipped).toBeUndefined();
      expect(intentBody().intent.type).toBe('flee');
      expect(intentBody()).not.toHaveProperty('playerInput');
    });

    it('omits a blank playerInput', async () => {
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ result: {} }),
      });

      await run('flee', '   ');

      expect(intentBody()).not.toHaveProperty('playerInput');
    });
  });

  // #1635 / AGENTS §4: the Cunning Action chip's hook call posts exactly the shared wire body.
  it('asks for Smite after the hit response and posts the chosen slot', async () => {
    const actorId = 'actor-1';
    const targetId = 'target-1';
    const choiceId = 'confirmed-hit';
    const fetcher = vi.mocked(globalThis.fetch);
    fetcher.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ result: { smiteChoice: { id: choiceId, slotLevels: [1, 2] } } }),
    } as Response);
    fetcher.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ result: { hit: true, finalDamage: 12 } }),
    } as Response);
    const dmStartedAt = 1_700_000_000_000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(dmStartedAt);
    const prompt = vi.spyOn(window, 'prompt').mockImplementation(() => {
      expect(fetcher).toHaveBeenCalledTimes(1);
      return '2';
    });
    try {
      await executeStructuredCombatActionWithBoundary(
        encounterId,
        {
          actor_id: actorId,
          action_type: 'attack',
          target_ids: [targetId],
          weapon_id: null,
          spell_id: null,
          slot_level: null,
          movement_feet: 0,
        },
        19,
        undefined,
        'action_bar',
      );
      expect(prompt).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
        postHitSmiteBody(postHitSmiteAttack(actorId, targetId, 19), dmStartedAt),
        postHitSmiteBody(postHitSmiteDecision(actorId, targetId, choiceId, 2), dmStartedAt),
      ]);
    } finally {
      now.mockRestore();
      prompt.mockRestore();
    }
  });

  describe('cunning action wire body (#1635)', () => {
    it.each(['dash', 'disengage', 'hide'] as const)(
      'posts the %s chip body the server route test pins',
      async (mode) => {
        const dmStartedAt = 1_700_000_000_000;
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(dmStartedAt);
        (globalThis.fetch as any).mockResolvedValue({
          ok: true,
          json: async () => ({ result: {} }),
        });
        try {
          // The same arguments use-combat-legal-actions.ts passes for a cunning_action chip.
          await executeAuthoritativeCombatIntent(
            encounterId,
            { type: 'cunning_action', actorId: CUNNING_ACTOR_ID, mode },
            'dm',
            Date.now(),
            'typed',
          );
          const [url, init] = (globalThis.fetch as any).mock.calls[0];
          expect(String(url).endsWith(`/v1/combat/${encounterId}/intent`)).toBe(true);
          expect(JSON.parse(init.body)).toEqual(cunningActionIntentBody(mode));
        } finally {
          nowSpy.mockRestore();
        }
      },
    );
  });
});
