import { logger } from '../../lib/logger.js';

/** The storage bucket that holds handout art. The client builds the public URL from the same name. */
const HANDOUT_IMAGE_BUCKET = 'campaign-images';

/** Names of the objects directly inside one storage folder. */
export type ListHandoutFolder = (folder: string) => Promise<string[]>;

export const listHandoutFolderFromStorage: ListHandoutFolder = async (folder) => {
  // Loaded on first use: `lib/supabase.ts` reads its credentials at import time, and the routes
  // that import this module are mounted in tests that have none.
  const { supabaseService } = await import('../../lib/supabase.js');
  const { data, error } = await supabaseService.storage
    .from(HANDOUT_IMAGE_BUCKET)
    .list(folder, { limit: 1000 });
  if (error) throw error;
  return (data ?? []).map((object) => object.name);
};

const FOLDER_TTL_MS = 60_000;
/** A listing that takes longer reads as a failure: this runs on the DM-turn path. */
const LIST_TIMEOUT_MS = 1_500;

const withinBound = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`storage listing took longer than ${ms} ms`)),
      ms,
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/**
 * #2069: which stored handout `asset_path` values have an object in storage.
 *
 * The client asks for the PNG of every delivered authored handout, and 145 of 167 authored
 * handout images were never made, so each of those was a 4xx request and a broken image. The
 * server answers once, when it hands the entry over, and the client asks only for the files
 * that exist. One storage listing covers a whole campaign folder, so a journal of any size costs
 * one call per folder; the result is kept for a minute, so opening the Journal repeatedly costs
 * none.
 *
 * A listing that fails, or takes longer than `timeoutMs`, is never kept and never throws: its paths
 * read as "no image", so the card shows text instead of risking a request for a file that may not
 * be there, and a hung storage call cannot hold up the DM turn that delivers the handout.
 */
export function createHandoutImageIndex(
  list: ListHandoutFolder = listHandoutFolderFromStorage,
  {
    ttlMs = FOLDER_TTL_MS,
    timeoutMs = LIST_TIMEOUT_MS,
    now = Date.now,
  }: { ttlMs?: number; timeoutMs?: number; now?: () => number } = {},
) {
  const folders = new Map<string, { names: Promise<Set<string>>; at: number }>();

  const namesIn = (folder: string): Promise<Set<string>> => {
    const cached = folders.get(folder);
    if (cached && now() - cached.at < ttlMs) return cached.names;
    const names = withinBound(list(folder), timeoutMs).then((found) => new Set(found));
    folders.set(folder, { names, at: now() });
    names.catch((error) => {
      // Not kept: the next read asks storage again.
      if (folders.get(folder)?.names === names) folders.delete(folder);
      logger.warn({
        msg: 'HANDOUT_IMAGE_LIST_FAILED',
        folder,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return names;
  };

  return async (assetPaths: ReadonlyArray<string | null>): Promise<Set<string>> => {
    const present = new Set<string>();
    const wanted = new Map<string, Set<string>>();
    for (const assetPath of assetPaths) {
      const slash = assetPath ? assetPath.lastIndexOf('/') : -1;
      if (!assetPath || slash < 1) continue;
      const folder = assetPath.slice(0, slash);
      wanted.set(folder, (wanted.get(folder) ?? new Set()).add(assetPath.slice(slash + 1)));
    }
    await Promise.all(
      [...wanted].map(async ([folder, files]) => {
        const names = await namesIn(folder).catch(() => new Set<string>());
        for (const file of files) if (names.has(file)) present.add(`${folder}/${file}`);
      }),
    );
    return present;
  };
}

export type HandoutImageIndex = ReturnType<typeof createHandoutImageIndex>;
