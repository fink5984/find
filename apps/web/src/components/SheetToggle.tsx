"use client";

/**
 * Opens/closes a filter sheet on phones (Phase 04.7). The sheet is ordinary server-rendered
 * markup with data-open; on wide screens CSS shows it inline and these controls are hidden.
 * Escape and the close button restore focus to the toggle.
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "@find/ui";

function sheet(id: string) {
  return typeof document === "undefined" ? null : document.getElementById(id);
}

export function SheetToggle({ target, label, count, countLabel }: { target: string; label: string; count: number; countLabel: string }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = sheet(target);
    if (!el) return;
    const observer = new MutationObserver(() => setOpen(el.dataset.open === "true"));
    observer.observe(el, { attributes: true, attributeFilter: ["data-open"] });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && el.dataset.open === "true") {
        el.dataset.open = "false";
        btn.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", onKey);
    };
  }, [target]);

  useEffect(() => {
    document.documentElement.classList.toggle("f-sheet-open", open);
    if (open) sheet(target)?.querySelector<HTMLElement>("select, input, button")?.focus();
    return () => document.documentElement.classList.remove("f-sheet-open");
  }, [open, target]);

  return (
    <button
      ref={btn}
      type="button"
      className="f-cattools__toggle"
      aria-controls={target}
      aria-expanded={open}
      data-testid="filters-toggle"
      onClick={() => {
        const el = sheet(target);
        if (el) el.dataset.open = el.dataset.open === "true" ? "false" : "true";
      }}
    >
      <Icon name="menu" size={16} />
      {label}
      {count ? (
        <span className="f-cattools__badge" aria-label={countLabel}>
          {count}
        </span>
      ) : null}
    </button>
  );
}

export function SheetClose({ target, label }: { target: string; label: string }) {
  return (
    <button
      type="button"
      className="f-iconbtn f-iconbtn--sm"
      aria-label={label}
      onClick={() => {
        const el = sheet(target);
        if (el) el.dataset.open = "false";
        document.querySelector<HTMLButtonElement>(`[aria-controls="${target}"]`)?.focus();
      }}
    >
      <Icon name="close" size={16} />
    </button>
  );
}
