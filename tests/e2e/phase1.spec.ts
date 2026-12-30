import { expect, test, type Page } from '@playwright/test';
import { openStudyInspector, setProfileName } from './helpers/phase9b';

async function attachMediaAndClipboardSpies(page: Page) {
  await page.addInitScript(() => {
    const tracker = { getUserMediaCalls: 0, enumerateDevicesCalls: 0 };
    (window as unknown as { __mediaCalls: typeof tracker }).__mediaCalls = tracker;
    const copied: string[] = [];
    (window as unknown as { __copiedTexts: string[] }).__copiedTexts = copied;

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => {
          tracker.getUserMediaCalls += 1;
          return Promise.reject(new Error('Unexpected getUserMedia call in Phase 1'));
        },
        enumerateDevices: () => {
          tracker.enumerateDevicesCalls += 1;
          return Promise.resolve([]);
        },
      },
    });

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });
  });
}

test.describe('Phase 1 live WebSocket signaling', () => {
  test('Host creates room, Guest joins and scrubs fragment, both see live roster, exchange signaling, and reject snapshot payload', async ({
    browser,
  }) => {
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();
    const hostPage = await hostContext.newPage();
    const guestPage = await guestContext.newPage();

    const urlLeaks: string[] = [];
    await attachMediaAndClipboardSpies(hostPage);
    await attachMediaAndClipboardSpies(guestPage);

    // 1. Host creates room from Landing
    await hostPage.goto('/');
    await setProfileName(hostPage, 'Alice');
    await hostPage.getByTestId('start-room-button').click();

    await expect(hostPage.getByTestId('live-room-view')).toBeVisible();
    await expect(hostPage.getByTestId('connection-status')).toHaveText('Connected');
    const roomCode = (await hostPage.getByTestId('live-room-code').textContent())?.trim() ?? '';
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);

    // Production UI must not expose debug signaling panel or wake probe button
    await expect(hostPage.getByTestId('signaling-panel')).toHaveCount(0);
    await expect(hostPage.getByTestId('wake-probe-button')).toHaveCount(0);

    // Copy invite URL from Host
    await hostPage.getByTestId('live-copy-invite').click();
    const copied = await hostPage.evaluate(
      () => (window as unknown as { __copiedTexts: string[] }).__copiedTexts
    );
    expect(copied).toHaveLength(1);
    const inviteUrl = copied[0] ?? '';
    expect(inviteUrl).toContain(`/room/${roomCode}#`);

    const inviteSecret = inviteUrl.split('#')[1] ?? '';
    expect(inviteSecret.length).toBeGreaterThanOrEqual(22);

    // Ensure invite secret never appears in any outgoing HTTP URL
    guestPage.on('request', (req) => {
      if (req.url().includes(inviteSecret)) {
        urlLeaks.push(req.url());
      }
    });

    // 2. Guest opens invite link, enters nickname, and joins
    await guestPage.goto(inviteUrl);
    await expect(guestPage.getByTestId('invite-preview-view')).toBeVisible();
    await expect(guestPage.getByTestId('room-code')).toHaveText(roomCode);

    await guestPage.getByTestId('guest-nickname-input').fill('Bob');
    await guestPage.getByTestId('join-room-button').click();

    await expect(guestPage.getByTestId('live-room-view')).toBeVisible();
    await expect(guestPage.getByTestId('connection-status')).toHaveText('Connected');

    // Fragment must be scrubbed immediately after token exchange
    expect(guestPage.url()).not.toContain('#');
    expect(guestPage.url()).not.toContain(inviteSecret);

    // 3. Both Host and Guest appear in live presence roster inside People inspector
    await openStudyInspector(hostPage, 'people');
    await openStudyInspector(guestPage, 'people');
    await expect(hostPage.getByTestId('roster-list')).toContainText('Alice (You)');
    await expect(hostPage.getByTestId('roster-list')).toContainText('Bob');
    await expect(guestPage.getByTestId('roster-list')).toContainText('Alice');
    await expect(guestPage.getByTestId('roster-list')).toContainText('Bob (You)');

    // 4. Exchange valid synthetic offer/answer/ice, verify wake-probe over WS, and reject forbidden snapshot payload
    // using two authenticated WebSockets in the same room via the live Worker DO.
    const signalingResult = await hostPage.evaluate(
      async ({ code, secret }) => {
        const exchange = async (nickname: string) => {
          const res = await fetch(`/api/rooms/${code}/session`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ inviteSecret: secret, nickname }),
          });
          if (!res.ok) {
            throw new Error(`Session exchange failed: ${res.status}`);
          }
          return (await res.json()) as { peerId: string; wsTicket: string };
        };

        const openAuthed = async (ticket: string) => {
          const endpoint = new URL(`/api/rooms/${code}/ws`, location.origin);
          endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
          const ws = new WebSocket(endpoint);
          const queue: Array<Record<string, unknown>> = [];
          const waiters: Array<(msg: Record<string, unknown>) => void> = [];

          ws.addEventListener('message', (event) => {
            const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
            const next = waiters.shift();
            if (next) {
              next(parsed);
            } else {
              queue.push(parsed);
            }
          });

          const nextMessage = (predicate?: (m: Record<string, unknown>) => boolean) =>
            new Promise<Record<string, unknown>>((resolve, reject) => {
              const timeout = setTimeout(() => reject(new Error('Timed out waiting for WS msg')), 5000);
              const check = (m: Record<string, unknown>) => {
                if (!predicate || predicate(m)) {
                  clearTimeout(timeout);
                  resolve(m);
                } else {
                  waiters.push(check);
                }
              };
              while (queue.length > 0) {
                const item = queue.shift()!;
                if (!predicate || predicate(item)) {
                  clearTimeout(timeout);
                  resolve(item);
                  return;
                }
              }
              waiters.push(check);
            });

          await new Promise<void>((resolve, reject) => {
            ws.addEventListener('open', () => resolve(), { once: true });
            ws.addEventListener('error', () => reject(new Error('WS open error')), { once: true });
          });

          ws.send(JSON.stringify({ v: 1, type: 'auth', roomCode: code, ticket }));
          await nextMessage((m) => m.type === 'authenticated');
          return { ws, nextMessage };
        };

        const peerA = await exchange('PeerA');
        const peerB = await exchange('PeerB');
        const sockA = await openAuthed(peerA.wsTicket);
        const sockB = await openAuthed(peerB.wsTicket);

        // Offer A -> B
        sockA.ws.send(
          JSON.stringify({
            v: 1,
            type: 'offer',
            roomCode: code,
            to: peerB.peerId,
            sdp: 'v=0\r\ns=phase1-synthetic-offer\r\n',
          })
        );
        const receivedOffer = await sockB.nextMessage(
          (m) => m.type === 'offer' && m.from === peerA.peerId
        );

        // Answer B -> A
        sockB.ws.send(
          JSON.stringify({
            v: 1,
            type: 'answer',
            roomCode: code,
            to: peerA.peerId,
            sdp: 'v=0\r\ns=phase1-synthetic-answer\r\n',
          })
        );
        const receivedAnswer = await sockA.nextMessage(
          (m) => m.type === 'answer' && m.from === peerB.peerId
        );

        // ICE A -> B
        sockA.ws.send(
          JSON.stringify({
            v: 1,
            type: 'ice',
            roomCode: code,
            to: peerB.peerId,
            candidate: { candidate: 'candidate:1 1 UDP 123 192.0.2.1 5000 typ host', sdpMid: '0' },
          })
        );
        const receivedIce = await sockB.nextMessage(
          (m) => m.type === 'ice' && m.from === peerA.peerId
        );

        // Forbidden snapshot payload must be rejected without echoing canary
        const canary = 'PRIVATE_SNAPSHOT_CANARY_987654';
        sockA.ws.send(
          JSON.stringify({
            v: 1,
            type: 'snapshot',
            roomCode: code,
            data: canary,
          })
        );
        const rejectedError = await sockA.nextMessage((m) => m.type === 'error');

        // Verify wake-probe / wake-ack works directly at the DO signaling layer
        sockA.ws.send(JSON.stringify({ v: 1, type: 'wake-probe', roomCode: code }));
        const wakeAck = await sockA.nextMessage((m) => m.type === 'wake-ack');

        sockA.ws.send(JSON.stringify({ v: 1, type: 'leave', roomCode: code }));
        sockB.ws.send(JSON.stringify({ v: 1, type: 'leave', roomCode: code }));
        sockA.ws.close(1000);
        sockB.ws.close(1000);

        return {
          peerAId: peerA.peerId,
          peerBId: peerB.peerId,
          receivedOffer,
          receivedAnswer,
          receivedIce,
          rejectedError,
          wakeAck,
          canaryEchoed: JSON.stringify(rejectedError).includes(canary),
        };
      },
      { code: roomCode, secret: inviteSecret }
    );

    expect(signalingResult.wakeAck).toMatchObject({
      type: 'wake-ack',
      rosterCount: 4,
    });
    expect(String(signalingResult.wakeAck.doInstanceId ?? '').length).toBeGreaterThan(2);
    expect(signalingResult.receivedOffer).toMatchObject({
      type: 'offer',
      from: signalingResult.peerAId,
      to: signalingResult.peerBId,
      sdp: 'v=0\r\ns=phase1-synthetic-offer\r\n',
    });
    expect(signalingResult.receivedAnswer).toMatchObject({
      type: 'answer',
      from: signalingResult.peerBId,
      to: signalingResult.peerAId,
      sdp: 'v=0\r\ns=phase1-synthetic-answer\r\n',
    });
    expect(signalingResult.receivedIce).toMatchObject({
      type: 'ice',
      from: signalingResult.peerAId,
      to: signalingResult.peerBId,
    });
    expect(signalingResult.rejectedError).toMatchObject({
      type: 'error',
      code: 'forbidden_payload',
    });
    expect(signalingResult.canaryEchoed).toBe(false);

    // 5. Verify zero media permission calls and zero invite secret URL leaks
    const hostMedia = await hostPage.evaluate(
      () =>
        (
          window as unknown as {
            __mediaCalls: { getUserMediaCalls: number; enumerateDevicesCalls: number };
          }
        ).__mediaCalls
    );
    const guestMedia = await guestPage.evaluate(
      () =>
        (
          window as unknown as {
            __mediaCalls: { getUserMediaCalls: number; enumerateDevicesCalls: number };
          }
        ).__mediaCalls
    );
    expect(hostMedia).toEqual({ getUserMediaCalls: 0, enumerateDevicesCalls: 0 });
    expect(guestMedia).toEqual({ getUserMediaCalls: 0, enumerateDevicesCalls: 0 });
    expect(urlLeaks).toEqual([]);

    // 6. Clean leave
    await guestPage.getByTestId('leave-room-button').click();
    await expect(guestPage.getByTestId('landing-view')).toBeVisible();
    await hostPage.getByTestId('leave-room-button').click();
    await expect(hostPage.getByTestId('landing-view')).toBeVisible();

    await guestContext.close();
    await hostContext.close();
  });
});
