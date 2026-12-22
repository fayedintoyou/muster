import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { after } from './runtime';

// What just happened, and a way back. Shown inside an open sheet when there is one, since the browser draws
// that above everything else.
interface Said {
  text: string;
  undo?: () => Promise<void>;
  n: number;
}
type Say = (text: string, undo?: () => Promise<void>) => void;
const ToastContext = createContext<Say>(() => undefined);
export const useSay = () => useContext(ToastContext);
/** A sheet says when it has opened or shut, so the message moves with it. */
export const SHEET_CHANGED = 'muster:sheet';

export function Toasts({ children }: { children: ReactNode }) {
  const [said, setSaid] = useState<Said | null>(null);
  const [busy, setBusy] = useState(false);
  const n = useRef(0);
  const say = useCallback<Say>((text, undo) => setSaid({ text, undo, n: ++n.current }), []);
  // Drawn inside a sheet that has since shut, the message and its undo would go with it.
  const [, setSheets] = useState(0);
  useEffect(() => {
    const moved = () => setSheets((x) => x + 1);
    window.addEventListener(SHEET_CHANGED, moved);
    return () => window.removeEventListener(SHEET_CHANGED, moved);
  }, []);
  useEffect(() => {
    if (!said || busy) return;
    // Longer when there's something to press.
    return after(said.undo ? 9000 : 5000, () => setSaid(null));
  }, [said, busy]);
  const host = document.querySelector('dialog[open]') ?? document.body;
  return (
    <ToastContext.Provider value={say}>
      {children}
      {createPortal(
        <div className="toast" role="status" hidden={!said}>
          {said && (
            <>
              <span>{said.text}</span>
              {said.undo && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => {
                    const { undo } = said;
                    setBusy(true);
                    undo!()
                      .then(() => say('Put back.'))
                      .catch((err) => say(err instanceof Error ? err.message : String(err)))
                      .finally(() => setBusy(false));
                  }}
                >
                  undo
                </button>
              )}
            </>
          )}
        </div>,
        host,
      )}
    </ToastContext.Provider>
  );
}
