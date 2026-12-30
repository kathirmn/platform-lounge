import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Node 26 can shadow jsdom's Storage getter when no storage file is configured.
// Use a same-origin jsdom Storage instance in that environment.
if (typeof window !== 'undefined' && !window.localStorage) {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  Object.defineProperty(window, 'localStorage', {
    configurable: true, value: frame.contentWindow!.localStorage,
  });
  frame.remove();
}

afterEach(() => {
  cleanup();
});
