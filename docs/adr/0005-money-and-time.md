# ADR 0005 — Money and time representation

- Status: Accepted (package 01)
- Date: 2026-11-30

## Decision

**Money**
- Stored as `BIGINT` integer minor units, with an ISO 4217 code on the auction (one bidding currency per sale).
- At the JSON boundary, money is `{ "amountMinor": "150000", "currency": "ILS" }`, with the amount as a base-10 **string**. BigInt serialisation is explicit in the mapper (`minorToString`), never implicit.
- The web app converts to an exact decimal string with `minorToDecimalString`, which never uses floats. The currency exponent comes from ICU (`Intl.NumberFormat#resolvedOptions().maximumFractionDigits`). The result is formatted with `Intl.NumberFormat`, which accepts decimal strings exactly, including `formatRange` for estimates.
- Bidi control marks that ICU emits for RTL locales are stripped. Amounts render inside an LTR isolate (`<bdi>`, `direction: ltr`, as in the design reference), so ranges such as `6,000–8,000 ₪` never reorder inside Hebrew text.
- Only real prices from the database are shown, which today means the **starting price** and **estimate**. No "current bid" exists until the bid engine does.

**Time**
- Stored as `TIMESTAMPTZ(3)` in UTC.
- Displayed in the **auction's IANA timezone**, not the browser's or server's, with the zone shown explicitly.

## Consequences

- Buyer's premium and tax settings, which must be versioned, arrive with settlement (package 06). The UI states that prices exclude them.
- Currency conversion, if added, is informational only.
