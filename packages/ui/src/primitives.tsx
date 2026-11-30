import type { ButtonHTMLAttributes, ElementType, ReactNode } from "react";
import { BRAND } from "@find/config";
import { cx } from "./cx";

/* ------------------------------------------------------------------ */
/* Links                                                               */
/* ------------------------------------------------------------------ */

/**
 * Components that render links accept `linkAs` (e.g. Next.js `Link`) so the design system
 * stays framework-agnostic. Defaults to a plain anchor.
 */
export type LinkAs = ElementType;

/* ------------------------------------------------------------------ */
/* Button                                                              */
/* ------------------------------------------------------------------ */

export type ButtonVariant = "primary" | "outline" | "soft";
export type ButtonSize = "md" | "sm";

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  className?: string;
}

/** Class names for anything that should look like a button (e.g. a Link). */
export function buttonClass({ variant = "primary", size = "md", block, className }: ButtonStyleOptions = {}): string {
  return cx("f-btn", variant !== "primary" && `f-btn--${variant}`, size === "sm" && "f-btn--sm", block && "f-btn--block", className);
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, ButtonStyleOptions {}

export function Button({ variant, size, block, className, type = "button", ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass({ variant, size, block, className })} {...rest} />;
}

/* ------------------------------------------------------------------ */
/* Brand                                                               */
/* ------------------------------------------------------------------ */

export interface LogoProps {
  href: string;
  label: string;
  linkAs?: LinkAs;
}

/** Wordmark from the central BRAND config. */
export function Logo({ href, label, linkAs: LinkEl = "a" }: LogoProps) {
  return (
    <LinkEl href={href} className="f-logo" aria-label={label}>
      {BRAND.wordmark}
      <span className="f-logo__accent">{BRAND.wordmarkAccent}</span>
    </LinkEl>
  );
}

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("f-eyebrow", className)}>{children}</div>;
}

export interface SectionHeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  /** Heading level; sections default to h2. */
  as?: "h1" | "h2";
  id?: string;
}

export function SectionHeader({ title, subtitle, action, as: H = "h2", id }: SectionHeaderProps) {
  return (
    <div className="f-section__top">
      <div>
        <H id={id}>{title}</H>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {action}
    </div>
  );
}

export interface PageHeadProps {
  title: ReactNode;
  subtitle?: ReactNode;
  eyebrow?: ReactNode;
  action?: ReactNode;
}

export function PageHead({ title, subtitle, eyebrow, action }: PageHeadProps) {
  return (
    <div className="f-pagehead">
      <div>
        {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
        <h1>{title}</h1>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {action}
    </div>
  );
}

export interface Crumb {
  label: ReactNode;
  href?: string;
}

export function Breadcrumbs({ items, label, linkAs: LinkEl = "a" }: { items: Crumb[]; label: string; linkAs?: LinkAs }) {
  return (
    <nav className="f-breadcrumb" aria-label={label}>
      <ol>
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            <li key={i}>
              {item.href && !last ? (
                <LinkEl href={item.href}>{item.label}</LinkEl>
              ) : (
                <span aria-current={last ? "page" : undefined}>{item.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Money/number wrapper: an isolated LTR run with tabular figures. Pass ONLY formatted numbers/prices — never phrases (they would render left-to-right in Hebrew). */
export function Amount({ children, className }: { children: ReactNode; className?: string }) {
  return <bdi className={cx("f-num", className)}>{children}</bdi>;
}
