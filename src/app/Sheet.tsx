import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { SHEET_CHANGED } from './Toast';
import './shell.css';

// One thing opened over the page: up from the bottom on a phone, in from the side on a wider screen. The
// browser's own dialog holds focus, closes on Escape and gives focus back.
export function Sheet({ title, sub, onClose, children }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    const from = document.activeElement as HTMLElement | null;
    dialog.showModal();
    dialog.scrollTop = 0;
    window.dispatchEvent(new Event(SHEET_CHANGED));
    return () => {
      dialog.close();
      window.dispatchEvent(new Event(SHEET_CHANGED));
      if (from?.isConnected) from.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={id}
      onCancel={(e) => {
        // A sheet opened from this one sends its Escape up through here: that one is its own to handle.
        if (e.target !== ref.current) return;
        e.preventDefault();
        close.current();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close.current();
      }}
    >
      <div className="sheet-in">
        <header className="sheet-head">
          <div>
            <h2 id={id}>{title}</h2>
            {sub && <p className="muted">{sub}</p>}
          </div>
          <button type="button" className="text-button" onClick={onClose}>
            close
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

/** A line in a sheet that says where things stand and opens to change them. */
export function Fold({ label, value, children, open }: { label: string; value: ReactNode; children: ReactNode; open?: boolean }) {
  // Only how it starts: a save that changes `open` mustn't shut the line someone is still using.
  const [first] = useState(open);
  return (
    <details className="fold" open={first}>
      <summary>
        <span>{label}</span>
        <span className="fold-value">{value}</span>
      </summary>
      <div className="fold-in">{children}</div>
    </details>
  );
}
