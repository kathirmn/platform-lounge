import type { Route } from '@platform-lounge/rtc';

export function RouteBadge({ route }: { route?: Route }) {
  const local = route === 'likely-local';
  return (
    <span
      className={local ? 'badge badge-success' : 'muted-text'}
      data-testid="route-badge"
      data-route={route ?? 'unverified'}
      title={local ? 'Likely local — signaling still uses internet data' : undefined}
    >
      {local ? 'Direct Local (Low Data)' : route === 'relayed' ? 'Relayed' :
        route === 'direct-internet' ? 'Direct internet' : 'Route unverified'}
    </span>
  );
}
