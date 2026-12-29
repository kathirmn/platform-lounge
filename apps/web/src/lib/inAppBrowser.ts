export interface InAppBrowserDetection {
  readonly isInApp: boolean;
  readonly appName: string | null;
  readonly suggestedBrowser: 'Safari' | 'Chrome' | 'Chrome or Safari';
  readonly instructions: string;
}

interface Matcher {
  readonly name: string;
  readonly pattern: RegExp;
}

const IN_APP_MATCHERS: readonly Matcher[] = [
  { name: 'WhatsApp', pattern: /WhatsApp/i },
  { name: 'Instagram', pattern: /Instagram/i },
  { name: 'Telegram', pattern: /Telegram/i },
  { name: 'Facebook', pattern: /FBAN|FBAV|FB_IAB|FBIOS|FB4A/i },
  { name: 'Line', pattern: /\bLine\//i },
  { name: 'Snapchat', pattern: /Snapchat/i },
  { name: 'WeChat', pattern: /MicroMessenger/i },
  { name: 'LinkedIn', pattern: /LinkedInApp/i },
  { name: 'TikTok', pattern: /BytedanceWebview|musical_ly|TikTok/i },
  { name: 'Embedded WebView', pattern: /;\s*wv\)/i },
];

function getSuggestedBrowser(userAgent: string): 'Safari' | 'Chrome' | 'Chrome or Safari' {
  if (/iPhone|iPad|iPod/i.test(userAgent)) {
    return 'Safari';
  }
  if (/Android/i.test(userAgent)) {
    return 'Chrome';
  }
  return 'Chrome or Safari';
}

function getOpenInstructions(suggestedBrowser: 'Safari' | 'Chrome' | 'Chrome or Safari'): string {
  if (suggestedBrowser === 'Safari') {
    return 'Tap the share or menu button in this app and choose "Open in Safari", or copy the invite link below and paste it into Safari.';
  }
  if (suggestedBrowser === 'Chrome') {
    return 'Tap the top-right menu (⋮) and choose "Open in Chrome", or copy the invite link below and paste it into Chrome.';
  }
  return 'Use this app’s menu to open the link in Chrome or Safari, or copy the invite link below and paste it into your browser.';
}

/**
 * Pure User-Agent heuristic to detect common messaging and social in-app
 * WebViews where WebRTC or device permissions are frequently restricted.
 *
 * Detection is intentionally best-effort; callers must also provide graceful
 * permission-error messaging even when `isInApp` is false.
 */
export function detectInAppBrowser(userAgent: string): InAppBrowserDetection {
  const ua = userAgent ?? '';
  const suggestedBrowser = getSuggestedBrowser(ua);

  for (const matcher of IN_APP_MATCHERS) {
    if (matcher.pattern.test(ua)) {
      return {
        isInApp: true,
        appName: matcher.name,
        suggestedBrowser,
        instructions: getOpenInstructions(suggestedBrowser),
      };
    }
  }

  return {
    isInApp: false,
    appName: null,
    suggestedBrowser,
    instructions: '',
  };
}
