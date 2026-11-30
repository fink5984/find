import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { CapturedEmailDto } from "@find/contracts";
import { Notice, PageHead } from "@find/ui";
import { ApiRequestError, authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";

export const metadata: Metadata = { title: "Dev mailbox", robots: { index: false } };

/**
 * DEVELOPMENT ONLY: emails captured by MAIL_TRANSPORT=capture (verification, reset, invitations).
 * The API returns 404 unless DEV_TOOLS_ENABLED and not production, so this page 404s too.
 */
export default async function DevMailboxPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { t } = await resolveLocale(params);
  const sp = await searchParams;
  const to = typeof sp.to === "string" ? sp.to : undefined;
  let mails: CapturedEmailDto[];
  try {
    mails = await authedGet<CapturedEmailDto[]>("/dev/mailbox", { to });
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 404) notFound();
    throw error;
  }
  return (
    <div style={{ paddingBlock: 24 }}>
      <PageHead title="Dev mailbox" subtitle={t.auth.devMailbox} />
      <form method="get" className="f-toolbar-row">
        <input name="to" defaultValue={to} placeholder="email@example.com" className="f-input f-input--ltr f-grow" aria-label="Filter by recipient" />
        <button className="f-btn f-btn--outline" type="submit">
          Filter
        </button>
      </form>
      {mails.length === 0 ? <Notice>No captured emails.</Notice> : null}
      <ul className="f-list" data-testid="mailbox">
        {mails.map((m) => (
          <li key={m.id} style={{ display: "block" }}>
            <div className="f-meta">
              <bdi>{m.to}</bdi> · {m.template} · <bdi>{new Date(m.createdAt).toLocaleString()}</bdi>
            </div>
            <strong>{m.subject}</strong>
            <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: "8px 0 0", fontSize: 13 }}>
              {(m.bodyText ?? "").split(/(https?:\/\/\S+)/).map((part, i) =>
                /^https?:\/\//.test(part) ? (
                  <a key={i} href={part} dir="ltr" style={{ color: "var(--f-color-brand)", textDecoration: "underline", wordBreak: "break-all" }}>
                    {part}
                  </a>
                ) : (
                  part
                ),
              )}
            </pre>
          </li>
        ))}
      </ul>
    </div>
  );
}
