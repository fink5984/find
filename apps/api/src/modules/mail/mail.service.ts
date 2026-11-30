import { Global, Inject, Injectable, Module, type OnModuleDestroy } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";
import { JsonLogger } from "../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { PrismaService } from "../../database/prisma.service.js";

export type MailTemplate = "verify_email" | "reset_password" | "invitation" | "registration_update" | "staff_registration_received" | "admin_test" | "notification" | "inquiry_received";

/** Registry of transactional templates (shown read-only to administrators). */
export const MAIL_TEMPLATES: readonly { id: MailTemplate; audience: "account" | "staff" | "bidder" | "platform"; trigger: string; houseControlled: boolean }[] = [
  { id: "verify_email", audience: "account", trigger: "Sign-up and sign-in before verification", houseControlled: false },
  { id: "reset_password", audience: "account", trigger: "Password reset request", houseControlled: false },
  { id: "invitation", audience: "staff", trigger: "Team invitation (house staff or initial owner)", houseControlled: false },
  { id: "registration_update", audience: "bidder", trigger: "Bidder registration decision (approve / decline / information requested / suspend / revoke)", houseControlled: true },
  { id: "staff_registration_received", audience: "staff", trigger: "A buyer requested to register for an auction", houseControlled: true },
  { id: "admin_test", audience: "platform", trigger: "Email connection test run by a platform administrator", houseControlled: false },
  { id: "notification", audience: "bidder", trigger: "Buyer notification by email (outbid, won, auction starting, saved-search match, …) according to the buyer's preferences", houseControlled: false },
  { id: "inquiry_received", audience: "staff", trigger: "A buyer asked a question about a lot", houseControlled: true },
];

export interface MailMessage {
  to: string;
  template: MailTemplate;
  subject: string;
  text: string;
  /** Display name only (e.g. the house sender name); the sending address is always MAIL_FROM. */
  fromName?: string | null;
}

/**
 * Outgoing email with an outbox row per message.
 *  - capture (development/test): nothing is sent; the body is stored so links can be followed
 *    locally (dev mailbox) and by automated tests.
 *  - smtp (production): sent through SMTP_URL; the body is NOT persisted (it may contain one-time
 *    links), only delivery metadata.
 */
@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly transporter: Transporter | null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly logger: JsonLogger,
  ) {
    this.transporter = config.mail.transport === "smtp" && config.mail.smtpUrl ? nodemailer.createTransport(config.mail.smtpUrl) : null;
  }

  async send(message: MailMessage): Promise<void> {
    const to = message.to.trim().toLowerCase();
    if (!this.transporter) {
      await this.prisma.client.outboundEmail.create({
        data: { toAddress: to, template: message.template, subject: message.subject, bodyText: message.text, status: "CAPTURED", sentAt: new Date(), fromName: message.fromName ?? null },
      });
      this.logger.event("info", "mail_captured", { template: message.template });
      return;
    }
    const row = await this.prisma.client.outboundEmail.create({
      data: { toAddress: to, template: message.template, subject: message.subject, status: "QUEUED", fromName: message.fromName ?? null },
      select: { id: true },
    });
    try {
      await this.transporter.sendMail({ from: fromHeader(this.config.mail.from, message.fromName ?? null), to, subject: message.subject, text: message.text });
      await this.prisma.client.outboundEmail.update({ where: { id: row.id }, data: { status: "SENT", sentAt: new Date() } });
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 300) : "send failed";
      await this.prisma.client.outboundEmail.update({ where: { id: row.id }, data: { status: "FAILED", error: reason } });
      this.logger.event("error", "mail_failed", { template: message.template, error: reason });
      throw error;
    }
  }

  onModuleDestroy(): void {
    this.transporter?.close();
  }
}

/**
 * Builds the From header: the platform address (MAIL_FROM) with an optional display name. Quotes,
 * angle brackets and line breaks are stripped from the name (no header injection).
 */
export function fromHeader(configured: string, displayName: string | null): string {
  if (!displayName) return configured;
  const address = /<([^>]+)>/.exec(configured)?.[1] ?? configured.trim();
  const safe = displayName.replace(/["<>\r\n\\]/g, "").trim().slice(0, 80);
  return safe ? `"${safe}" <${address}>` : configured;
}

/** Bilingual (Hebrew + English) plain-text templates. Links are built by the caller. */
export const mailTemplates = {
  verifyEmail(url: string): Omit<MailMessage, "to"> {
    return {
      template: "verify_email",
      subject: "אימות כתובת הדוא״ל · Verify your email — FIND",
      text: `שלום,\n\nכדי להשלים את ההרשמה, אמתו את כתובת הדוא״ל:\n${url}\n\nאם לא נרשמתם, אפשר להתעלם מהודעה זו.\n\n—\n\nHello,\n\nPlease confirm your email address to finish signing up:\n${url}\n\nIf you did not sign up, you can ignore this message.`,
    };
  },
  resetPassword(url: string): Omit<MailMessage, "to"> {
    return {
      template: "reset_password",
      subject: "איפוס סיסמה · Reset your password — FIND",
      text: `שלום,\n\nהתקבלה בקשה לאיפוס הסיסמה. הקישור תקף לשעה:\n${url}\n\nאם לא ביקשתם, התעלמו מהודעה זו — הסיסמה לא תשתנה.\n\n—\n\nA password reset was requested. The link is valid for one hour:\n${url}\n\nIf you did not request it, ignore this message — your password will not change.`,
    };
  },
  invitation(url: string, houseName: string, role: string): Omit<MailMessage, "to"> {
    return {
      template: "invitation",
      subject: `הזמנה להצטרף ל־${houseName} · Invitation to join ${houseName} — FIND`,
      text: `שלום,\n\nהוזמנתם להצטרף לצוות "${houseName}" בתפקיד ${role}.\nלקבלת ההזמנה (תקפה 7 ימים):\n${url}\n\n—\n\nYou have been invited to join "${houseName}" as ${role}.\nAccept the invitation (valid for 7 days):\n${url}`,
    };
  },
  staffRegistrationReceived(auctionTitle: string, bidderName: string, url: string): Omit<MailMessage, "to"> {
    return {
      template: "staff_registration_received",
      subject: `בקשת השתתפות חדשה · New registration request — ${auctionTitle}`,
      text: `התקבלה בקשת השתתפות חדשה במכירה "${auctionTitle}" מאת ${bidderName}.\nלבדיקה:\n${url}\n\n—\n\nA new registration request for "${auctionTitle}" was received from ${bidderName}.\nReview it:\n${url}`,
    };
  },
  adminTest(): Omit<MailMessage, "to"> {
    return {
      template: "admin_test",
      subject: "בדיקת דוא״ל · Email connection test — FIND",
      text: "זוהי הודעת בדיקה שנשלחה ממסך האינטגרציות.\n\n—\n\nThis is a test message sent from the integrations page.",
    };
  },
  registrationUpdate(auctionTitle: string, statusHe: string, statusEn: string, url: string, message: string | null): Omit<MailMessage, "to"> {
    const extra = message ? `\n\n${message}` : "";
    return {
      template: "registration_update",
      subject: `עדכון בקשת השתתפות · Registration update — ${auctionTitle}`,
      text: `בקשת ההשתתפות שלכם במכירה "${auctionTitle}" עודכנה: ${statusHe}.${extra}\n${url}\n\n—\n\nYour registration for "${auctionTitle}" was updated: ${statusEn}.${extra}\n${url}`,
    };
  },
};

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
