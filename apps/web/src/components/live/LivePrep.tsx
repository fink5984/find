"use client";

/**
 * Live session preparation (package 04): create the session, settings, checklist (blocking vs
 * warnings), ready state, private rehearsal, staff, paddles, telephone bidders, hall displays.
 */
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { EligibleBidderDto, HallDisplayAccessDto, HallDisplayCreatedDto, LivePaddleDto, LivePhoneAssignmentDto, MemberDto, PreparationDto, StaffLiveSessionDto } from "@find/contracts";
import { Badge, Button, buttonClass, Field, Notice, Panel } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, ClientApiError } from "@/lib/client-api";
import { apiPath, routes, ws } from "@/lib/routes";

export function LivePrep({ locale, houseSlug, auctionSlug }: { locale: Locale; houseSlug: string; auctionSlug: string }) {
  const t = getDictionary(locale);
  const L = t.live;
  const base = apiPath.live(houseSlug, auctionSlug);
  const [s, setS] = useState<StaffLiveSessionDto | null>(null);
  const [prep, setPrep] = useState<PreparationDto | null>(null);
  const [members, setMembers] = useState<MemberDto[]>([]);
  const [paddles, setPaddles] = useState<LivePaddleDto[]>([]);
  const [phones, setPhones] = useState<LivePhoneAssignmentDto[]>([]);
  const [displays, setDisplays] = useState<HallDisplayAccessDto[]>([]);
  const [created, setCreated] = useState<HallDisplayCreatedDto | null>(null);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [rehearsal, setRehearsal] = useState<string | null>(null);

  const err = (e: unknown) => setMsg({ tone: "error", text: e instanceof ClientApiError ? (t.codes[e.code] ?? t.codes.generic) : t.codes.generic });

  const load = useCallback(async () => {
    const snap = await api.get<StaffLiveSessionDto>(base);
    setS(snap);
    if (!snap.exists) return;
    const [p, pd, ph, ds] = await Promise.all([api.get<PreparationDto>(`${base}/preparation`), api.get<LivePaddleDto[]>(`${base}/paddles`), api.get<LivePhoneAssignmentDto[]>(`${base}/phones`), api.get<HallDisplayAccessDto[]>(`${base}/displays`)]);
    setPrep(p);
    setPaddles(pd);
    setPhones(ph);
    setDisplays(ds);
    if (snap.you.canManage) {
      const team = await api.get<{ members: MemberDto[] }>(`${apiPath.house(houseSlug)}/team`).catch(() => ({ members: [] }));
      setMembers(team.members.filter((m) => m.status === "ACTIVE"));
    }
  }, [base, houseSlug]);

  useEffect(() => {
    const id = window.setTimeout(() => void load().catch(err), 0);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ tone: "success", text: ok });
      await load();
    } catch (e) {
      err(e);
    }
  };

  if (!s) return <Notice tone="info">{L.connection.connecting}</Notice>;
  if (s.auction.isExternalHistorical) return <Notice tone="warning">{L.historicalBlocked}</Notice>;

  if (!s.exists) {
    return (
      <Panel title={L.createSession}>
        <p>{L.noSession}</p>
        {s.you.canManage ? (
          <Button onClick={() => void run(() => api.post(base, {}))} data-testid="create-live-session">
            {L.createSession}
          </Button>
        ) : null}
        {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      </Panel>
    );
  }

  const links = (
    <div className="f-inline" data-testid="live-screens">
      <Link className={buttonClass({ size: "sm" })} href={ws.live(locale, houseSlug, auctionSlug, "studio")}>
        {L.clerk}
      </Link>
      <Link className={buttonClass({ size: "sm", variant: "outline" })} href={ws.live(locale, houseSlug, auctionSlug, "auctioneer")}>
        {L.auctioneer}
      </Link>
      <Link className={buttonClass({ size: "sm", variant: "outline" })} href={ws.live(locale, houseSlug, auctionSlug, "broadcast")}>
        {L.broadcastStudio}
      </Link>
      <Link className={buttonClass({ size: "sm", variant: "outline" })} href={ws.live(locale, houseSlug, auctionSlug, "room")}>
        {L.buyerPreview}
      </Link>
      {s.kind === "PRODUCTION" ? (
        <Link className={buttonClass({ size: "sm", variant: "soft" })} href={routes.liveRoom(locale, houseSlug, auctionSlug)} target="_blank">
          {L.liveRoom}
        </Link>
      ) : null}
    </div>
  );

  return (
    <div className="f-stack" data-testid="live-prep">
      <div className="f-inline">
        <Badge tone={s.status === "LIVE" ? "live" : "neutral"}>
          <span data-testid="prep-status">{L.status[s.status]}</span>
        </Badge>
        {s.kind === "REHEARSAL" ? <Badge tone="brand">{L.rehearsalBadge}</Badge> : null}
      </div>
      {links}
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}

      {prep ? (
        <Panel
          title={L.checklist}
          action={
            s.you.canManage && (s.status === "PREPARING" || s.status === "READY") ? (
              s.status === "READY" ? (
                <Button size="sm" variant="outline" onClick={() => void run(() => api.post(`${base}/ready`, { ready: false }))}>
                  {L.markPreparing}
                </Button>
              ) : (
                <Button size="sm" disabled={!prep.ready} onClick={() => void run(() => api.post(`${base}/ready`, { ready: true }))} data-testid="mark-ready">
                  {L.markReady}
                </Button>
              )
            ) : null
          }
        >
          <ul className="f-live__list" data-testid="prep-checklist">
            {prep.checks.map((c) => (
              <li key={c.code} data-code={c.code} data-ok={c.ok ? "yes" : "no"}>
                <Badge tone={c.ok ? "positive" : c.severity === "BLOCKING" ? "negative" : "neutral"}>{c.ok ? L.ok : c.severity === "BLOCKING" ? L.blocking : L.warning}</Badge>
                <span className="f-live__grow">{t.liveChecks[c.code] ?? c.code}</span>
                {c.detail ? <code>{Object.entries(c.detail).map(([k, v]) => `${k}: ${String(v)}`).join(" · ")}</code> : null}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {s.you.canManage ? <SettingsPanel s={s} t={t} onSave={(body) => run(() => api.patch(`${base}/settings`, body), L.saved)} /> : null}

      {s.you.canManage && s.kind === "PRODUCTION" ? (
        <Panel title={L.rehearsal}>
          <Button variant="outline" onClick={() => void run(async () => setRehearsal((await api.post<{ auctionSlug: string }>(`${base}/rehearsal`, {})).auctionSlug))} data-testid="create-rehearsal">
            {L.createRehearsal}
          </Button>
          {rehearsal ? (
            <Notice tone="success">
              {L.rehearsalCreated} <Link href={ws.live(locale, houseSlug, rehearsal)}>{rehearsal}</Link>
            </Notice>
          ) : null}
        </Panel>
      ) : null}

      {s.you.canManage ? <StaffPanel s={s} t={t} members={members} onAssign={(userId, role, remove) => run(() => api.post(`${base}/staff`, { userId, role, remove }))} /> : null}

      <PaddlePanel t={t} base={base} paddles={paddles} canManage={s.you.canManage} run={run} />
      <PhonePanel t={t} base={base} phones={phones} members={members} canManage={s.you.canManage} run={run} />

      <Panel title={L.displays}>
        {created ? (
          <Notice tone="success">
            {L.displayLink}{" "}
            <code data-testid="display-link">{`${typeof window !== "undefined" ? window.location.origin : ""}${routes.hall(locale)}#token=${created.secret}`}</code>
          </Notice>
        ) : null}
        <ul className="f-live__list">
          {displays.map((d) => (
            <li key={d.id}>
              <span className="f-live__grow">
                {d.label} · {L.displayModes[d.mode]} · {L.expires} {new Date(d.expiresAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB")}
              </span>
              {d.revoked ? (
                <Badge tone="neutral">{L.revoked}</Badge>
              ) : s.you.canManage ? (
                <Button size="sm" variant="soft" onClick={() => void run(() => api.del(`${base}/displays/${d.id}`))}>
                  {L.revoke}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {s.you.canManage ? <DisplayForm t={t} onCreate={(label, mode) => run(async () => setCreated(await api.post<HallDisplayCreatedDto>(`${base}/displays`, { label, mode, ttlHours: 12 })))} /> : null}
      </Panel>
    </div>
  );
}

function SettingsPanel({ s, t, onSave }: { s: StaffLiveSessionDto; t: ReturnType<typeof getDictionary>; onSave: (b: Record<string, unknown>) => Promise<void> }) {
  const L = t.live;
  const [auto, setAuto] = useState(s.settings.autoAdvanceSeconds?.toString() ?? "");
  const [policy, setPolicy] = useState<string>(s.settings.broadcastFailurePolicy);
  const [sources, setSources] = useState(s.settings.publicBidSources);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void onSave({ autoAdvanceSeconds: auto.trim() ? Number(auto) : null, broadcastFailurePolicy: policy, publicBidSources: sources });
  };
  return (
    <Panel title={L.settings}>
      <form className="f-form-grid" onSubmit={submit}>
        <Field id="auto-advance" label={L.autoAdvance}>
          <input id="auto-advance" className="f-input f-input--ltr" inputMode="numeric" value={auto} onChange={(e) => setAuto(e.target.value.replace(/[^0-9]/g, ""))} />
        </Field>
        <Field id="failure-policy" label={L.failurePolicy}>
          <select id="failure-policy" className="f-select-input" value={policy} onChange={(e) => setPolicy(e.target.value)}>
            {Object.entries(L.failurePolicies).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <label className="f-checkbox">
          <input type="checkbox" checked={sources} onChange={(e) => setSources(e.target.checked)} /> {L.publicSources}
        </label>
        <p className="f-live__price-label">{L.acceptance}</p>
        <div className="f-form-actions">
          <Button type="submit">{L.save}</Button>
        </div>
      </form>
    </Panel>
  );
}

function StaffPanel({ s, t, members, onAssign }: { s: StaffLiveSessionDto; t: ReturnType<typeof getDictionary>; members: MemberDto[]; onAssign: (userId: string, role: string, remove: boolean) => Promise<void> }) {
  const L = t.live;
  const [user, setUser] = useState("");
  const [role, setRole] = useState("CLERK");
  return (
    <Panel title={L.staffTitle}>
      <ul className="f-live__list">
        {s.staff.map((m) => (
          <li key={`${m.userId}-${m.role}`}>
            <span className="f-live__grow">
              {m.name} · {L.role[m.role]}
            </span>
            <Button size="sm" variant="soft" onClick={() => void onAssign(m.userId, m.role, true)}>
              {L.remove}
            </Button>
          </li>
        ))}
      </ul>
      <div className="f-inline">
        <label className="f-visually-hidden" htmlFor="staff-user">
          {L.staffTitle}
        </label>
        <select id="staff-user" className="f-select-input" value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="">—</option>
          {members.map((m) => (
            <option key={m.user.id} value={m.user.id}>
              {m.user.name} · {t.roles[m.role]}
            </option>
          ))}
        </select>
        <label className="f-visually-hidden" htmlFor="staff-role">
          {L.role.CLERK}
        </label>
        <select id="staff-role" className="f-select-input" value={role} onChange={(e) => setRole(e.target.value)}>
          {Object.entries(L.role).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <Button size="sm" disabled={!user} onClick={() => void onAssign(user, role, false)}>
          {L.assign}
        </Button>
      </div>
    </Panel>
  );
}

function BidderPicker({ t, base, onPick }: { t: ReturnType<typeof getDictionary>; base: string; onPick: (b: EligibleBidderDto) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<EligibleBidderDto[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return;
    const id = setTimeout(() => void api.get<EligibleBidderDto[]>(`${base}/bidders?q=${encodeURIComponent(q.trim())}`).then(setRows).catch(() => setRows([])), 250);
    return () => clearTimeout(id);
  }, [q, base]);
  return (
    <div className="f-stack">
      <Field id={`bidder-search-${base.length}`} label={t.live.searchBidder}>
        <input id={`bidder-search-${base.length}`} className="f-input" value={q} onChange={(e) => setQ(e.target.value)} />
      </Field>
      <ul className="f-live__list">
        {(q.trim().length < 2 ? [] : rows).map((r) => (
          <li key={r.userId}>
            <span className="f-live__grow">
              {r.name} · <bdi>{r.emailMasked}</bdi>
            </span>
            <Badge tone={r.approved ? "positive" : "negative"}>{r.approved ? t.live.approved : t.live.notApproved}</Badge>
            <Button size="sm" variant="soft" disabled={!r.approved} onClick={() => onPick(r)}>
              {t.live.assign}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PaddlePanel({ t, base, paddles, canManage, run }: { t: ReturnType<typeof getDictionary>; base: string; paddles: LivePaddleDto[]; canManage: boolean; run: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const [picked, setPicked] = useState<EligibleBidderDto | null>(null);
  const [num, setNum] = useState("");
  const [verified, setVerified] = useState(false);
  return (
    <Panel title={t.live.paddles}>
      <ul className="f-live__list" data-testid="paddles">
        {paddles.map((p) => (
          <li key={p.id}>
            <strong>
              <bdi>{p.paddleNumber}</bdi>
            </strong>
            <span className="f-live__grow">{p.bidder.name}</span>
            {p.identityVerified ? <Badge tone="positive">{t.live.identityVerified}</Badge> : null}
            {canManage ? (
              <Button size="sm" variant="soft" onClick={() => void run(() => api.del(`${base}/paddles/${p.id}`))}>
                {t.live.revoke}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canManage ? (
        picked ? (
          <form
            className="f-inline"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api.post(`${base}/paddles`, { bidderUserId: picked.userId, paddleNumber: num, identityVerified: verified }), t.live.saved).then(() => {
                setPicked(null);
                setNum("");
              });
            }}
          >
            <span>{picked.name}</span>
            <label className="f-visually-hidden" htmlFor="paddle-number">
              {t.live.paddleNumber}
            </label>
            <input id="paddle-number" className="f-input f-input--ltr" placeholder={t.live.paddleNumber} value={num} onChange={(e) => setNum(e.target.value.toUpperCase())} style={{ maxInlineSize: 120 }} />
            <label className="f-checkbox">
              <input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} /> {t.live.identityVerified}
            </label>
            <Button size="sm" type="submit" disabled={!num}>
              {t.live.registerPaddle}
            </Button>
          </form>
        ) : (
          <BidderPicker t={t} base={base} onPick={setPicked} />
        )
      ) : null}
    </Panel>
  );
}

function PhonePanel({ t, base, phones, members, canManage, run }: { t: ReturnType<typeof getDictionary>; base: string; phones: LivePhoneAssignmentDto[]; members: MemberDto[]; canManage: boolean; run: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const [picked, setPicked] = useState<EligibleBidderDto | null>(null);
  const [staff, setStaff] = useState("");
  const [lots, setLots] = useState("");
  return (
    <Panel title={t.live.phones}>
      <ul className="f-live__list" data-testid="phones">
        {phones.map((p) => (
          <li key={p.id}>
            <span className="f-live__grow">
              <bdi>{p.lotNumber}</bdi> · {p.bidder.name} · {t.live.representative}: {p.staff.name}
            </span>
            <label className="f-visually-hidden" htmlFor={`phs-${p.id}`}>
              {t.live.phoneStatus.READY}
            </label>
            <select id={`phs-${p.id}`} className="f-select-input" value={p.status} onChange={(e) => void run(() => api.patch(`${base}/phones/${p.id}`, { status: e.target.value }))}>
              {Object.entries(t.live.phoneStatus).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
      {canManage ? (
        picked ? (
          <form
            className="f-inline"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api.post(`${base}/phones`, { bidderUserId: picked.userId, staffUserId: staff, lotNumbers: lots.split(/[,\s]+/).filter(Boolean) }), t.live.saved).then(() => setPicked(null));
            }}
          >
            <span>{picked.name}</span>
            <label className="f-visually-hidden" htmlFor="phone-staff">
              {t.live.representative}
            </label>
            <select id="phone-staff" className="f-select-input" value={staff} onChange={(e) => setStaff(e.target.value)}>
              <option value="">{t.live.representative}</option>
              {members.map((m) => (
                <option key={m.user.id} value={m.user.id}>
                  {m.user.name}
                </option>
              ))}
            </select>
            <label className="f-visually-hidden" htmlFor="phone-lots">
              {t.live.lots}
            </label>
            <input id="phone-lots" className="f-input f-input--ltr" placeholder={t.live.lots} value={lots} onChange={(e) => setLots(e.target.value)} />
            <Button size="sm" type="submit" disabled={!staff || !lots.trim()}>
              {t.live.assignPhone}
            </Button>
          </form>
        ) : (
          <BidderPicker t={t} base={`${base}`} onPick={setPicked} />
        )
      ) : null}
    </Panel>
  );
}

function DisplayForm({ t, onCreate }: { t: ReturnType<typeof getDictionary>; onCreate: (label: string, mode: string) => Promise<void> }) {
  const [label, setLabel] = useState("");
  const [mode, setMode] = useState("COMBINED");
  return (
    <form
      className="f-inline"
      onSubmit={(e) => {
        e.preventDefault();
        void onCreate(label, mode).then(() => setLabel(""));
      }}
    >
      <label className="f-visually-hidden" htmlFor="display-label">
        {t.live.displayLabel}
      </label>
      <input id="display-label" className="f-input" placeholder={t.live.displayLabel} value={label} onChange={(e) => setLabel(e.target.value)} />
      <label className="f-visually-hidden" htmlFor="display-mode">
        {t.live.displayMode}
      </label>
      <select id="display-mode" className="f-select-input" value={mode} onChange={(e) => setMode(e.target.value)}>
        {Object.entries(t.live.displayModes).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <Button size="sm" type="submit" disabled={!label.trim()} data-testid="create-display">
        {t.live.createDisplay}
      </Button>
    </form>
  );
}
