/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { KokoroProvider } from '../kokoro-provider';
import { VoiceAudioService } from '../voice-audio-service';
import {
  dismissAiVoiceNotice,
  reloadVoiceModeStatus,
  setNarrationAccountPlan,
} from '../voice-mode-store';

import logger from '@/lib/logger';

// Mock logger
vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer jwt' })),
}));

// No worker, no model download: the Standard voice is a stub (#1923 falls back to it).
vi.mock('../kokoro-provider', () => ({
  resolveStandardEngine: vi.fn(async () => 'kokoro'),
  prepareStandardVoice: vi.fn(),
  KokoroProvider: {
    id: 'kokoro',
    resolveVoiceId: vi.fn(() => 'kokoro-voice'),
    generateAudio: vi.fn(async () => ({
      audioBlob: new Blob(['wav'], { type: 'audio/wav' }),
      audioUrl: 'blob:kokoro',
    })),
  },
}));

// Mock URL.createObjectURL
if (typeof window !== 'undefined') {
  global.URL.createObjectURL = vi.fn(() => 'blob:http://localhost:3000/mock-url');
}

describe('VoiceAudioService', () => {
  const mockSegment: any = {
    voiceId: 'voice-1',
    text: 'Hello world',
    character: 'Narrator',
    voiceSettings: { stability: 0.5, similarity_boost: 0.75 },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setNarrationAccountPlan('pro');
    reloadVoiceModeStatus();
    VoiceAudioService.clearAudioCache();
    dismissAiVoiceNotice(); // the player accepted the AI-voice notice earlier
    vi.useFakeTimers();

    // Ensure fetch is mocked
    global.fetch = vi.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('generateAudio', () => {
    it('should generate new audio successfully and cache it', async () => {
      const mockArrayBuffer = new ArrayBuffer(8);
      const mockResponse = {
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValue(mockArrayBuffer),
      };
      (global.fetch as any).mockResolvedValue(mockResponse);

      const result = await VoiceAudioService.generateAudio(mockSegment);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(mockSegment.voiceId),
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'Bearer jwt',
          }),
        }),
      );
      expect(global.fetch).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({ 'xi-api-key': expect.anything() }),
        }),
      );
      expect(result.audioBlob).toBeDefined();
      expect(result.audioUrl).toBe('blob:http://localhost:3000/mock-url');
      expect(result.isGenerating).toBe(false);

      const stats = VoiceAudioService.getAudioCacheStats();
      expect(stats.size).toBe(1);
    });

    it('should return cached audio if available', async () => {
      const mockArrayBuffer = new ArrayBuffer(8);
      const mockResponse = {
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValue(mockArrayBuffer),
      };
      (global.fetch as any).mockResolvedValue(mockResponse);

      // First call to populate cache
      await VoiceAudioService.generateAudio(mockSegment);
      expect(global.fetch).toHaveBeenCalledTimes(1);

      // Second call should hit cache
      const result = await VoiceAudioService.generateAudio(mockSegment);
      expect(global.fetch).toHaveBeenCalledTimes(1); // Still 1
      expect(result.audioBlob).toBeDefined();
      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('Using cached audio for Narrator'),
      );
    });

    it('should send each segment voice ID to its own proxy URL', async () => {
      (global.fetch as any).mockResolvedValue({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      });

      await VoiceAudioService.generateAudio({
        ...mockSegment,
        voiceId: 'narrator-id',
        text: 'Same text',
      });
      await VoiceAudioService.generateAudio({
        ...mockSegment,
        voiceId: 'guard-id',
        text: 'Same text',
      });

      const requestedUrls = (global.fetch as any).mock.calls.map(([url]: [string]) => url);
      expect(requestedUrls[0]).toContain('/v1/ai-proxy/voice/narrator-id');
      expect(requestedUrls[1]).toContain('/v1/ai-proxy/voice/guard-id');
    });

    it('plays a premium 4xx on the Standard voice for that segment (#1923)', async () => {
      (global.fetch as any).mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
      });

      const result = await VoiceAudioService.generateAudio(mockSegment);

      expect(result.error).toBeUndefined();
      expect(result.provider).toBe('kokoro');
      expect(result.audioUrl).toBe('blob:kokoro');
    });

    it('surfaces the error when the premium call and the Standard voice both fail', async () => {
      (global.fetch as any).mockRejectedValue(new Error('Network failure'));
      vi.mocked(KokoroProvider.generateAudio).mockRejectedValueOnce(new Error('Kokoro boom'));

      const result = await VoiceAudioService.generateAudio(mockSegment);

      expect(result.error).toBe('Kokoro boom');
      expect(result.isGenerating).toBe(false);
      expect(logger.error).toHaveBeenCalled();
    });

    it('forwards the abort signal to fetch', async () => {
      const controller = new AbortController();
      (global.fetch as any).mockResolvedValue({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
      });

      await VoiceAudioService.generateAudio(mockSegment, controller.signal);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(mockSegment.voiceId),
        expect.objectContaining({ signal: controller.signal }),
      );
    });
  });

  describe('Cache Management', () => {
    it('should manage cache size by removing oldest entries', async () => {
      // Mock fetch to always succeed
      (global.fetch as any).mockResolvedValue({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
      });

      // Fill cache to MAX_SIZE (50)
      // We need unique voiceId + text combinations for unique cache keys
      for (let i = 0; i < 50; i++) {
        await VoiceAudioService.generateAudio({ ...mockSegment, text: `text ${i}` });
        vi.advanceTimersByTime(1000); // Ensure different timestamps
      }

      expect(VoiceAudioService.getAudioCacheStats().size).toBe(50);

      // Add one more to trigger manageCacheSize
      await VoiceAudioService.generateAudio({ ...mockSegment, text: 'one more' });

      // manageCacheSize removes 10 oldest when size > 50
      // Current size: 50
      // Step 1: add 'one more' -> size becomes 51
      // Step 2: manageCacheSize triggers -> removes 10 oldest -> size becomes 41
      expect(VoiceAudioService.getAudioCacheStats().size).toBe(41);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Cleaned up 10 old audio cache entries'),
      );
    });

    it('should clean expired cache entries', async () => {
      (global.fetch as any).mockResolvedValue({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
      });

      await VoiceAudioService.generateAudio(mockSegment);
      expect(VoiceAudioService.getAudioCacheStats().size).toBe(1);

      // Advance time past CACHE_MAX_AGE (1 hour)
      vi.advanceTimersByTime(1000 * 60 * 60 + 1);

      // Next call to generateAudio triggers cleanExpiredCache
      await VoiceAudioService.generateAudio({ ...mockSegment, text: 'new text' });

      // The old entry should be gone, only the new one remains
      expect(VoiceAudioService.getAudioCacheStats().size).toBe(1);
      const stats = VoiceAudioService.getAudioCacheStats();
      // The old key shouldn't be there
      expect(stats.keys).not.toContain(expect.stringContaining('Hello world'));
    });
  });

  describe('Utility Methods', () => {
    it('should clear cache', async () => {
      (global.fetch as any).mockResolvedValue({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
      });

      await VoiceAudioService.generateAudio(mockSegment);
      expect(VoiceAudioService.getAudioCacheStats().size).toBe(1);

      VoiceAudioService.clearAudioCache();
      expect(VoiceAudioService.getAudioCacheStats().size).toBe(0);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Cleared 1 cached audio segments'),
      );
    });

    it('should return cache stats', () => {
      const stats = VoiceAudioService.getAudioCacheStats();
      expect(stats).toHaveProperty('size');
      expect(stats).toHaveProperty('keys');
    });
  });
});
