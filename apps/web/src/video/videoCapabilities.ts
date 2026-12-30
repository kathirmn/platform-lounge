export function canUsePictureInPicture(): boolean {
  return (
    typeof document !== 'undefined' &&
    Boolean(
      (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled
    )
  );
}

export function canUseFullscreen(): boolean {
  return (
    typeof document !== 'undefined' &&
    Boolean(
      document.fullscreenEnabled ||
        (document as Document & { webkitFullscreenEnabled?: boolean }).webkitFullscreenEnabled
    )
  );
}
