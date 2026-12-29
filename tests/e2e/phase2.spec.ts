import { expect, test, type Page } from '@playwright/test';

async function installPhase2Spies(
  page: Page,
  options?: { corruptFirstBinaryChunk?: boolean }
) {
  await page.addInitScript(
    ({ corruptFirstBinaryChunk }) => {
      const tracker = {
        getUserMediaCalls: 0,
        enumerateDevicesCalls: 0,
        wsSentFrames: [] as string[],
        corruptedOnce: false,
      };
      (window as unknown as { __phase2Spies: typeof tracker }).__phase2Spies = tracker;

      const copied: string[] = [];
      (window as unknown as { __copiedTexts: string[] }).__copiedTexts = copied;

      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied.push(text);
          },
        },
      });

      // Wrap real getUserMedia so we count calls while allowing Chromium's fake audio stream on tap.
      const mediaDevices = navigator.mediaDevices;
      if (mediaDevices && typeof mediaDevices.getUserMedia === 'function') {
        const origGetUserMedia = mediaDevices.getUserMedia.bind(mediaDevices);
        mediaDevices.getUserMedia = (constraints?: MediaStreamConstraints) => {
          tracker.getUserMediaCalls += 1;
          return origGetUserMedia(constraints);
        };
      }
      if (mediaDevices && typeof mediaDevices.enumerateDevices === 'function') {
        const origEnumerate = mediaDevices.enumerateDevices.bind(mediaDevices);
        mediaDevices.enumerateDevices = () => {
          tracker.enumerateDevicesCalls += 1;
          return origEnumerate();
        };
      }

      // Inspect outgoing WebSocket frames to verify zero page bytes ever cross signaling.
      const origWsSend = WebSocket.prototype.send;
      WebSocket.prototype.send = function (
        this: WebSocket,
        data: string | ArrayBufferLike | Blob | ArrayBufferView
      ) {
        if (typeof data === 'string') {
          tracker.wsSentFrames.push(data);
        } else {
          tracker.wsSentFrames.push('<BINARY_FRAME>');
        }
        return origWsSend.call(this, data);
      };

      // Optionally tamper with the first binary DataChannel chunk to test corruption + retry recovery.
      if (corruptFirstBinaryChunk && typeof RTCDataChannel !== 'undefined') {
        const origDcSend = RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send = function (
          this: RTCDataChannel,
          data: string | ArrayBuffer | Blob | ArrayBufferView
        ) {
          if (!tracker.corruptedOnce && data instanceof ArrayBuffer && data.byteLength > 64) {
            tracker.corruptedOnce = true;
            const copy = new Uint8Array(data.slice(0));
            copy[copy.length - 1] = (copy[copy.length - 1] ?? 0) ^ 0xff;
            return origDcSend.call(this, copy.buffer);
          }
          return origDcSend.call(this, data as ArrayBuffer);
        };
      }
    },
    { corruptFirstBinaryChunk: Boolean(options?.corruptFirstBinaryChunk) }
  );
}

test.describe('Phase 2 voice and reliable page delivery', () => {
  test('Two peers join muted, establish WebRTC voice + DataChannel, transfer 1.5 MB image, recover from corrupted chunk on retry, and keep page bytes off signaling', async ({
    browser,
  }) => {
    const hostContext = await browser.newContext({ permissions: ['microphone'] });
    const guestContext = await browser.newContext({ permissions: ['microphone'] });
    const hostPage = await hostContext.newPage();
    const guestPage = await guestContext.newPage();

    await installPhase2Spies(hostPage, { corruptFirstBinaryChunk: true });
    await installPhase2Spies(guestPage);

    // 1. Host creates room — zero startup getUserMedia calls
    await hostPage.goto('/');
    await hostPage.getByTestId('host-nickname-input').fill('Alice');
    await hostPage.getByTestId('start-room-button').click();

    await expect(hostPage.getByTestId('live-room-view')).toBeVisible();
    await expect(hostPage.getByTestId('connection-status')).toHaveText('Connected');
    await expect(hostPage.getByTestId('mic-state-badge')).toHaveText('Mic muted');

    await hostPage.getByTestId('live-copy-invite').click();
    const copied = await hostPage.evaluate(
      () => (window as unknown as { __copiedTexts: string[] }).__copiedTexts
    );
    const inviteUrl = copied[0] ?? '';
    expect(inviteUrl).toContain('/room/');
    expect(inviteUrl).toContain('#');

    // 2. Guest joins muted — fragment scrubbed, zero startup getUserMedia calls
    await guestPage.goto(inviteUrl);
    await guestPage.getByTestId('guest-nickname-input').fill('Bob');
    await guestPage.getByTestId('join-room-button').click();

    await expect(guestPage.getByTestId('live-room-view')).toBeVisible();
    await expect(guestPage.getByTestId('connection-status')).toHaveText('Connected');
    await expect(guestPage.getByTestId('mic-state-badge')).toHaveText('Mic muted');
    expect(guestPage.url()).not.toContain('#');

    // Verify zero startup getUserMedia calls on BOTH clients before user taps Unmute
    const hostStartupSpies = await hostPage.evaluate(
      () => (window as unknown as { __phase2Spies: { getUserMediaCalls: number; enumerateDevicesCalls: number } }).__phase2Spies
    );
    const guestStartupSpies = await guestPage.evaluate(
      () => (window as unknown as { __phase2Spies: { getUserMediaCalls: number; enumerateDevicesCalls: number } }).__phase2Spies
    );
    expect(hostStartupSpies.getUserMediaCalls).toBe(0);
    expect(guestStartupSpies.getUserMediaCalls).toBe(0);
    expect(hostStartupSpies.enumerateDevicesCalls).toBe(0);
    expect(guestStartupSpies.enumerateDevicesCalls).toBe(0);

    // 3. Wait for direct P2P WebRTC + DataChannel to connect
    await expect(hostPage.getByTestId('rtc-connection-state')).toHaveText('P2P: connected', {
      timeout: 20_000,
    });
    await expect(guestPage.getByTestId('rtc-connection-state')).toHaveText('P2P: connected', {
      timeout: 20_000,
    });
    await expect(hostPage.getByTestId('datachannel-state')).toHaveText('Channel ready', {
      timeout: 15_000,
    });
    await expect(guestPage.getByTestId('datachannel-state')).toHaveText('Channel ready', {
      timeout: 15_000,
    });

    // 4. Enable mic on explicit user tap, verify remote audio track arrives, then mute again
    await hostPage.getByTestId('mic-toggle-button').click();
    await expect(hostPage.getByTestId('mic-state-badge')).toHaveText('Mic live');
    await expect(guestPage.getByTestId('remote-audio-count')).toContainText('1', {
      timeout: 10_000,
    });

    // Mute again and verify mute stays off
    await hostPage.getByTestId('mic-toggle-button').click();
    await expect(hostPage.getByTestId('mic-state-badge')).toHaveText('Mic muted');

    // 5. Send 1.5 MB synthetic PNG — first attempt has a corrupted chunk, must fail with checksum_mismatch
    await hostPage.getByTestId('send-synthetic-page-button').click();
    await expect(hostPage.getByTestId('recipient-status').first()).toContainText(
      'Failed (checksum_mismatch)',
      { timeout: 20_000 }
    );
    await expect(guestPage.getByTestId('received-page-card')).toHaveCount(0);

    // Click Retry -> clean 1.5 MB transfer succeeds, guest decodes and renders exactly 1 image, host sees Delivered
    await hostPage.getByTestId('retry-transfer-button').click();
    await expect(hostPage.getByTestId('recipient-status').first()).toHaveText('Delivered', {
      timeout: 25_000,
    });
    await expect(guestPage.getByTestId('received-page-card')).toHaveCount(1, {
      timeout: 10_000,
    });
    await expect(guestPage.getByTestId('received-page-card').first()).toContainText('MB');

    // 6. Verify ZERO image/page bytes or transfer frames ever crossed WebSocket signaling
    const hostWsFrames = await hostPage.evaluate(
      () => (window as unknown as { __phase2Spies: { wsSentFrames: string[] } }).__phase2Spies.wsSentFrames
    );
    const guestWsFrames = await guestPage.evaluate(
      () => (window as unknown as { __phase2Spies: { wsSentFrames: string[] } }).__phase2Spies.wsSentFrames
    );
    for (const frame of [...hostWsFrames, ...guestWsFrames]) {
      expect(frame).not.toBe('<BINARY_FRAME>');
      expect(frame).not.toContain('transfer-manifest');
      expect(frame).not.toContain('synthetic-study-page');
      expect(frame.length).toBeLessThan(16 * 1024);
    }

    // 7. Clean leave
    await guestPage.getByTestId('leave-room-button').click();
    await hostPage.getByTestId('leave-room-button').click();

    await guestContext.close();
    await hostContext.close();
  });
});
