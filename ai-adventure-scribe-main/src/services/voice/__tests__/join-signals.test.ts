import { afterEach, describe, expect, it } from 'vitest';

import { joinSignals } from '../join-signals';

const any = AbortSignal.any;

describe('joinSignals', () => {
  afterEach(() => {
    AbortSignal.any = any;
  });

  describe.each(['with', 'without'])('%s AbortSignal.any (#1941)', (mode) => {
    const setup = () => {
      if (mode === 'without') Reflect.deleteProperty(AbortSignal, 'any');
      const [first, second] = [new AbortController(), new AbortController()];
      return { first, second };
    };

    it('stops when either one stops, with its reason', () => {
      for (const which of ['first', 'second'] as const) {
        const pair = setup();
        const joined = joinSignals(pair.first.signal, pair.second.signal);
        expect(joined.aborted).toBe(false);
        pair[which].abort('stop');
        expect(joined.aborted).toBe(true);
        expect(joined.reason).toBe('stop');
      }
    });

    it('is stopped at once when one was stopped before', () => {
      const { first, second } = setup();
      first.abort();
      expect(joinSignals(first.signal, second.signal).aborted).toBe(true);
    });

    it('takes the second one alone', () => {
      const { second } = setup();
      expect(joinSignals(undefined, second.signal)).toBe(second.signal);
    });
  });
});
