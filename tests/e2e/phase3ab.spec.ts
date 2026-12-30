import { expect, test, type Page } from '@playwright/test';
import { openStudyInspector, setProfileName } from './helpers/phase9b';

async function installCompanionSpies(page: Page) {
  await page.addInitScript(() => {
    // Inject a transient ICE state only on the video link. Retry uses real SDP and ICE.
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      constructor(config?: RTCConfiguration) {
        super(config);
        window.addEventListener('simulate-ice-failure', () => {
          if (!this.getTransceivers().some((t) => t.receiver.track.kind === 'video')) return;
          Object.defineProperty(this, 'iceConnectionState', { configurable: true, value: 'failed' });
          this.dispatchEvent(new Event('iceconnectionstatechange'));
          Reflect.deleteProperty(this, 'iceConnectionState');
        });
      }
    };
    const tracker = {
      getUserMediaConstraints: [] as Array<MediaStreamConstraints | undefined>,
      copiedTexts: [] as string[],
    };
    (window as unknown as { __companionSpies: typeof tracker }).__companionSpies = tracker;

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          tracker.copiedTexts.push(text);
        },
      },
    });

    const md = navigator.mediaDevices;
    if (md && typeof md.getUserMedia === 'function') {
      const orig = md.getUserMedia.bind(md);
      md.getUserMedia = (constraints?: MediaStreamConstraints) => {
        tracker.getUserMediaConstraints.push(constraints);
        return orig(constraints);
      };
    }
  });
}

test.describe('Phase 3A-3B companion pairing and private camera control', () => {
  test('Owner pairs phone (video-only, offline QR), Classmate sees nothing, replayed QR fails, Pause disables controls, Revoke stops tracks', async ({
    browser,
  }) => {
    const ownerContext = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const phoneContext = await browser.newContext({ permissions: ['camera'] });
    const classmateContext = await browser.newContext({ permissions: ['microphone'] });

    const ownerPage = await ownerContext.newPage();
    const phonePage = await phoneContext.newPage();
    const classmatePage = await classmateContext.newPage();

    await installCompanionSpies(ownerPage);
    await installCompanionSpies(phonePage);
    await installCompanionSpies(classmatePage);

    // 1. Owner creates room and Classmate joins
    await ownerPage.goto('/');
    const appOrigin = new URL(ownerPage.url()).origin;
    const externalQrRequests: string[] = [];
    ownerPage.on('request', (req) => {
      const reqUrl = req.url();
      if (!reqUrl.startsWith(appOrigin) && !reqUrl.startsWith('data:') && !reqUrl.startsWith('blob:')) {
        externalQrRequests.push(reqUrl);
      }
    });

    await ownerPage.goto('/');
    await setProfileName(ownerPage, 'Alice');
    await ownerPage.getByTestId('start-room-button').click();
    await expect(ownerPage.getByTestId('connection-status')).toHaveText('Connected');

    await ownerPage.getByTestId('live-copy-invite').click();
    const ownerCopied1 = await ownerPage.evaluate(
      () => (window as unknown as { __companionSpies: { copiedTexts: string[] } }).__companionSpies.copiedTexts
    );
    const inviteUrl = ownerCopied1[0] ?? '';

    await classmatePage.goto(inviteUrl);
    await classmatePage.getByTestId('guest-nickname-input').fill('Bob');
    await classmatePage.getByTestId('join-room-button').click();
    await expect(classmatePage.getByTestId('connection-status')).toHaveText('Connected');
    await openStudyInspector(ownerPage, 'people');
    await expect(ownerPage.getByTestId('roster-list')).toContainText('Bob');

    // 2. Owner generates pairing QR (pure client-side SVG — zero external requests)
    await openStudyInspector(ownerPage, 'phone');
    await ownerPage.getByTestId('pair-phone-button').click();
    await expect(ownerPage.getByTestId('companion-qr-card')).toBeVisible();
    await expect(ownerPage.locator('[data-testid="companion-qr-svg"] svg')).toBeVisible();
    expect(externalQrRequests).toEqual([]);

    await ownerPage.getByTestId('copy-pairing-link').click();
    const ownerCopied2 = await ownerPage.evaluate(
      () => (window as unknown as { __companionSpies: { copiedTexts: string[] } }).__companionSpies.copiedTexts
    );
    const pairingUrl = ownerCopied2[ownerCopied2.length - 1] ?? '';
    expect(pairingUrl).toContain('/pair/');
    expect(pairingUrl).toContain('#');

    // 3. Phone opens pairing link -> scrubs #fragment, shows consent with ZERO getUserMedia calls yet
    await phonePage.goto(pairingUrl);
    await expect(phonePage.getByTestId('companion-consent-view')).toBeVisible();
    await expect(phonePage.getByTestId('companion-consent-heading')).toContainText(
      'Allow Alice to control this camera?'
    );
    expect(phonePage.url()).not.toContain('#');

    const phonePreConsentCalls = await phonePage.evaluate(
      () =>
        (window as unknown as { __companionSpies: { getUserMediaConstraints: unknown[] } })
          .__companionSpies.getUserMediaConstraints
    );
    expect(phonePreConsentCalls).toHaveLength(0);

    // 4. Replayed QR MUST be rejected (403)
    const replayContext = await browser.newContext();
    const replayPage = await replayContext.newPage();
    await replayPage.goto(pairingUrl);
    await expect(replayPage.getByTestId('companion-error-view')).toBeVisible();
    await replayContext.close();

    // 5. Phone approves consent -> requests video ONLY (audio: false), connects private preview to Owner
    await phonePage.getByTestId('companion-approve-button').click();
    await expect(phonePage.getByTestId('companion-active-view')).toBeVisible();

    const phoneMediaCalls = await phonePage.evaluate(
      () =>
        (
          window as unknown as {
            __companionSpies: { getUserMediaConstraints: Array<MediaStreamConstraints | undefined> };
          }
        ).__companionSpies.getUserMediaConstraints
    );
    expect(phoneMediaCalls.length).toBeGreaterThanOrEqual(1);
    for (const c of phoneMediaCalls) {
      expect(c?.audio).toBe(false);
      expect(Boolean(c?.video)).toBe(true);
    }

    // Owner sees private preview with live video and ZERO classmates see it
    await expect(ownerPage.getByTestId('owner-companion-preview')).toBeVisible({ timeout: 20_000 });
    await expect(ownerPage.getByTestId('private-preview-badge')).toContainText(
      'Private preview — classmates cannot see this yet'
    );
    await expect(ownerPage.getByTestId('remote-shutter-button')).toBeEnabled({ timeout: 15_000 });

    // Verify Owner's companion preview stream has video track and ZERO audio tracks
    const ownerPreviewTracks = await ownerPage.evaluate(() => {
      const video = document.querySelector('[data-testid="owner-preview-video"]') as HTMLVideoElement | null;
      const stream = video?.srcObject as MediaStream | null;
      return {
        videoCount: stream?.getVideoTracks().length ?? 0,
        audioCount: stream?.getAudioTracks().length ?? 0,
      };
    });
    expect(ownerPreviewTracks.videoCount).toBe(1);
    expect(ownerPreviewTracks.audioCount).toBe(0);

    // Classmate sees NO companion preview and student roster remains 2/4
    await openStudyInspector(classmatePage, 'people');
    await expect(classmatePage.getByTestId('owner-companion-preview')).toHaveCount(0);
    await expect(classmatePage.getByTestId('roster-list').locator('li')).toHaveCount(2);

    await expect(ownerPage.getByTestId('remote-shutter-button')).toHaveText('Capture page');
    for (const retryPage of [phonePage, ownerPage]) {
      for (const page of [ownerPage, phonePage]) {
        await expect(page.getByTestId('companion-link-state')).toHaveText('Live');
        await page.evaluate(() => window.dispatchEvent(new Event('simulate-ice-failure')));
        await expect(page.getByTestId('companion-link-state')).toHaveText('Link failed');
        await expect(page.getByTestId('companion-diagnostics')).toContainText('ICE: failed');
        await expect(page.getByText(/Connect both devices to the same Wi-Fi/)).toBeVisible();
      }
      await expect(ownerPage.getByTestId('owner-preview-video')).toHaveCount(0);
      await expect(ownerPage.getByTestId('remote-shutter-button')).toBeDisabled();
      await retryPage.getByRole('button', { name: 'Retry direct' }).click();
      for (const page of [ownerPage, phonePage]) {
        await expect(page.getByTestId('companion-link-state')).toHaveText('Live');
      }
      await expect.poll(() => ownerPage.getByTestId('owner-preview-video').evaluate(
        (el: HTMLVideoElement) => !el.paused && el.videoWidth > 0 && el.currentTime > 0
      )).toBe(true);
    }

    // 6. Test remote controls: Rotate, Capture page, and honest unsupported torch badge
    await expect(ownerPage.getByTestId('remote-torch-toggle')).toBeDisabled();
    await expect(ownerPage.getByTestId('remote-torch-toggle')).toHaveText('Torch unsupported');

    await ownerPage.getByTestId('remote-rotate-button').click();
    await expect(ownerPage.getByTestId('remote-rotate-button')).toHaveText('Rotate (90°)', {
      timeout: 5_000,
    });

    await ownerPage.getByTestId('remote-shutter-button').click();
    await expect(ownerPage.getByTestId('companion-command-status')).toContainText(
      'Last command (shutter): applied',
      { timeout: 5_000 }
    );

    // 7. Phone Pause disables Owner controls immediately
    await phonePage.getByTestId('companion-pause-button').click();
    await expect(phonePage.getByTestId('companion-status-badge')).toHaveText('Paused');
    await expect(ownerPage.getByTestId('owner-companion-badge')).toHaveText('Phone paused', {
      timeout: 5_000,
    });
    await expect(ownerPage.getByTestId('remote-shutter-button')).toBeDisabled();

    // 8. Phone Revoke stops tracks and removes Owner preview immediately
    await phonePage.getByTestId('companion-revoke-button').click();
    await expect(phonePage.getByTestId('companion-revoked-view')).toBeVisible();
    await expect(ownerPage.getByTestId('owner-companion-preview')).toHaveCount(0, {
      timeout: 5_000,
    });

    // Clean leave
    await classmatePage.getByTestId('leave-room-button').click();
    await ownerPage.getByTestId('leave-room-button').click();

    await classmateContext.close();
    await phoneContext.close();
    await ownerContext.close();
  });
});
