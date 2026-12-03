import { describe, expect, it } from 'bun:test';

const credentials = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  SUPABASE_SERVICE_KEY: 'test-legacy-key',
};

function runSupabaseImport(
  script: string,
  env: Record<string, string | undefined> = credentials,
): Pick<ReturnType<typeof Bun.spawnSync>, 'exitCode' | 'stdout' | 'stderr'> {
  return Bun.spawnSync({
    cmd: [process.execPath, '--no-env-file', '-e', script],
    cwd: import.meta.dir,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

describe('Supabase server credentials', () => {
  it.each([
    [
      'the canonical key',
      credentials.SUPABASE_SERVICE_ROLE_KEY,
      credentials.SUPABASE_SERVICE_ROLE_KEY,
    ],
    ['the legacy alias', undefined, credentials.SUPABASE_SERVICE_KEY],
  ] as const)(
    'uses %s only for the explicit service client',
    (_label, canonical, expectedService) => {
      const result = runSupabaseImport(
        `
        globalThis.fetch = async (_url, options) => {
          console.log(new Headers(options.headers).get('apikey'));
          return Response.json([]);
        };
        const { supabase, supabaseService } = await import('../supabase.ts');
        await supabase.from('example').select();
        await supabaseService.from('example').select();
      `,
        { ...credentials, SUPABASE_SERVICE_ROLE_KEY: canonical },
      );

      expect(result.stderr?.toString()).toBe('');
      expect(result.exitCode).toBe(0);
      expect(result.stdout?.toString().trim().split('\n')).toEqual([
        credentials.SUPABASE_ANON_KEY,
        expectedService,
      ]);
    },
  );

  it.each(['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] as const)(
    'fails to initialize when %s is missing',
    (missing) => {
      const result = runSupabaseImport(
        `try {
          await import('../supabase.ts');
        } catch (error) {
          console.error(error.message);
          process.exit(1);
        }`,
        {
          ...credentials,
          SUPABASE_SERVICE_KEY:
            missing === 'SUPABASE_SERVICE_ROLE_KEY' ? undefined : credentials.SUPABASE_SERVICE_KEY,
          [missing]: undefined,
        },
      );

      expect(result.exitCode).toBe(1);
      expect(result.stderr?.toString().trim()).toBe(
        `Missing required environment variables: ${missing}`,
      );
    },
  );
});
