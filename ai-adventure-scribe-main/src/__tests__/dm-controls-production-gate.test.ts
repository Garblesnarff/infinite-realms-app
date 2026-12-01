import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

const SRC_ROOT = join(process.cwd(), 'src');
const SHEET = 'features/game-session/components/game/game-content/GameCombatSheet.tsx';

function listProductionSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'test' || name === 'tests') continue;
      out.push(...listProductionSourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(name)) continue;
    if (/\.test\.|\.spec\./.test(name)) continue;
    out.push(full);
  }
  return out;
}

describe('combat tracker mounting', () => {
  const files = listProductionSourceFiles(SRC_ROOT).map((f) =>
    relative(SRC_ROOT, f).split('\\').join('/'),
  );

  it('GameCombatSheet is the only production file that mounts CombatInterface', () => {
    const mounts = files.filter((rel) =>
      /<CombatInterface[\s>]/.test(readFileSync(join(SRC_ROOT, rel), 'utf8')),
    );
    expect(mounts).toEqual([SHEET]);
  });
});
