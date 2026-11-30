"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { canAssignRole, canManageMember, HOUSE_ROLES, type HouseRole, type InvitationDto, type ManageHouseDto, type MemberDto } from "@find/contracts";
import { Badge, Button, Field, Notice, Panel } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatShortDateTime } from "@/i18n/format";
import { api, errorMessage } from "@/lib/client-api";
import { apiPath } from "@/lib/routes";

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function TeamManager({ locale, houseSlug, myRole, members, invitations, canManage }: { locale: Locale; houseSlug: string; myRole: HouseRole; members: MemberDto[]; invitations: InvitationDto[]; canManage: boolean }) {
  const t = getDictionary(locale);
  const tm = t.team;
  const router = useRouter();
  const base = `${apiPath.house(houseSlug)}/team`;
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const assignable = HOUSE_ROLES.filter((r) => canAssignRole(myRole, r));

  const act = async (fn: () => Promise<unknown>, success?: string) => {
    setMessage(null);
    try {
      await fn();
      if (success) setMessage({ tone: "success", text: success });
      router.refresh();
    } catch (e) {
      setMessage({ tone: "error", text: errorMessage(e, t.codes) });
    }
  };

  const invite = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    const fd = new FormData(formEl);
    void act(async () => {
      await api.post(`${base}/invitations`, { email: String(fd.get("email")).trim(), role: String(fd.get("role")) });
      formEl.reset();
    }, tm.inviteSent);
  };

  return (
    <div className="f-stack" data-testid="team-manager">
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <div className="f-tablewrap">
        <table className="f-table">
          <thead>
            <tr>
              <th scope="col">{tm.cols.member}</th>
              <th scope="col">{tm.cols.role}</th>
              <th scope="col">{tm.cols.status}</th>
              <th scope="col">{tm.cols.since}</th>
              {canManage ? (
                <th scope="col">
                  <span className="f-visually-hidden">{t.ws.edit}</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const manageable = canManage && !m.isSelf && canManageMember(myRole, m.role);
              return (
                <tr key={m.id}>
                  <td>
                    <strong>{m.user.name}</strong> {m.isSelf ? <span className="f-meta">{tm.you}</span> : null}
                    <div className="f-meta">
                      <bdi>{m.user.email}</bdi>
                    </div>
                  </td>
                  <td>
                    {manageable ? (
                      <select className="f-select-input" aria-label={`${tm.role} — ${m.user.name}`} value={m.role} onChange={(e) => void act(() => api.patch(`${base}/members/${m.id}`, { role: e.target.value }))}>
                        {[m.role, ...assignable.filter((r) => r !== m.role)].map((r) => (
                          <option key={r} value={r}>
                            {t.roles[r]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      t.roles[m.role]
                    )}
                  </td>
                  <td>
                    <Badge tone={m.status === "ACTIVE" ? "positive" : "negative"}>{tm.memberStatus[m.status]}</Badge>
                  </td>
                  <td className="f-table__num">
                    <bdi>{formatShortDateTime(m.createdAt, tz(), locale)}</bdi>
                  </td>
                  {canManage ? (
                    <td>
                      {manageable ? (
                        <div className="f-inline">
                          {m.status === "ACTIVE" ? (
                            <Button size="sm" variant="outline" onClick={() => void act(() => api.post(`${base}/members/${m.id}/suspend`, {}))}>
                              {tm.suspend}
                            </Button>
                          ) : (
                            <Button size="sm" variant="outline" onClick={() => void act(() => api.post(`${base}/members/${m.id}/reactivate`, {}))}>
                              {tm.reactivate}
                            </Button>
                          )}
                          <Button size="sm" variant="outline" onClick={() => window.confirm(tm.removeConfirm) && void act(() => api.del(`${base}/members/${m.id}`))}>
                            {tm.remove}
                          </Button>
                        </div>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {canManage && assignable.length ? (
        <Panel title={tm.invite} id="invite-title" tone="warm">
          <form className="f-form-grid f-form-grid--3" onSubmit={invite}>
            <Field id="invite-email" label={tm.email} required>
              <input id="invite-email" name="email" type="email" className="f-input f-input--ltr" required maxLength={254} />
            </Field>
            <Field id="invite-role" label={tm.role} required>
              <select id="invite-role" name="role" className="f-select-input" defaultValue={assignable[assignable.length - 1]}>
                {assignable.map((r) => (
                  <option key={r} value={r}>
                    {t.roles[r]}
                  </option>
                ))}
              </select>
            </Field>
            <div style={{ alignSelf: "end" }}>
              <Button type="submit">{tm.invite}</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={tm.pending} id="pending-title">
        {invitations.length ? (
          <ul className="f-list">
            {invitations.map((i) => (
              <li key={i.id}>
                <div>
                  <bdi>{i.email}</bdi> · {t.roles[i.role]}
                  <div className="f-meta">
                    {tm.expires}: <bdi>{formatShortDateTime(i.expiresAt, tz(), locale)}</bdi>
                  </div>
                </div>
                {canManage && canAssignRole(myRole, i.role) ? (
                  <Button size="sm" variant="outline" onClick={() => void act(() => api.del(`${base}/invitations/${i.id}`))}>
                    {tm.revoke}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="f-muted">{tm.noPending}</p>
        )}
      </Panel>
    </div>
  );
}

export function HouseSettingsForm({ locale, houseSlug, house, canEdit }: { locale: Locale; houseSlug: string; house: ManageHouseDto; canEdit: boolean }) {
  const t = getDictionary(locale);
  const s = t.settings;
  const router = useRouter();
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (k: string) => String(fd.get(k) ?? "").trim();
    try {
      await api.patch(`${apiPath.house(houseSlug)}/settings`, {
        name: text("name"),
        description: text("description") || null,
        city: text("city") || null,
        countryCode: text("countryCode").toUpperCase() || null,
        timezone: text("timezone"),
        websiteUrl: text("websiteUrl") || null,
        defaultCurrency: text("defaultCurrency"),
        publicationStatus: text("publicationStatus"),
      });
      setMessage({ tone: "success", text: t.account.saved });
      router.refresh();
    } catch (err) {
      setMessage({ tone: "error", text: errorMessage(err, t.codes) });
    }
  };
  return (
    <form className="f-form" onSubmit={submit}>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <fieldset className="f-fieldset" disabled={!canEdit}>
        <legend>{s.title}</legend>
        <div className="f-form-grid">
          <Field id="name" label={s.name} required>
            <input id="name" name="name" className="f-input" defaultValue={house.name} required minLength={2} maxLength={160} />
          </Field>
          <Field id="publicationStatus" label={s.visibility}>
            <select id="publicationStatus" name="publicationStatus" className="f-select-input" defaultValue={house.publicationStatus}>
              <option value="PUBLISHED">{s.visible}</option>
              <option value="DRAFT">{s.hidden}</option>
            </select>
          </Field>
          <Field id="description" label={s.description} className="f-span-all">
            <textarea id="description" name="description" className="f-textarea" defaultValue={house.description ?? ""} maxLength={5000} />
          </Field>
          <Field id="city" label={s.city}>
            <input id="city" name="city" className="f-input" defaultValue={house.city ?? ""} maxLength={120} />
          </Field>
          <Field id="countryCode" label={s.country}>
            <input id="countryCode" name="countryCode" className="f-input f-input--ltr" defaultValue={house.countryCode ?? ""} maxLength={2} pattern="[A-Za-z]{2}" />
          </Field>
          <Field id="timezone" label={s.timezone} required>
            <input id="timezone" name="timezone" className="f-input f-input--ltr" defaultValue={house.timezone} required maxLength={64} />
          </Field>
          <Field id="defaultCurrency" label={s.currency}>
            <select id="defaultCurrency" name="defaultCurrency" className="f-select-input" defaultValue={house.defaultCurrency}>
              {["ILS", "USD", "EUR", "GBP"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Field id="websiteUrl" label={s.website} className="f-span-all">
            <input id="websiteUrl" name="websiteUrl" type="url" className="f-input f-input--ltr" defaultValue={house.websiteUrl ?? ""} pattern="https://.+" />
          </Field>
        </div>
      </fieldset>
      {canEdit ? (
        <div className="f-form-actions">
          <Button type="submit">{t.account.save}</Button>
        </div>
      ) : null}
    </form>
  );
}
