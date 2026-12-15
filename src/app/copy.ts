import { after } from './runtime';
import { useCallback, useEffect, useRef, useState } from 'react';

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or a page without clipboard permission: a hidden textarea still works.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** Copies text and remembers, for a moment, which thing was copied, so its button can say so. */
export function useCopied(): [string | null, (id: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => timer.current?.(), []);
  const copy = useCallback((id: string, text: string) => {
    void copyText(text).then((ok) => {
      setCopied(ok ? id : null);
      timer.current?.();
      timer.current = after(2000, () => setCopied(null));
    });
  }, []);
  return [copied, copy];
}
