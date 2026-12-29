const PIN_COLORS = ['#dc2626', '#1d4ed8', '#15803d', '#9333ea'] as const;

export function getPinColorForIndex(index: number): string {
  return PIN_COLORS[index % PIN_COLORS.length] ?? '#dc2626';
}
