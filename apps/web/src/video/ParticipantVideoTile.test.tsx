import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { ParticipantVideoTile } from './ParticipantVideoTile';

describe('Phase 8A — ParticipantVideoTile', () => {
  it('supports pin/unpin, local hide video, local volume & mute, and graceful PiP/Fullscreen gating', () => {
    const onTogglePin = vi.fn();
    const onToggleHideLocally = vi.fn();
    const onVolumeChange = vi.fn();
    const onToggleLocalMute = vi.fn();

    const { getByTestId, queryByTestId } = render(
      <ParticipantVideoTile
        peerId="peer_remote_1"
        nickname="Priya"
        isSelf={false}
        stream={null}
        muted={false}
        speaking
        handRaised
        route="likely-local"
        isPinned={false}
        isHiddenLocally={false}
        localVolume={0.8}
        localAudioMuted={false}
        onTogglePin={onTogglePin}
        onToggleHideLocally={onToggleHideLocally}
        onVolumeChange={onVolumeChange}
        onToggleLocalMute={onToggleLocalMute}
      />
    );

    // Nothing sits on the video until the options are opened.
    expect(queryByTestId('tile-pin-button')).toBeNull();
    fireEvent.click(getByTestId('tile-options-button'));
    // PiP is hidden when no live video stream is active / PiP disabled in JSDOM.
    expect(queryByTestId('tile-pip-button')).toBeNull();
    expect(getByTestId('tile-hand-badge').textContent).toContain('Hand raised');

    fireEvent.click(getByTestId('tile-pin-button'));
    expect(onTogglePin).toHaveBeenCalledTimes(1);
    expect(queryByTestId('tile-options-sheet')).toBeNull();
    fireEvent.click(getByTestId('tile-options-button'));

    fireEvent.click(getByTestId('tile-hide-video-button'));
    expect(onToggleHideLocally).toHaveBeenCalledTimes(1);

    fireEvent.change(getByTestId('tile-volume-slider'), { target: { value: '45' } });
    expect(onVolumeChange).toHaveBeenCalledWith(0.45);

    fireEvent.click(getByTestId('tile-local-mute-button'));
    expect(onToggleLocalMute).toHaveBeenCalledTimes(1);
  });

  it('supports self-tile mirror toggle, flip camera, and camera toggle', () => {
    const onToggleMirror = vi.fn();
    const onFlipCamera = vi.fn();
    const onToggleCamera = vi.fn();

    const { getByTestId } = render(
      <ParticipantVideoTile
        peerId="peer_self_1"
        nickname="Aarav"
        isSelf
        stream={null}
        muted
        speaking={false}
        handRaised={false}
        isPinned={false}
        isHiddenLocally={false}
        mirrored
        canFlipCamera
        cameraActive
        onToggleMirror={onToggleMirror}
        onFlipCamera={onFlipCamera}
        onToggleCamera={onToggleCamera}
      />
    );

    expect(getByTestId('participant-video-tile').getAttribute('data-mirrored')).toBe('true');

    fireEvent.click(getByTestId('tile-options-button'));
    fireEvent.click(getByTestId('tile-mirror-button'));
    expect(onToggleMirror).toHaveBeenCalledTimes(1);

    fireEvent.click(getByTestId('tile-flip-camera-button'));
    expect(onFlipCamera).toHaveBeenCalledTimes(1);

    fireEvent.click(getByTestId('tile-camera-toggle-button'));
    expect(onToggleCamera).toHaveBeenCalledTimes(1);
  });
});
