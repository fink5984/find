# Public site and management system (Phase 04.6)

## Two interfaces, one platform

| | Public site | Management system |
|---|---|---|
| Code | `apps/web/src/app/[locale]/(site)` | `apps/web/src/app/[locale]/management` |
| Layout | `(site)/layout.tsx`: public header, navigation, search, account menu, footer | `management/layout.tsx`: management header (brand, workspace switcher, user + role, alerts, language, back to the public site, sign-out); workspace side navigation in `platform/layout.tsx` and `houses/[houseSlug]/layout.tsx` |
| Shared | API, database, session cookie, design tokens and base components | same |

The root `app/[locale]/layout.tsx` only sets language, direction and styles. Neither interface
renders the other's chrome: this is a layout split, not hidden CSS. The hall display
(`/{locale}/hall`) uses neither.

## Signing in

- Every signed-in user can use the public site as a buyer; nobody is redirected into management.
- Sign-in links carry `next` = the current page; after sign-in the user returns there.
  Protected pages redirect to `/login?next=<exact requested path>` (the proxy passes the path to
  server components as `x-find-path`).
- `next` is validated (`safeNext`): same site only, a `/he` or `/en` path, no `//`, `\`, `..`,
  no scheme, ≤ 600 characters. Otherwise the user lands on the public home page.
- Signing in from the management system (`next=/…/management…`) returns to management.

## Entering management

- The public account menu shows one entry, **Management system**, to users with any house
  membership or the SUPER_ADMIN role. It opens in a new tab (`target="_blank"`,
  `rel="noopener noreferrer"`); the public tab stays open.
- `/{locale}/management` opens the only workspace directly, otherwise shows the workspace chooser
  (platform administration and each house) with real open-task counts. Users without a
  management role get 404. Auctioneers, clerks and other roles see only what their permissions
  allow (navigation is filtered; the API enforces every permission on every call).
- Legacy `/admin` and `/manage` URLs redirect permanently-safe (307) to the new paths.

## Single sign-on

Today both interfaces share one origin, so they share the HttpOnly session cookie
(`SameSite=Lax`, `Secure` with https, CSRF/origin checks by the auth library) — no second sign-in.
Signing out in either interface ends the same session everywhere.

### Moving management to its own sub-domain

No rewrite of management code is needed:

1. Web: set `PUBLIC_SITE_ORIGIN=https://find.example.com` and
   `MANAGEMENT_ORIGIN=https://manage.find.example.com` (same deployment or a separate one).
   - On the management host, `src/proxy.ts` maps `/{locale}/…` to `/{locale}/management/…`;
     auth pages remain reachable there.
   - Cross-interface links are built in one place: `lib/urls.ts` (`managementEntryUrl`, `publicUrl`).
2. API: add both origins to `WEB_ORIGIN` (comma-separated) and set
   `AUTH_COOKIE_DOMAIN=find.example.com` so the session cookie is valid on both sub-domains.
   - Tokens are never put in URLs.
   - A separate registrable domain would need a short-lived, single-use SSO hand-off. That is not
     built, because it is not needed for sibling sub-domains.

Switching interfaces never changes permissions: both call the same API with the same session.
