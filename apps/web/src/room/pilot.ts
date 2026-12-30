interface PilotInput {
  roomMode?: string;
  faceVideoActive?: boolean;
  screenShareActive?: boolean;
  health: { phase?: string; buildId?: string; turnProvider?: string };
  relayPolicy: string;
  roomPeerCount: number;
  companionPaired: boolean;
  deckPageCount: number;
  liveDeskActive: boolean;
  peers: Array<Record<string, unknown>>;
  userAgent: string;
}

const pick = (value: unknown, options: string) =>
  typeof value === 'string' && options.split(' ').includes(value) ? value : 'unknown';

export function pilotReport(input: PilotInput) {
  const { health, userAgent: ua } = input;
  return JSON.stringify({
    roomMode: pick(input.roomMode ?? 'study', 'study hangout call'),
    faceVideoActive: !!input.faceVideoActive,
    screenShareActive: !!input.screenShareActive,
    phase: pick(health.phase, '8B'),
    buildId: pick(health.buildId, 'phase8b-20261230-01'),
    turnProvider: pick(health.turnProvider, 'cloudflare turnix metered mock unavailable'),
    relayPolicy: pick(input.relayPolicy, 'direct-only auto'),
    roomPeerCount: Number(input.roomPeerCount),
    companionPaired: Boolean(input.companionPaired),
    deckPageCount: Number(input.deckPageCount),
    liveDeskActive: Boolean(input.liveDeskActive),
    browser: /Edg/.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' :
      /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Other',
    os: /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' :
      /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other',
    peers: input.peers.map((peer) => ({
      connectionState: pick(peer.connectionState, 'new connecting connected disconnected failed closed'),
      iceConnectionState: pick(peer.iceConnectionState, 'new checking connected completed failed disconnected closed'),
      routeClass: pick(peer.routeClass, 'likely-local unverified direct-internet relayed'),
      dataChannelState: pick(peer.dataChannelState, 'connecting open closing closed'),
    })),
  });
}

export function releaseMedia(track: MediaStreamTrack | null, images: Map<string, { objectUrl: string }>) {
  track?.stop();
  for (const image of images.values()) URL.revokeObjectURL(image.objectUrl);
  images.clear();
}
