import { fetchWithAuth } from '@/infrastructure/api/rest-client';

/** Library row joined onto a granted feature (`class_features_library`). */
export interface CharacterFeatureRow {
  id: string;
  characterId: string;
  featureId: string;
  usesRemaining: number | null;
  isActive: boolean;
  acquiredAtLevel: number;
  createdAt: string;
  feature?: {
    id: string;
    className: string;
    subclassName: string | null;
    featureName: string;
    levelAcquired: number;
    description: string;
    mechanicalEffects: string | null;
    usageType: string | null;
    usesPerRest: string | null;
    usesCount: number | null;
    createdAt: string;
  };
}

/** Response of `GET /v1/class-features/characters/:id/features`. */
export interface CharacterClassFeaturesResponse {
  features: CharacterFeatureRow[];
  usesRemaining: Record<string, number>;
  /** #2261: the counts the sheet shows, by sheet key (`rage`, `ki`, `lay_on_hands`...). */
  counts?: Record<string, { currentUses: number; maxUses: number }>;
  /** #2261: why Arcane or Natural Recovery cannot be used now, or null. Only for its owners. */
  slotRecoveryBlocked?: string | null;
  /** #2261: what the player picked inside a feature, by feature name: Hunter's Prey, Colossus Slayer. */
  picks?: Record<string, string[]>;
}

export async function getCharacterClassFeatures(
  characterId: string,
): Promise<CharacterClassFeaturesResponse> {
  const response = await fetchWithAuth(
    `/v1/class-features/characters/${encodeURIComponent(characterId)}/features`,
    { retryBudgetMs: 0 },
  );

  if (!response.ok) {
    throw new Error(`Class features request failed with status ${response.status}`);
  }

  return (await response.json()) as CharacterClassFeaturesResponse;
}

/**
 * The chosen subclass row (`GET .../subclass/:className`). 404 is "no row",
 * not a failure. One attempt: this read must not hold the sheet behind retries.
 */
export async function getCharacterSubclass(
  characterId: string,
  className: string,
): Promise<string | null> {
  const response = await fetchWithAuth(
    `/v1/class-features/characters/${encodeURIComponent(characterId)}/subclass/${encodeURIComponent(className)}`,
    { retryBudgetMs: 0 },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Subclass request failed with status ${response.status}`);
  }
  const body = (await response.json()) as { subclass?: { subclassName?: unknown } };
  const name = body.subclass?.subclassName;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

/** The body `POST .../features/:featureId/use` takes (#1233: `slotLevel` / `option`). */
export interface UseCharacterFeatureBody {
  context?: string;
  sessionId?: string;
  slotLevel?: number;
  option?: string;
}

/** Response of `POST .../features/:featureId/use`. */
export interface UseCharacterFeatureResponse {
  success: boolean;
  usesRemaining: number;
  effect: string;
  message: string;
}

/**
 * Spend a class feature through the use route. The variable-cost picker
 * (VariableSpendPanel, Features tab) sends the slot level or option through this
 * sender (#1233). The fixed-cost sheet and ActionBar paths do not call it yet.
 *
 * Named `spend*`, not `use*`: a `use`-prefixed function reads as a React Hook to the
 * linter, and this one is called from event handlers.
 */
export async function spendCharacterFeature(
  characterId: string,
  featureId: string,
  body: UseCharacterFeatureBody,
): Promise<UseCharacterFeatureResponse> {
  const response = await fetchWithAuth(
    `/v1/class-features/characters/${encodeURIComponent(characterId)}/features/${encodeURIComponent(featureId)}/use`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      retryBudgetMs: 0,
    },
  );

  if (!response.ok) {
    // #1233: the route answers a refusal with a message (no slot left, a missing
    // slot level). Show that message; fall back to the status when there is none.
    let message: string | undefined;
    try {
      const refusal = (await response.json()) as { message?: unknown };
      if (typeof refusal.message === 'string' && refusal.message.trim()) {
        message = refusal.message.trim();
      }
    } catch {
      message = undefined;
    }
    throw new Error(message ?? `Class feature use failed with status ${response.status}`);
  }

  return (await response.json()) as UseCharacterFeatureResponse;
}
