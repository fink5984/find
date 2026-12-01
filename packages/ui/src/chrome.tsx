import type { ReactNode } from "react";
import { Icon } from "./icons";
import { Logo, type LinkAs } from "./primitives";

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export interface SearchFormProps {
  /** GET target (results page). */
  action: string;
  label: string;
  placeholder: string;
  submitLabel: string;
  defaultValue?: string;
  /** Extra query parameters to preserve (e.g. active filters). */
  hidden?: Record<string, string | undefined>;
  variant?: "header" | "page";
  maxLength?: number;
}

/** Progressive-enhancement search: a plain GET form, works without JavaScript. */
export function SearchForm({ action, label, placeholder, submitLabel, defaultValue, hidden, variant = "header", maxLength = 100 }: SearchFormProps) {
  return (
    <form role="search" action={action} method="get" className={variant === "page" ? "f-search f-search--page" : "f-search"}>
      <Icon name="search" />
      <label className="f-visually-hidden" htmlFor={`q-${variant}`}>
        {label}
      </label>
      <input
        id={`q-${variant}`}
        className="f-search__input"
        type="search"
        name="q"
        placeholder={placeholder}
        defaultValue={defaultValue}
        maxLength={maxLength}
        autoComplete="off"
        enterKeyHint="search"
      />
      {Object.entries(hidden ?? {}).map(([name, value]) => (value ? <input key={name} type="hidden" name={name} value={value} /> : null))}
      <button className="f-search__submit" type="submit" aria-label={submitLabel}>
        <Icon name="arrow" />
      </button>
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Header + navigation                                                 */
/* ------------------------------------------------------------------ */

export interface NavItem {
  href: string;
  label: string;
  current?: boolean;
}

export interface SiteHeaderProps {
  homeHref: string;
  homeLabel: string;
  navLabel: string;
  nav: NavItem[];
  search: ReactNode;
  actions?: ReactNode;
  linkAs?: LinkAs;
}

/**
 * Phase 04.7 header: one row on desktop (wordmark · sections · search · account), two rows on
 * tablets (search moves beside the wordmark, sections below) and a compact three-band layout on
 * phones. The layout is pure CSS grid areas; the markup order is the reading order.
 */
export function SiteHeader({ homeHref, homeLabel, navLabel, nav, search, actions, linkAs: LinkEl = "a" }: SiteHeaderProps) {
  return (
    <header className="f-mast">
      <div className="f-wrap f-mast__row">
        <Logo href={homeHref} label={homeLabel} linkAs={LinkEl} />
        <nav className="f-nav" aria-label={navLabel}>
          {nav.map((item) => (
            <LinkEl key={item.href} href={item.href} className="f-nav__link" aria-current={item.current ? "page" : undefined}>
              {item.label}
            </LinkEl>
          ))}
        </nav>
        <div className="f-mast__search">{search}</div>
        {actions ? <div className="f-mast__actions">{actions}</div> : null}
      </div>
    </header>
  );
}

export interface SiteFooterProps {
  tagline: ReactNode;
  note: ReactNode;
  links?: NavItem[];
  navLabel?: string;
  linkAs?: LinkAs;
}

export function SiteFooter({ tagline, note, links = [], navLabel, linkAs: LinkEl = "a" }: SiteFooterProps) {
  return (
    <footer className="f-wrap">
      <div className="f-foot">
        <span>{tagline}</span>
        {links.length ? (
          <nav aria-label={navLabel}>
            {links.map((l) => (
              <LinkEl key={l.href} href={l.href}>
                {l.label}
              </LinkEl>
            ))}
          </nav>
        ) : null}
        <span>{note}</span>
      </div>
    </footer>
  );
}

/* ------------------------------------------------------------------ */
/* Filter chips                                                        */
/* ------------------------------------------------------------------ */

export interface FilterOption {
  key: string;
  href: string;
  label: ReactNode;
  count?: number;
  active?: boolean;
}

/** Link-based filters (state lives in the URL). Active state is conveyed by aria-current, weight and fill — not colour alone. */
export function FilterChips({ options, label, linkAs: LinkEl = "a" }: { options: FilterOption[]; label: string; linkAs?: LinkAs }) {
  return (
    <ul className="f-filters" aria-label={label}>
      {options.map((o) => (
        <li key={o.key}>
          <LinkEl href={o.href} className="f-chip" aria-current={o.active ? "true" : undefined}>
            {o.label}
            {o.count !== undefined ? <span className="f-chip__count">{o.count}</span> : null}
          </LinkEl>
        </li>
      ))}
    </ul>
  );
}

/** Vertical filter list for the catalogue sidebar. */
export function FilterList({ options, linkAs: LinkEl = "a" }: { options: FilterOption[]; linkAs?: LinkAs }) {
  return (
    <ul className="f-side__list">
      {options.map((o) => (
        <li key={o.key}>
          <LinkEl href={o.href} className="f-side__link" aria-current={o.active ? "true" : undefined}>
            <span>{o.label}</span>
            {o.count !== undefined ? <span className="f-chip__count">{o.count}</span> : null}
          </LinkEl>
        </li>
      ))}
    </ul>
  );
}
