import type { CommissionAgreementDto } from "@find/contracts";
import { Badge, Notice } from "@find/ui";
import type { Dictionary } from "@/i18n";

/** Shared commission form fields, request body and history table (platform and per-house). */
export function commissionFields(t: Dictionary) {
  const P = t.adm.pricing;
  return [
    { name: "rateBps", label: P.rate, type: "number" as const, required: true, as: "number" as const },
    { name: "basis", label: P.basis, type: "select" as const, options: Object.entries(P.bases).map(([value, label]) => ({ value, label })), initial: "HAMMER" },
    { name: "currency", label: P.currency, type: "select" as const, as: "nullable" as const, options: [{ value: "", label: "—" }, ...["ILS", "USD", "EUR", "GBP"].map((c) => ({ value: c, label: c }))] },
    { name: "minimumFeeMinor", label: P.minFee, type: "number" as const, as: "nullable" as const },
    { name: "fixedFeeMinor", label: P.fixedFee, type: "number" as const, as: "nullable" as const },
    { name: "effectiveFrom", label: P.effectiveFrom, type: "datetime" as const, required: true, as: "iso" as const },
    { name: "reason", label: t.adm.reason, required: true },
  ];
}


export function CommissionTable({ rows, t, locale }: { rows: CommissionAgreementDto[]; t: Dictionary; locale: string }) {
  const P = t.adm.pricing;
  if (!rows.length) return <Notice tone="info">{P.none}</Notice>;
  return (
    <div className="f-tablewrap">
      <table className="f-table" data-testid="commission-history">
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                {P.version} <bdi>{r.version}</bdi> {r.current ? <Badge tone="positive">{P.current}</Badge> : null}
              </td>
              <td>
                <bdi>{(r.rateBps / 100).toFixed(2)}%</bdi> · {P.bases[r.basis]}
              </td>
              <td>{new Date(r.effectiveFrom).toLocaleString(locale === "he" ? "he-IL" : "en-GB")}</td>
              <td>{r.reason}</td>
              <td>{r.createdBy?.name ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

