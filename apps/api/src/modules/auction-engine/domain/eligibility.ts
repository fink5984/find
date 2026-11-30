/**
 * Bidder eligibility, derived from the package-02 approval system (bidder_registration) and the
 * account state. Evaluated inside the command transaction with the registration rows locked
 * FOR SHARE, so a concurrent suspension/revocation is ordered strictly before or after the bid.
 *
 * Approval required: only APPROVED registrations may bid.
 * Approval not required: any verified, active account may bid unless the house SUSPENDED,
 * REVOKED or DECLINED its registration.
 * Codes: SUSPENDED → BIDDER_SUSPENDED; everything else → BIDDER_NOT_APPROVED (issue = status).
 */
import type { Eligibility } from "./lot-engine.js";

export type RegistrationState = "PENDING" | "INFO_REQUESTED" | "APPROVED" | "DECLINED" | "SUSPENDED" | "REVOKED" | "WITHDRAWN";

export interface EligibilityInput {
  approvalRequired: boolean;
  userActive: boolean;
  emailVerified: boolean;
  registration: { status: RegistrationState; biddingLimitMinor: bigint | null; perLotLimitMinor: bigint | null } | null;
}

const BLOCKED_WITHOUT_APPROVAL: readonly RegistrationState[] = ["SUSPENDED", "REVOKED", "DECLINED"];

export function eligibilityFrom(input: EligibilityInput): Eligibility {
  const limits = { aggregateLimit: input.registration?.biddingLimitMinor ?? null, perLotLimit: input.registration?.perLotLimitMinor ?? null };
  const no = (code: Eligibility["code"], issue: string): Eligibility => ({ eligible: false, code, issue, ...limits });
  if (!input.userActive) return no("BIDDER_SUSPENDED", "ACCOUNT_DEACTIVATED");
  if (!input.emailVerified) return no("BIDDER_NOT_APPROVED", "EMAIL_NOT_VERIFIED");
  const status = input.registration?.status ?? null;
  if (status === "SUSPENDED") return no("BIDDER_SUSPENDED", "SUSPENDED");
  if (input.approvalRequired) {
    if (status !== "APPROVED") return no("BIDDER_NOT_APPROVED", status ?? "NOT_REGISTERED");
  } else if (status !== null && BLOCKED_WITHOUT_APPROVAL.includes(status)) {
    return no("BIDDER_NOT_APPROVED", status);
  }
  return { eligible: true, code: null, issue: null, ...limits };
}
