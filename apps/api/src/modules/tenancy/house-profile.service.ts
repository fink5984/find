/**
 * House profile (Phase 04.5): one place that maps, validates and updates the profile of an
 * auction house, used by both the house workspace (house.settings) and platform administration
 * (platform.houses). Logo and cover are READY media assets of the same house (DB-enforced).
 */
import { Injectable } from "@nestjs/common";
import type { ManageHouseDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { MediaUrlService } from "../media/media-url.service.js";
import { MediaService } from "../media/media.service.js";
import { SettingsService } from "../settings/settings.service.js";

export const houseProfileSelect = {
  id: true,
  slug: true,
  name: true,
  description: true,
  city: true,
  countryCode: true,
  timezone: true,
  websiteUrl: true,
  defaultCurrency: true,
  publicationStatus: true,
  status: true,
  addressLine: true,
  postalCode: true,
  contactEmail: true,
  contactPhone: true,
  isExternalHistorical: true,
  logoAsset: { select: { id: true, displayKey: true, status: true } },
  coverAsset: { select: { id: true, displayKey: true, status: true } },
} as const satisfies Prisma.AuctionHouseSelect;

export type HouseProfileRow = Prisma.AuctionHouseGetPayload<{ select: typeof houseProfileSelect }>;

export interface HouseProfileInput {
  name?: string;
  description?: string | null;
  city?: string | null;
  countryCode?: string | null;
  timezone?: string;
  websiteUrl?: string | null;
  defaultCurrency?: string;
  publicationStatus?: "DRAFT" | "PUBLISHED";
  addressLine?: string | null;
  postalCode?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  logoAssetId?: string | null;
  coverAssetId?: string | null;
}

@Injectable()
export class HouseProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly urls: MediaUrlService,
    private readonly media: MediaService,
    private readonly settings: SettingsService,
  ) {}

  toDto(h: HouseProfileRow): ManageHouseDto {
    const img = (a: { id: string; displayKey: string | null; status: string } | null) => (a && a.status === "READY" && a.displayKey ? { assetId: a.id, url: this.urls.url(a.displayKey) } : null);
    return {
      id: h.id,
      slug: h.slug,
      name: h.name,
      description: h.description,
      city: h.city,
      countryCode: h.countryCode,
      timezone: h.timezone,
      websiteUrl: h.websiteUrl,
      defaultCurrency: h.defaultCurrency,
      publicationStatus: h.publicationStatus,
      status: h.status,
      logo: img(h.logoAsset),
      cover: img(h.coverAsset),
      addressLine: h.addressLine,
      postalCode: h.postalCode,
      contactEmail: h.contactEmail,
      contactPhone: h.contactPhone,
      isHistorical: h.isExternalHistorical,
    };
  }

  async get(houseId: string): Promise<ManageHouseDto> {
    const h = await this.prisma.client.auctionHouse.findUnique({ where: { id: houseId }, select: houseProfileSelect });
    if (!h) throw notFound("House");
    return this.toDto(h);
  }

  /** Validates platform restrictions and asset ownership, then writes and audits the change. */
  async update(houseId: string, input: HouseProfileInput & { slug?: string }, actorUserId: string, requestId: string | null, action: string): Promise<ManageHouseDto> {
    if (input.defaultCurrency !== undefined) {
      const supported = await this.settings.platform<string[]>("platform.supportedCurrencies");
      if (!supported.includes(input.defaultCurrency)) throw invalid("defaultCurrency", "NOT_IN_SUPPORTED_LIST");
    }
    for (const field of ["logoAssetId", "coverAssetId"] as const) {
      const id = input[field];
      if (!id) continue;
      const asset = await this.prisma.client.mediaAsset.findFirst({ where: { id, houseId, status: "READY" }, select: { id: true } });
      if (!asset) throw invalid(field, "ASSET_NOT_READY");
    }
    const before = await this.prisma.client.auctionHouse.findUnique({ where: { id: houseId }, select: houseProfileSelect });
    if (!before) throw notFound("House");
    try {
      const row = await this.prisma.client.auctionHouse.update({ where: { id: houseId }, data: { ...input }, select: houseProfileSelect });
      const changed = Object.keys(input).filter((k) => JSON.stringify((before as Record<string, unknown>)[k] ?? null) !== JSON.stringify((input as Record<string, unknown>)[k] ?? null));
      // Profile fields are public business information; the audit keeps which fields changed (values of the public status are kept).
      await this.audit.record({ actorUserId, houseId, action, targetType: "auction_house", targetId: houseId, requestId, metadata: { fields: changed, ...(input.publicationStatus !== undefined && input.publicationStatus !== before.publicationStatus ? { publicationStatus: { previous: before.publicationStatus, next: input.publicationStatus } } : {}) } });
      return this.toDto(row);
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw conflict("SLUG_TAKEN");
      throw error;
    }
  }

  /** Uploads (multipart) and sets the logo or cover in one step. Rejected images are reported, nothing is changed. */
  async uploadImage(houseId: string, kind: "logo" | "cover", file: { originalname: string; buffer: Buffer; size: number; mimetype?: string } | undefined, actorUserId: string, requestId: string | null, actionPrefix: string): Promise<ManageHouseDto> {
    if (!file) throw invalid("file", "REQUIRED");
    const asset = await this.media.ingestImage(houseId, actorUserId, file);
    if (asset.status !== "READY") throw invalid("file", asset.rejectReason ?? "PROCESSING_FAILED");
    await this.prisma.client.auctionHouse.update({ where: { id: houseId }, data: kind === "logo" ? { logoAssetId: asset.id } : { coverAssetId: asset.id } });
    await this.audit.record({ actorUserId, houseId, action: `${actionPrefix}_${kind}_uploaded`, targetType: "media_asset", targetId: asset.id, requestId });
    return this.get(houseId);
  }

  async clearImage(houseId: string, kind: "logo" | "cover", actorUserId: string, requestId: string | null, actionPrefix: string): Promise<ManageHouseDto> {
    await this.prisma.client.auctionHouse.update({ where: { id: houseId }, data: kind === "logo" ? { logoAssetId: null } : { coverAssetId: null } });
    await this.audit.record({ actorUserId, houseId, action: `${actionPrefix}_${kind}_removed`, targetType: "auction_house", targetId: houseId, requestId });
    return this.get(houseId);
  }
}
