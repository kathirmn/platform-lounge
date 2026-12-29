export type Route = 'likely-local' | 'direct-internet' | 'relayed' | 'unverified';

export interface Candidate {
  candidateType?: string;
  address?: string;
  networkType?: string;
  vpn?: boolean;
  relayProtocol?: string;
}

// Be deliberately conservative without a netmask. Compare /24 for RFC1918 and /64 for ULA.
function privateSubnet(address: string): string | null {
  const bytes = address.split('.').map(Number);
  if (bytes.length === 4 && bytes.every((n) => n >= 0 && n <= 255) &&
      (bytes[0] === 10 || (bytes[0] === 172 && bytes[1]! >= 16 && bytes[1]! <= 31) ||
      (bytes[0] === 192 && bytes[1] === 168))) {
    return bytes.slice(0, 3).join('.');
  }
  if (!/^f[cd]/i.test(address)) return null;
  const url = new URL('http://[' + address + ']');
  const [left, right] = url.hostname.slice(1, -1).split('::');
  const head = left!.split(':');
  const tail = right ? right.split(':') : [];
  return [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].slice(0, 4).join(':');
}

function visible(address?: string): address is string {
  if (!address || address === '0.0.0.0' || address === '::') return false;
  if (address.includes(':')) {
    if (!/^[a-f\d:]+$/i.test(address)) return false;
    try {
      return !['[::]', '[::1]'].includes(new URL('http://[' + address + ']').hostname);
    } catch {
      return false;
    }
  }
  const parts = address.split('.');
  return parts.length === 4 && parts.every((n) => /^(0|[1-9]\d{0,2})$/.test(n) && Number(n) <= 255);
}

export function classifyRoute(local?: Candidate, remote?: Candidate, rttMs?: number): Route {
  if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') return 'relayed';
  if (!local || !remote || !visible(local.address) || !visible(remote.address)) return 'unverified';
  for (const c of [local, remote]) {
    if (c.vpn || c.networkType === 'vpn' || c.relayProtocol ||
        !['host', 'srflx', 'prflx'].includes(c.candidateType ?? '')) return 'unverified';
  }
  if (local.candidateType !== 'host' || remote.candidateType !== 'host') return 'direct-internet';
  const subnet = privateSubnet(local.address);
  return subnet && subnet === privateSubnet(remote.address) && local.address !== remote.address &&
    rttMs !== undefined && rttMs >= 0 && rttMs < 30 ? 'likely-local' : 'unverified';
}

export function allLocal(routes: readonly (Route | undefined)[]): boolean {
  return routes.length > 0 && routes.every((r) => r === 'likely-local');
}
