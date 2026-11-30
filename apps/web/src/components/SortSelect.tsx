"use client";

import { useRef } from "react";

interface SortSelectProps {
  action: string;
  label: string;
  applyLabel: string;
  value: string;
  options: { value: string; label: string }[];
  /** Other query parameters to keep (page is intentionally reset). */
  hidden: Record<string, string | undefined>;
}

/**
 * A plain GET form (works without JavaScript via the Apply button); with JavaScript it
 * submits on change and the Apply button is visually hidden.
 */
export function SortSelect({ action, label, applyLabel, value, options, hidden }: SortSelectProps) {
  const form = useRef<HTMLFormElement>(null);
  return (
    <form ref={form} action={action} method="get" className="f-field">
      {Object.entries(hidden).map(([name, v]) => (v ? <input key={name} type="hidden" name={name} value={v} /> : null))}
      <label htmlFor="sort">{label}</label>
      <select id="sort" name="sort" className="f-select" defaultValue={value} onChange={() => form.current?.requestSubmit()}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit" className="f-btn f-btn--outline f-btn--sm">
          {applyLabel}
        </button>
      </noscript>
    </form>
  );
}
