import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

describe('Phase 0 App', () => {
  const getUserMediaSpy = vi.fn();
  const enumerateDevicesSpy = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/');

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: getUserMediaSpy,
        enumerateDevices: enumerateDevicesSpy,
      },
    });
  });

  it('renders landing view with disabled Start study room and zero startup media permission requests', () => {
    render(<App userAgentOverride="Mozilla/5.0 Chrome/126.0.0.0 Safari/537.36" />);

    expect(screen.getByTestId('landing-view')).toBeInTheDocument();
    expect(screen.getByTestId('start-room-disabled')).toBeDisabled();
    expect(screen.queryByTestId('in-app-browser-banner')).not.toBeInTheDocument();
    expect(getUserMediaSpy).not.toHaveBeenCalled();
    expect(enumerateDevicesSpy).not.toHaveBeenCalled();
  });

  it('renders guest invite preview, preserves fragment on Copy invite, and keeps Join disabled', async () => {
    const user = userEvent.setup();
    const writeTextSpy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    window.history.replaceState(null, '', '/room/TEST42#synthetic-secret-token');

    render(<App userAgentOverride="Mozilla/5.0 Chrome/126.0.0.0 Safari/537.36" />);

    expect(screen.getByTestId('invite-preview-view')).toBeInTheDocument();
    expect(screen.getByTestId('room-code')).toHaveTextContent('TEST42');
    expect(screen.getByTestId('join-room-disabled')).toBeDisabled();

    await user.click(screen.getByTestId('copy-invite-button'));
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(writeTextSpy.mock.calls[0]?.[0]).toContain('/room/TEST42#synthetic-secret-token');
    expect(window.location.hash).toBe('#synthetic-secret-token');
    expect(getUserMediaSpy).not.toHaveBeenCalled();
    expect(enumerateDevicesSpy).not.toHaveBeenCalled();
  });

  it('shows graceful permission error when clipboard access is denied', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(
      new DOMException('Permission denied', 'NotAllowedError')
    );
    window.history.replaceState(null, '', '/room/TEST42#synthetic-secret-token');

    render(<App userAgentOverride="Mozilla/5.0 Chrome/126.0.0.0 Safari/537.36" />);

    await user.click(screen.getByTestId('copy-invite-button'));
    expect(screen.getByTestId('permission-error')).toBeInTheDocument();
  });

  it('shows in-app browser banner for WhatsApp while keeping Copy invite and Continue anyway usable', async () => {
    const user = userEvent.setup();
    const writeTextSpy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    window.history.replaceState(null, '', '/room/TEST42#synthetic-secret-token');

    render(
      <App userAgentOverride="Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 WhatsApp/2.24.14.78" />
    );

    expect(screen.getByTestId('in-app-browser-banner')).toBeInTheDocument();
    await user.click(screen.getByTestId('banner-copy-invite'));
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(writeTextSpy.mock.calls[0]?.[0]).toContain('/room/TEST42#synthetic-secret-token');

    await user.click(screen.getByTestId('banner-continue-anyway'));
    expect(screen.queryByTestId('in-app-browser-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('invite-preview-view')).toBeInTheDocument();
  });

  it('rejects query-param secrets without echoing the secret value', () => {
    window.history.replaceState(null, '', '/room/TEST42?secret=do-not-echo-this-secret');

    render(<App userAgentOverride="Mozilla/5.0 Chrome/126.0.0.0 Safari/537.36" />);

    expect(screen.getByTestId('invalid-invite-view')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('do-not-echo-this-secret');
  });
});
