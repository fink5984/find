import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ManagementTasksDto } from "@find/contracts";
import { buttonClass, Notice, PageHead, Panel } from "@find/ui";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { mgmt, ws } from "@/lib/routes";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.mg.chooseWorkspace };
}

/**
 * Management entry: opens the only workspace directly, otherwise lets the user choose between
 * platform administration (super admins) and the houses they belong to, with open tasks per
 * workspace (real counts from the API).
 */
export default async function ManagementHome({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, mgmt.root(locale));
  const sp = await searchParams;
  const isAdmin = me.platformRole === "SUPER_ADMIN";
  const showTasks = sp.tab === "tasks";
  if (!showTasks) {
    if (!isAdmin && me.memberships.length === 1) redirect(ws.house(locale, me.memberships[0]!.house.slug));
    if (isAdmin && me.memberships.length === 0) redirect(mgmt.platform(locale));
  }
  const tasks = await authedGet<ManagementTasksDto>("/me/management-tasks").catch(() => null);
  const taskOf = (slug: string) => tasks?.houses.find((h) => h.houseSlug === slug);
  const G = t.mg;

  return (
    <div className="m-page">
      <PageHead title={showTasks ? G.alerts : G.chooseWorkspace} subtitle={showTasks ? G.alertsLead : G.chooseLead} />
      {tasks === null ? <Notice tone="warning">{G.tasksUnavailable}</Notice> : null}
      <ul className="m-wscards" data-testid="workspace-cards">
        {isAdmin ? (
          <li className="m-wscard">
            <div className="f-eyebrow">{G.superAdmin}</div>
            <h2>{G.platform}</h2>
            {tasks?.platform ? (
              <ul className="m-tasks">
                {tasks.platform.suspendedHouses ? <li>{G.tasks.suspendedHouses(tasks.platform.suspendedHouses)}</li> : null}
                {tasks.platform.failedOutbox ? <li>{G.tasks.failedOutbox(tasks.platform.failedOutbox)}</li> : null}
                {tasks.platform.failedEmails ? <li>{G.tasks.failedEmails(tasks.platform.failedEmails)}</li> : null}
                {!tasks.platform.suspendedHouses && !tasks.platform.failedOutbox && !tasks.platform.failedEmails ? <li className="f-meta">{G.tasks.none}</li> : null}
              </ul>
            ) : null}
            <Link className={buttonClass({ size: "sm" })} href={mgmt.platform(locale)}>
              {G.open}
            </Link>
          </li>
        ) : null}
        {me.memberships.map((m) => {
          const tk = taskOf(m.house.slug);
          return (
            <li key={m.house.slug} className="m-wscard" data-testid={`wscard-${m.house.slug}`}>
              <div className="f-eyebrow">{t.roles[m.role]}</div>
              <h2>{m.house.name}</h2>
              {tk ? (
                <ul className="m-tasks">
                  {tk.pendingRegistrations ? <li>{G.tasks.pendingRegistrations(tk.pendingRegistrations)}</li> : null}
                  {tk.openInquiries ? <li>{G.tasks.openInquiries(tk.openInquiries)}</li> : null}
                  {tk.draftAuctions ? <li>{G.tasks.draftAuctions(tk.draftAuctions)}</li> : null}
                  {tk.liveSessions ? <li>{G.tasks.liveSessions(tk.liveSessions)}</li> : null}
                  {!tk.pendingRegistrations && !tk.openInquiries && !tk.draftAuctions && !tk.liveSessions ? <li className="f-meta">{G.tasks.none}</li> : null}
                </ul>
              ) : null}
              <Link className={buttonClass({ size: "sm" })} href={ws.house(locale, m.house.slug)}>
                {G.open}
              </Link>
            </li>
          );
        })}
      </ul>
      {showTasks ? null : (
        <Panel title={G.aboutTitle}>
          <p className="f-meta">{G.aboutBody}</p>
        </Panel>
      )}
    </div>
  );
}
