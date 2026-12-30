import { describe, expect, it, beforeEach } from 'vitest';
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  readStoredThemePreference,
  resolveTheme,
} from './useTheme';

describe('Phase 7C — Theme controller', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.themePreference;
  });

  it('resolves light, dark, and system preferences cleanly', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('persists theme preference and updates documentElement dataset attributes', () => {
    expect(readStoredThemePreference()).toBe('system');

    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    expect(readStoredThemePreference()).toBe('dark');
    expect(applyThemeToDocument('dark')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.themePreference).toBe('dark');

    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    expect(readStoredThemePreference()).toBe('light');
    expect(applyThemeToDocument('light')).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.dataset.themePreference).toBe('light');
  });
});
