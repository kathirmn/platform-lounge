import { describe, expect, it } from 'vitest';
import { detectInAppBrowser } from './inAppBrowser';

describe('detectInAppBrowser', () => {
  it('detects WhatsApp on Android and recommends Chrome', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 WhatsApp/2.24.14.78';
    const result = detectInAppBrowser(ua);
    expect(result.isInApp).toBe(true);
    expect(result.appName).toBe('WhatsApp');
    expect(result.suggestedBrowser).toBe('Chrome');
  });

  it('detects WhatsApp on iOS and recommends Safari', () => {
    const ua =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.24.13.79';
    const result = detectInAppBrowser(ua);
    expect(result.isInApp).toBe(true);
    expect(result.appName).toBe('WhatsApp');
    expect(result.suggestedBrowser).toBe('Safari');
  });

  it('detects Instagram in-app browser', () => {
    const ua =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21F79 Instagram 336.0.0.23.90';
    const result = detectInAppBrowser(ua);
    expect(result.isInApp).toBe(true);
    expect(result.appName).toBe('Instagram');
    expect(result.suggestedBrowser).toBe('Safari');
  });

  it('detects Telegram, Facebook, Line, and generic Android WebViews', () => {
    expect(detectInAppBrowser('Mozilla/5.0 (Linux; Android 14) Telegram-Android/10.14.0').appName).toBe(
      'Telegram'
    );
    expect(
      detectInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) [FBAN/FBIOS;FBAV/470.0]')
        .appName
    ).toBe('Facebook');
    expect(
      detectInAppBrowser('Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Line/14.9.0').appName
    ).toBe('Line');
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36'
      ).isInApp
    ).toBe(true);
  });

  it('does not flag standard Chrome or Safari browsers', () => {
    const androidChrome =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36';
    const iosSafari =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    const desktopChrome =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

    expect(detectInAppBrowser(androidChrome).isInApp).toBe(false);
    expect(detectInAppBrowser(iosSafari).isInApp).toBe(false);
    expect(detectInAppBrowser(desktopChrome).isInApp).toBe(false);
  });
});
