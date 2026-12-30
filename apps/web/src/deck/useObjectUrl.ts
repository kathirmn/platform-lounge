import { useEffect, useState } from 'react';

/** A temporary URL for in-memory image bytes, released when they change or unmount. */
export function useObjectUrl(bytes: Uint8Array, mimeType: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const next = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [bytes, mimeType]);
  return url;
}
