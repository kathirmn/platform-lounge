import { describe, expect, it } from 'vitest';
import {
  isSafeDirectVideoUrl,
  parseClientSignalingMessage,
  parseWatchMessage,
  parseYouTubeVideoId,
} from './index.js';

describe('Watch Together protocol & URL validation', () => {
  it('parses valid YouTube watch, youtu.be, shorts, and embed URLs', () => {
    expect(parseYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(parseYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=42')).toBe('dQw4w9WgXcQ');
    expect(parseYouTubeVideoId('https://youtube.com/shorts/abcDEF_12-9')).toBe('abcDEF_12-9');
    expect(parseYouTubeVideoId('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')).toBe(
      'dQw4w9WgXcQ'
    );
  });

  it('rejects non-YouTube hosts, XSS schemes, and malformed IDs', () => {
    expect(parseYouTubeVideoId('javascript:alert(1)')).toBeNull();
    expect(parseYouTubeVideoId('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(parseYouTubeVideoId('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(parseYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ<script>')).toBeNull();
    expect(parseYouTubeVideoId('')).toBeNull();
  });

  it('validates safe direct video URLs and rejects unsafe schemes', () => {
    expect(isSafeDirectVideoUrl('https://cdn.example.com/lecture.mp4')).toBe(true);
    expect(isSafeDirectVideoUrl('blob:https://platform-lounge.example/1234-5678')).toBe(true);
    expect(isSafeDirectVideoUrl('http://127.0.0.1:8787/test.webm')).toBe(true);
    expect(isSafeDirectVideoUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeDirectVideoUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeDirectVideoUrl('http://insecure.example.com/video.mp4')).toBe(false);
  });

  it('parses valid watch-sync, watch-queue, watch-ping, and watch-pong frames', () => {
    const sync = parseWatchMessage(
      JSON.stringify({
        v: 1,
        type: 'watch-sync',
        seq: 3,
        sourceType: 'youtube',
        sourceId: 'dQw4w9WgXcQ',
        title: 'Calculus Review',
        playing: true,
        anchorMediaSec: 12.5,
        anchorServerEpochMs: 1700000000000,
        playbackRate: 1,
        controllerMode: 'host-only',
      })
    );
    expect(sync?.type).toBe('watch-sync');

    const queue = parseWatchMessage(
      JSON.stringify({
        v: 1,
        type: 'watch-queue',
        seq: 1,
        items: [
          { id: 'q_1', sourceType: 'youtube', sourceId: 'dQw4w9WgXcQ', title: 'Next Video' },
        ],
      })
    );
    expect(queue?.type).toBe('watch-queue');

    const ping = parseWatchMessage(
      JSON.stringify({ v: 1, type: 'watch-ping', pingId: 'wp_123', sentAt: 1000 })
    );
    expect(ping?.type).toBe('watch-ping');
  });

  it('forbids watch-sync, watch-queue, and watch-ping on WebSocket signaling', () => {
    for (const type of ['watch-sync', 'watch-queue', 'watch-ping', 'watch-pong']) {
      const res = parseClientSignalingMessage(
        JSON.stringify({ v: 1, type, roomCode: 'ABC123' })
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('forbidden_payload');
      }
    }
  });
});
