"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Icon } from "./icons";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  closeLabel: string;
  children: ReactNode;
  wide?: boolean;
}

/**
 * Modal dialog on the native <dialog> element: built-in focus trapping, Escape to close,
 * inert background and top-layer rendering. Focus returns to the opener on close.
 */
export function Dialog({ open, onClose, title, closeLabel, children, wide }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      const opener = document.activeElement as HTMLElement | null;
      dialog.showModal();
      return () => opener?.focus();
    }
    if (!open && dialog.open) dialog.close();
    return undefined;
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={wide ? "f-dialog f-dialog--wide" : "f-dialog"}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        // Click on the backdrop (outside the content box) closes the dialog.
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="f-dialog__head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="f-iconbtn" onClick={onClose} aria-label={closeLabel}>
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
