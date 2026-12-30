import type { VaultDeckRecord } from './types';

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Could not read saved page image.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read saved page image.'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Exports a saved VaultDeckRecord as a local offline PDF using dynamically loaded @platform-lounge/export.
 * Deterministically revokes the temporary Object URL after triggering the download.
 */
export async function exportVaultDeckToPdf(deck: VaultDeckRecord): Promise<void> {
  let downloadUrl: string | null = null;
  try {
    const { buildLocalDeckPdf, compositeApprovedPageWithInk } = await import(
      '@platform-lounge/export'
    );
    const sheets = [];
    for (const page of deck.pages) {
      const bytes = await blobToUint8Array(page.imageBlob);
      const composited = await compositeApprovedPageWithInk({
        imageBytes: bytes,
        mimeType: page.mimeType,
        width: page.width,
        height: page.height,
        orientation: page.orientation,
        strokes: page.strokes.map((s) => ({
          ...s,
          authorPeerId: 'vault',
          createdAt: 0,
        })),
      });
      sheets.push({
        imageBytes: composited.bytes,
        imageMimeType: composited.mimeType,
        correction: page.correction,
        explanation: page.explanation,
        resolution: page.status,
        followUpQuestion: page.followUpQuestion ?? '',
        followUpAnswer: page.followUpAnswer ?? '',
      });
    }
    const pdfResult = await buildLocalDeckPdf(sheets);
    const pdfCopy = new Uint8Array(pdfResult.bytes.byteLength);
    pdfCopy.set(pdfResult.bytes);
    downloadUrl = URL.createObjectURL(new Blob([pdfCopy.buffer], { type: 'application/pdf' }));
    const anchor = document.createElement('a');
    anchor.href = downloadUrl;
    anchor.download = `study-vault-${deck.pageCount}-pages.pdf`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    if (downloadUrl) {
      const toRevoke = downloadUrl;
      setTimeout(() => URL.revokeObjectURL(toRevoke), 1000);
    }
  }
}
