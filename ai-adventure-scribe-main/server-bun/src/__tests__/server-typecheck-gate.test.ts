// #947: server-typecheck-gate.sh used to run the CLI gate only after the server check passed,
// so a server failure hid the CLI diagnostics until the next run. Each case runs a copy of both
// real gate scripts against a fake `bun` that prints canned tsc output, and checks that both
// gates report in the same run and the exit code fails when either fails. Allowlist rules stay
// as strict as before.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'bun:test';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const serverScriptSrc = path.join(repoRoot, 'scripts', 'server-typecheck-gate.sh');
const cliScriptSrc = path.join(repoRoot, 'scripts', 'cli-typecheck-gate.sh');

const tempDirs: string[] = [];

function makeTmp(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-947-'));
  tempDirs.push(tmp);
  const app = path.join(tmp, 'app');
  fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(app, 'server-bun'), { recursive: true });
  fs.mkdirSync(path.join(app, 'cli'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });

  fs.copyFileSync(serverScriptSrc, path.join(app, 'scripts', 'server-typecheck-gate.sh'));
  fs.copyFileSync(cliScriptSrc, path.join(app, 'scripts', 'cli-typecheck-gate.sh'));
  fs.writeFileSync(path.join(app, 'server-bun', 'tsconfig.typecheck.json'), '{}');
  fs.writeFileSync(path.join(app, 'cli', 'tsconfig.json'), '{}');
  fs.writeFileSync(path.join(app, 'server-bun', 'typecheck-known-errors.txt'), '');
  fs.writeFileSync(path.join(app, 'cli', 'typecheck-known-errors.txt'), '');

  const bunPath = path.join(tmp, 'bin', 'bun');
  fs.writeFileSync(
    bunPath,
    `#!/usr/bin/env bash
cfg=""
for a in "$@"; do
  case "$a" in *tsconfig*) cfg="$a";; esac
done
if [[ "$cfg" == *"typecheck.json"* ]]; then
  out="$TEST_TMP/server.out"; code="$TEST_TMP/server.code"
else
  out="$TEST_TMP/cli.out"; code="$TEST_TMP/cli.code"
fi
if [[ -f "$out" ]]; then cat "$out"; fi
exit "$(cat "$code" 2>/dev/null || echo 0)"
`,
  );
  fs.chmodSync(bunPath, 0o755);
  return tmp;
}

function runGate(
  tmp: string,
  opts: {
    serverOut?: string;
    serverCode?: string;
    cliOut?: string;
    cliCode?: string;
    serverAllowlist?: string;
    cliAllowlist?: string;
  } = {},
): { stdout: string; stderr: string; output: string; exitCode: number } {
  const o = {
    serverOut: '',
    serverCode: '0',
    cliOut: '',
    cliCode: '0',
    serverAllowlist: '',
    cliAllowlist: '',
    ...opts,
  };
  fs.writeFileSync(path.join(tmp, 'server.out'), o.serverOut);
  fs.writeFileSync(path.join(tmp, 'server.code'), o.serverCode);
  fs.writeFileSync(path.join(tmp, 'cli.out'), o.cliOut);
  fs.writeFileSync(path.join(tmp, 'cli.code'), o.cliCode);
  fs.writeFileSync(
    path.join(tmp, 'app', 'server-bun', 'typecheck-known-errors.txt'),
    o.serverAllowlist,
  );
  fs.writeFileSync(path.join(tmp, 'app', 'cli', 'typecheck-known-errors.txt'), o.cliAllowlist);

  const gate = path.join(tmp, 'app', 'scripts', 'server-typecheck-gate.sh');
  const proc = Bun.spawnSync(['bash', gate], {
    env: { ...process.env, PATH: `${path.join(tmp, 'bin')}:${process.env.PATH}`, TEST_TMP: tmp },
  });
  const stdout = new TextDecoder().decode(proc.stdout);
  const stderr = new TextDecoder().decode(proc.stderr);
  return { stdout, stderr, output: stdout + stderr, exitCode: proc.exitCode ?? 0 };
}

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop();
    if (!d) break;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('server-typecheck-gate.sh (#947)', () => {
  it('both pass', () => {
    const tmp = makeTmp();
    const r = runGate(tmp);
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain('server-typecheck: PASS');
    expect(r.output).toContain('cli-typecheck: PASS');
    expect(r.output).toContain('typecheck-gates: server PASS, cli PASS');
  });

  it('server fails, cli passes', () => {
    const tmp = makeTmp();
    const r = runGate(tmp, {
      serverOut: "src/foo.ts(1,2): error TS2322: Type 'x' is not assignable to type 'y'.\n",
      serverCode: '1',
    });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('server-typecheck: FAIL');
    expect(r.output).toContain('FAIL: tsc errors in non-quarantined files:');
    expect(r.output).toContain('src/foo.ts');
    expect(r.output).toContain('cli-typecheck: PASS');
    expect(r.output).toContain('typecheck-gates: server FAIL, cli PASS');
  });

  it('cli fails, server passes', () => {
    const tmp = makeTmp();
    const r = runGate(tmp, {
      cliOut: "cli/foo.ts(1,2): error TS2322: Type 'x' is not assignable to type 'y'.\n",
      cliCode: '1',
    });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('server-typecheck: PASS');
    expect(r.output).toContain('cli/foo.ts');
    expect(r.output).toContain('typecheck-gates: server PASS, cli FAIL');
  });

  it('both fail', () => {
    const tmp = makeTmp();
    const r = runGate(tmp, {
      serverOut: "src/foo.ts(1,2): error TS2322: Type 'x' is not assignable to type 'y'.\n",
      serverCode: '1',
      cliOut: "cli/foo.ts(1,2): error TS2322: Type 'x' is not assignable to type 'y'.\n",
      cliCode: '1',
    });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('FAIL: tsc errors in non-quarantined files:');
    expect(r.output).toContain('cli/foo.ts');
    expect(r.output).toContain('typecheck-gates: server FAIL, cli FAIL');
  });

  it('quarantine count change stays strict', () => {
    const tmp = makeTmp();
    const r = runGate(tmp, {
      serverOut: "src/foo.ts(1,2): error TS2322: Type 'x' is not assignable to type 'y'.\n",
      serverCode: '1',
      serverAllowlist: 'src/foo.ts : 2\n',
    });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('FAIL: quarantined file error count changed:');
    expect(r.output).toContain('cli-typecheck: PASS');
    expect(r.output).toContain('typecheck-gates: server FAIL, cli PASS');
  });

  it('malformed server allowlist entry', () => {
    const tmp = makeTmp();
    const r = runGate(tmp, {
      serverAllowlist: 'src/foo.ts : 0\n',
    });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain(
      "FAIL: malformed allowlist entry (expected '<path> : <positive count>'): src/foo.ts : 0",
    );
    expect(r.output).toContain('cli-typecheck: PASS');
    expect(r.output).toContain('typecheck-gates: server FAIL, cli PASS');
  });
});
