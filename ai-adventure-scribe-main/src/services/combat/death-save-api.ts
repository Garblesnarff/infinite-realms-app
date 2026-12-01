import type { EngineResultCard } from '@/services/combat/engine-result-card';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';

export interface DeathSaveResponse {
  roll: number;
  successes: number;
  failures: number;
  vitalState: string;
  currentHitPoints: number;
  maxHitPoints: number;
  terminal: boolean;
  hours: number | null;
  engineLines: string[];
  engineCards: EngineResultCard[];
}

export class DeathSaveRejectedError extends Error {
  readonly status: number;
  readonly inCombat: boolean | null;
  readonly vitalState: string | null;
  readonly currentHitPoints: number | null;

  constructor(
    message: string,
    status: number,
    fields: {
      inCombat?: boolean | null;
      vitalState?: string | null;
      currentHitPoints?: number | null;
    } = {},
  ) {
    super(message);
    this.name = 'DeathSaveRejectedError';
    this.status = status;
    this.inCombat = fields.inCombat ?? null;
    this.vitalState = fields.vitalState ?? null;
    this.currentHitPoints = fields.currentHitPoints ?? null;
  }
}

export async function submitDeathSave(sessionId: string): Promise<DeathSaveResponse> {
  const response = await fetchWithAuth(`/v1/sessions/${encodeURIComponent(sessionId)}/death-save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
      inCombat?: boolean;
      vitalState?: string;
      currentHitPoints?: number;
    } | null;
    if (response.status === 409) {
      throw new DeathSaveRejectedError(
        body?.error || `Death save failed with status ${response.status}`,
        response.status,
        {
          inCombat: body?.inCombat ?? null,
          vitalState: body?.vitalState ?? null,
          currentHitPoints: body?.currentHitPoints ?? null,
        },
      );
    }
    throw new Error(body?.error || `Death save failed with status ${response.status}`);
  }
  return (await response.json()) as DeathSaveResponse;
}
