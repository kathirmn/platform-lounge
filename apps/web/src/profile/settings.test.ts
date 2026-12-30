import { it, expect, vi } from 'vitest';
import { identity, flipFrames } from './settings';

it('persists a bounded plain name without probing devices', () => {
  const getUserMedia = vi.fn();
  const enumerateDevices = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices } });
  try {
    identity('  A\nB\u202e ');
    expect(identity()).toBe('AB');
    expect(identity('x'.repeat(80))).toHaveLength(32);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(enumerateDevices).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); localStorage.removeItem('displayName'); }
});

it('inverts the old bounds or fades without translation', () => {
  const a = new DOMRect(10, 50, 300, 100);
  const b = new DOMRect(10, 250, 150, 100);
  expect(flipFrames(a,b,false)[0]).toEqual({transform:'translate(0px,-200px) scale(2,1)'});
  expect(flipFrames(a,b,true)).toEqual([{opacity:.75},{opacity:1}]);
});
