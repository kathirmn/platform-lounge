/**
 * Safely registers the offline-shell Service Worker on HTTPS or localhost origins.
 */
export function registerOfflineServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  const { protocol, hostname } = window.location;
  const isAllowedOrigin =
    protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1';
  if (!isAllowedOrigin) {
    return;
  }
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Non-fatal: app works normally without SW registration.
    });
  });
}
