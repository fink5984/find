import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./icons";
import { type LinkAs } from "./primitives";

/* ------------------------------------------------------------------ */
/* Form field wrapper                                                  */
/* ------------------------------------------------------------------ */

export interface FieldProps {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  requiredLabel?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Label + control + hint + error. The control must use `id` and should set
 * aria-describedby={`${id}-hint ${id}-error`} and aria-invalid when `error` is present.
 */
export function Field({ id, label, hint, error, required, requiredLabel = "*", className, children }: FieldProps) {
  return (
    <div className={cx("f-control", className)}>
      <label className="f-control__label" htmlFor={id}>
        {label}
        {required ? (
          <span className="f-control__required" aria-hidden="true">
            {requiredLabel}
          </span>
        ) : null}
      </label>
      {children}
      {hint ? (
        <span className="f-control__hint" id={`${id}-hint`}>
          {hint}
        </span>
      ) : null}
      {error ? (
        <span className="f-control__error" id={`${id}-error`} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function describedBy(id: string, opts: { hint?: unknown; error?: unknown }): string | undefined {
  const ids = [opts.hint ? `${id}-hint` : null, opts.error ? `${id}-error` : null].filter(Boolean);
  return ids.length ? ids.join(" ") : undefined;
}

/* ------------------------------------------------------------------ */
/* Notices                                                             */
/* ------------------------------------------------------------------ */

export type NoticeTone = "info" | "success" | "warning" | "error";

const NOTICE_ICON: Record<NoticeTone, IconName> = { info: "info", success: "check", warning: "info", error: "alert" };

/** Inline status message. Always text + icon (never colour alone). Errors are announced. */
export function Notice({ tone = "info", title, children, className }: { tone?: NoticeTone; title?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cx("f-notice", tone !== "info" && `f-notice--${tone}`, className)} role={tone === "error" ? "alert" : "status"}>
      <Icon name={NOTICE_ICON[tone]} size={17} />
      <div>
        {title ? <strong>{title}</strong> : null}
        {title && children ? " " : null}
        {children}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Workspace navigation                                                */
/* ------------------------------------------------------------------ */

export interface SideNavItem {
  href: string;
  label: ReactNode;
  current?: boolean;
  count?: number;
}

export function SideNav({ eyebrow, title, items, label, linkAs: LinkEl = "a" }: { eyebrow?: ReactNode; title?: ReactNode; items: SideNavItem[]; label: string; linkAs?: LinkAs }) {
  return (
    <nav className="f-sidenav" aria-label={label}>
      {title ? (
        <div className="f-sidenav__title">
          {eyebrow ? <div className="f-eyebrow">{eyebrow}</div> : null}
          <strong>{title}</strong>
        </div>
      ) : null}
      <ul>
        {items.map((item) => (
          <li key={item.href}>
            <LinkEl href={item.href} className="f-sidenav__link" aria-current={item.current ? "page" : undefined}>
              <span>{item.label}</span>
              {item.count ? <span className="f-count">{item.count}</span> : null}
            </LinkEl>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function Tabs({ items, label, linkAs: LinkEl = "a" }: { items: { href: string; label: ReactNode; current?: boolean }[]; label: string; linkAs?: LinkAs }) {
  return (
    <nav aria-label={label}>
      <ul className="f-tabs">
        {items.map((item) => (
          <li key={item.href}>
            <LinkEl href={item.href} aria-current={item.current ? "page" : undefined}>
              {item.label}
            </LinkEl>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/* Stats + panels                                                      */
/* ------------------------------------------------------------------ */

export function Stat({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="f-stat">
      <small>{label}</small>
      <strong>
        <bdi>{value}</bdi>
      </strong>
    </div>
  );
}

export function Panel({ title, action, children, tone, headingLevel: H = "h2", id }: { title?: ReactNode; action?: ReactNode; children: ReactNode; tone?: "warm"; headingLevel?: "h2" | "h3"; id?: string }) {
  return (
    <section className={cx("f-panel", tone === "warm" && "f-panel--warm")} aria-labelledby={title && id ? id : undefined}>
      {title || action ? (
        <div className="f-panel__head">
          {title ? <H id={id}>{title}</H> : <span />}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}
