/**
 * User Plan Cache
 *
 * In-memory TTL cache for user subscription plans to reduce redundant
 * database lookups on every authenticated request.
 *
 * ⚡ Bolt: This eliminates 1 query per request for both tRPC and REST.
 */

interface CacheEntry {
  plan: string;
  expiresAt: number;
}

export class UserPlanCache {
  private static cache = new Map<string, CacheEntry>();
  /** Bumped on delete so a lookup that started earlier cannot write the old plan back. */
  private static generation = new Map<string, number>();
  private static readonly TTL_MS = 5 * 60 * 1000; // 5 minutes
  private static readonly MAX_ENTRIES = 1000;

  /**
   * Get a cached plan for a user
   */
  static get(userId: string): string | null {
    const entry = this.cache.get(userId);
    if (!entry) return null;

    // Check if expired
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(userId);
      return null;
    }

    return entry.plan;
  }

  /**
   * Set a cached plan for a user
   */
  static set(userId: string, plan: string): void {
    // Capacity management: if cache is full, clear it to prevent memory leaks.
    // That clear does not bump generations. A generation only moves on delete.
    if (this.cache.size >= this.MAX_ENTRIES) {
      this.cache.clear();
    }

    this.cache.set(userId, {
      plan,
      expiresAt: Date.now() + this.TTL_MS,
    });
  }

  /** Generation observed at the start of a plan lookup. */
  static readGeneration(userId: string): number {
    return this.generation.get(userId) ?? 0;
  }

  /**
   * Cache a plan only when no delete has happened since `generation` was read.
   * A webhook delete between the read and this write leaves the cache empty.
   */
  static setIfCurrent(userId: string, plan: string, generation: number): void {
    if ((this.generation.get(userId) ?? 0) !== generation) return;
    this.set(userId, plan);
  }

  /**
   * Invalidate cache for a user
   */
  static delete(userId: string): void {
    this.cache.delete(userId);
    this.generation.set(userId, (this.generation.get(userId) ?? 0) + 1);
  }

  /**
   * Clear all entries (mostly for testing)
   */
  static clear(): void {
    this.cache.clear();
    this.generation.clear();
  }
}
