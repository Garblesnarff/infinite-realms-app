/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/ai-service', () => ({
  AIService: {
    chatWithDM: vi.fn(),
  },
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const { chatWithDMLoggingPayloadSize } = await import('../narration-payload-size');
const { AIService } = await import('@/services/ai-service');
const { default: logger } = await import('@/lib/logger');

const RESULT = { text: 'ok', narrationSegments: [] };

describe('chatWithDMLoggingPayloadSize', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (AIService.chatWithDM as any).mockResolvedValue(RESULT);
  });

  it('passes the identical params object through and returns chatWithDM result', async () => {
    const params = { message: 'hello', context: { sessionId: 's-1' } } as any;
    const result = await chatWithDMLoggingPayloadSize(params);
    expect((AIService.chatWithDM as any).mock.calls[0][0]).toBe(params);
    expect(result).toBe(RESULT);
  });

  it('logs requestBytes equal to Buffer.byteLength for multibyte messages', async () => {
    const message = '⚙️ Engine and é';
    const params = { message, context: { sessionId: 's-2' } } as any;
    await chatWithDMLoggingPayloadSize(params);
    expect(logger.info as any).toHaveBeenCalledWith(
      'COMBAT_NARRATION_PAYLOAD_BYTES',
      expect.objectContaining({ requestBytes: Buffer.byteLength(message) }),
    );
  });

  it('logs info under budget', async () => {
    const params = { message: 'short', context: { sessionId: 's-3' } } as any;
    await chatWithDMLoggingPayloadSize(params);
    expect(logger.info as any).toHaveBeenCalled();
    expect(logger.warn as any).not.toHaveBeenCalled();
  });

  it('logs warn over budget with overBudget true', async () => {
    const message = 'a'.repeat(13_000);
    const params = { message, context: { sessionId: 's-4' } } as any;
    await chatWithDMLoggingPayloadSize(params);
    expect(logger.warn as any).toHaveBeenCalledWith(
      'COMBAT_NARRATION_PAYLOAD_BYTES',
      expect.objectContaining({ overBudget: true }),
    );
  });

  it('log metadata contains no part of the message', async () => {
    const marker = 'DISTINCTIVE_MARKER_98765';
    const message = `hello ${marker} world`;
    const params = { message, context: { sessionId: 's-5' } } as any;
    await chatWithDMLoggingPayloadSize(params);
    const args = JSON.stringify((logger.info as any).mock.calls);
    expect(args).not.toContain(marker);
  });

  it('gateRetry true when narrationViolation is set', async () => {
    const params = {
      message: 'short',
      context: { sessionId: 's-6' },
      narrationViolation: 'violated',
    } as any;
    await chatWithDMLoggingPayloadSize(params);
    expect(logger.info as any).toHaveBeenCalledWith(
      'COMBAT_NARRATION_PAYLOAD_BYTES',
      expect.objectContaining({ gateRetry: true }),
    );
  });
});
