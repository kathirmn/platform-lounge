export function cleanName(value: string) {
  return value.replace(/\p{Cc}|[\u202a-\u202e\u2066-\u2069]/gu, '').trim().slice(0, 32);
}
export function identity(value?: string) {
  try {
    if (value === undefined) return cleanName(localStorage.getItem('displayName') ?? '');
    localStorage.setItem('displayName', cleanName(value));
  } catch { /* Session-only when storage is disabled. */ }
  return cleanName(value ?? '');
}

export function flipFrames(from: DOMRect, to: DOMRect, reduced: boolean) {
  return reduced || !to.width || !to.height
    ? [{ opacity: .75 }, { opacity: 1 }]
    : [{ transform: `translate(${from.x-to.x}px,${from.y-to.y}px) scale(${from.width/to.width},${from.height/to.height})` },
       { transform: 'none' }];
}
