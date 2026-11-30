/**
 * Typed, persistent settings (Phase 04.5). The registry in @find/contracts (settings.ts) is the
 * only source of keys, types, defaults, scopes and edit rights; this service stores values,
 * resolves inheritance (platform → house), enforces platform restrictions and keeps an
 * append-only version history plus an audit event for every change.
 *
 * Concurrency: every stored row carries a version. A change must name the version it was based on
 * (0 = nothing stored); a mismatch is a 409 SETTING_VERSION_CONFLICT and nothing is written (the
 * whole batch is one transaction). Reads are cached per instance for SETTINGS_CACHE_SECONDS and
 * invalidated locally on write.
 */
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  constraintIssue,
  resolveHouse,
  resolvePlatform,
  settingDefinition,
  settingsFor,
  SETTINGS_CACHE_SECONDS,
  settingTypeIssue,
  type PageDto,
  type SettingDefinition,
  type SettingEntryDto,
  type SettingHistoryDto,
  type SettingScope,
  type SettingSource,
  type SettingsUpdateInput,
  type SettingValue,
} from "@find/contracts";
import { type Prisma } from "@find/db";
import { ApiException, forbidden, invalid, validationFailed } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { uuidv7 } from "../auction-engine/infrastructure/ids.js";
import { AuditService } from "../audit/audit.service.js";

type Db = PrismaService["client"] | Prisma.TransactionClient;

interface StoredRow {
  value: SettingValue;
  version: number;
  updatedAt: Date;
  updatedById: string | null;
}

type PlatformEffective = Map<string, { value: SettingValue; source: SettingSource }>;

export function versionConflict(key: string): ApiException {
  return new ApiException(HttpStatus.CONFLICT, "CONFLICT", "SETTING_VERSION_CONFLICT", [{ field: key, issue: "VERSION_CONFLICT" }]);
}

@Injectable()
export class SettingsService {
  private platformCache: { at: number; rows: Map<string, StoredRow> } | null = null;
  private readonly houseCache = new Map<string, { at: number; rows: Map<string, StoredRow> }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private fresh(at: number): boolean {
    return Date.now() - at < SETTINGS_CACHE_SECONDS * 1000;
  }

  /* ---------------------------------------------------------------- */
  /* Reads                                                             */
  /* ---------------------------------------------------------------- */

  private async platformRows(db?: Db): Promise<Map<string, StoredRow>> {
    if (!db && this.platformCache && this.fresh(this.platformCache.at)) return this.platformCache.rows;
    const rows = await (db ?? this.prisma.client).platformSetting.findMany();
    const map = new Map<string, StoredRow>();
    // Rows whose key left the registry (or whose stored value no longer type-checks) are ignored.
    for (const r of rows) {
      const def = settingDefinition(r.key);
      if (def?.scope === "PLATFORM" && settingTypeIssue(def, r.value) === null) map.set(r.key, { value: r.value as SettingValue, version: r.version, updatedAt: r.updatedAt, updatedById: r.updatedById });
    }
    if (!db) this.platformCache = { at: Date.now(), rows: map };
    return map;
  }

  private async houseRows(houseId: string, db?: Db): Promise<Map<string, StoredRow>> {
    const hit = this.houseCache.get(houseId);
    if (!db && hit && this.fresh(hit.at)) return hit.rows;
    const rows = await (db ?? this.prisma.client).houseSetting.findMany({ where: { houseId } });
    const map = new Map<string, StoredRow>();
    for (const r of rows) {
      const def = settingDefinition(r.key);
      if (def?.scope === "HOUSE" && settingTypeIssue(def, r.value) === null) map.set(r.key, { value: r.value as SettingValue, version: r.version, updatedAt: r.updatedAt, updatedById: r.updatedById });
    }
    if (!db) {
      if (this.houseCache.size > 2000) this.houseCache.clear();
      this.houseCache.set(houseId, { at: Date.now(), rows: map });
    }
    return map;
  }

  async platformEffective(db?: Db): Promise<PlatformEffective> {
    const rows = await this.platformRows(db);
    return resolvePlatform(new Map([...rows].map(([k, r]) => [k, r.value])));
  }

  /** Effective value of one platform setting (typed by the caller). */
  async platform<T extends SettingValue>(key: string, db?: Db): Promise<T> {
    const def = settingDefinition(key);
    if (def?.scope !== "PLATFORM") throw new Error(`Unknown platform setting ${key}`);
    return (await this.platformEffective(db)).get(key)!.value as T;
  }

  async houseEffective(houseId: string, db?: Db) {
    const [platform, rows] = await Promise.all([this.platformEffective(db), this.houseRows(houseId, db)]);
    return resolveHouse(platform, new Map([...rows].map(([k, r]) => [k, r.value])));
  }

  /** Effective value of one house setting (house value → inherited platform value → default). */
  async house<T extends SettingValue>(houseId: string, key: string, db?: Db): Promise<T> {
    const def = settingDefinition(key);
    if (def?.scope !== "HOUSE") throw new Error(`Unknown house setting ${key}`);
    return (await this.houseEffective(houseId, db)).get(key)!.value as T;
  }

  /**
   * Display name for emails sent on behalf of a house, or null. The platform restriction
   * (notifications.houseSenderNameAllowed) is applied by the effective-value resolution.
   */
  async senderName(houseId: string): Promise<string | null> {
    return this.house<string | null>(houseId, "notifications.senderName");
  }

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (!unique.length) return new Map();
    const users = await this.prisma.client.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  async platformEntries(mayEdit: (def: SettingDefinition) => boolean): Promise<SettingEntryDto[]> {
    const rows = await this.platformRows(this.prisma.client);
    const eff = resolvePlatform(new Map([...rows].map(([k, r]) => [k, r.value])));
    const names = await this.names([...rows.values()].map((r) => r.updatedById));
    return settingsFor("PLATFORM").map((d) => {
      const row = rows.get(d.key);
      const e = eff.get(d.key)!;
      return {
        key: d.key,
        scope: d.scope,
        group: d.group,
        type: d.type,
        value: e.value,
        source: e.source,
        defaultValue: d.default,
        version: row?.version ?? 0,
        editable: mayEdit(d),
        application: d.application,
        restartRequired: false,
        restricted: false,
        updatedAt: row?.updatedAt.toISOString() ?? null,
        updatedBy: row?.updatedById && names.has(row.updatedById) ? { name: names.get(row.updatedById)! } : null,
      };
    });
  }

  async houseEntries(houseId: string, mayEdit: (def: SettingDefinition) => boolean, filter: (def: SettingDefinition) => boolean = () => true): Promise<SettingEntryDto[]> {
    const rows = await this.houseRows(houseId, this.prisma.client);
    const platform = await this.platformEffective(this.prisma.client);
    const eff = resolveHouse(platform, new Map([...rows].map(([k, r]) => [k, r.value])));
    const names = await this.names([...rows.values()].map((r) => r.updatedById));
    return settingsFor("HOUSE")
      .filter(filter)
      .map((d) => {
        const row = rows.get(d.key);
        const e = eff.get(d.key)!;
        return {
          key: d.key,
          scope: d.scope,
          group: d.group,
          type: d.type,
          value: e.value,
          source: e.source,
          defaultValue: e.inherited,
          version: row?.version ?? 0,
          editable: mayEdit(d),
          application: d.application,
          restartRequired: false,
          restricted: e.overriddenButRestricted,
          updatedAt: row?.updatedAt.toISOString() ?? null,
          updatedBy: row?.updatedById && names.has(row.updatedById) ? { name: names.get(row.updatedById)! } : null,
        };
      });
  }

  /* ---------------------------------------------------------------- */
  /* Writes                                                            */
  /* ---------------------------------------------------------------- */

  /**
   * Applies a batch of changes atomically. `mayEdit` decides edit rights per definition (the
   * controller derives it from platform or house permissions); a forbidden key fails the batch.
   */
  async update(scope: SettingScope, houseId: string | null, input: SettingsUpdateInput, actorUserId: string, requestId: string | null, mayEdit: (def: SettingDefinition) => boolean): Promise<void> {
    if (!Array.isArray(input.changes) || input.changes.length === 0) throw invalid("changes", "REQUIRED");
    if (input.changes.length > 60) throw invalid("changes", "TOO_MANY");
    const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) || null : null;
    const seen = new Set<string>();
    const issues: { field: string; issue: string }[] = [];
    const prepared: { def: SettingDefinition; reset: boolean; value: SettingValue; expectedVersion: number }[] = [];

    for (const c of input.changes) {
      const def = typeof c?.key === "string" ? settingDefinition(c.key) : undefined;
      if (!def || def.scope !== scope) {
        issues.push({ field: String(c?.key ?? "key"), issue: "UNKNOWN_SETTING" });
        continue;
      }
      if (seen.has(def.key)) {
        issues.push({ field: def.key, issue: "DUPLICATE_CHANGE" });
        continue;
      }
      seen.add(def.key);
      if (!Number.isInteger(c.expectedVersion) || c.expectedVersion < 0) {
        issues.push({ field: def.key, issue: "EXPECTED_VERSION_REQUIRED" });
        continue;
      }
      const reset = c.reset === true;
      const value = (reset ? null : (c.value ?? null)) as SettingValue;
      if (!reset) {
        if (c.value === undefined) {
          issues.push({ field: def.key, issue: "VALUE_REQUIRED" });
          continue;
        }
        const t = settingTypeIssue(def, value);
        if (t) {
          issues.push({ field: def.key, issue: t });
          continue;
        }
      }
      prepared.push({ def, reset, value, expectedVersion: c.expectedVersion });
    }
    if (issues.length) throw validationFailed(issues);
    // Edit rights are checked after shape validation, before touching the database.
    if (prepared.some((p) => !mayEdit(p.def))) throw forbidden("SETTING_NOT_EDITABLE");
    await this.checkReferences(houseId, prepared);

    await this.prisma.client.$transaction(async (tx) => {
      // Serialise writers of the same scope so cross-setting restrictions are checked against a stable state.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${scope === "PLATFORM" ? "settings:platform" : `settings:house:${houseId}`}))`;
      const rows = scope === "PLATFORM" ? await this.platformRows(tx) : await this.houseRows(houseId!, tx);

      for (const p of prepared) {
        const current = rows.get(p.def.key);
        if ((current?.version ?? 0) !== p.expectedVersion) throw versionConflict(p.def.key);
      }

      // Cross-setting restrictions, evaluated on the resulting state.
      const nextValues = new Map([...rows].map(([k, r]) => [k, r.value]));
      for (const p of prepared) {
        if (p.reset) nextValues.delete(p.def.key);
        else nextValues.set(p.def.key, p.value);
      }
      if (scope === "PLATFORM") {
        const eff = resolvePlatform(nextValues);
        const get = (k: string) => eff.get(k)?.value ?? null;
        // The whole platform configuration must stay consistent (e.g. the default premium may not exceed the maximum).
        for (const d of settingsFor("PLATFORM")) {
          const issue = constraintIssue(d, eff.get(d.key)!.value, get);
          if (issue) throw invalid(d.key, issue);
        }
      } else {
        const platform = await this.platformEffective(tx);
        const get = (k: string) => platform.get(k)?.value ?? null;
        for (const p of prepared) {
          if (p.reset) continue;
          const issue = constraintIssue(p.def, p.value, get);
          if (issue) throw invalid(p.def.key, issue);
        }
      }

      for (const p of prepared) {
        const current = rows.get(p.def.key);
        let written = 0;
        let newVersion = 0;
        if (p.reset) {
          if (!current) continue; // nothing stored: reset is a no-op
          written =
            scope === "PLATFORM"
              ? await tx.$executeRaw`DELETE FROM platform_setting WHERE key = ${p.def.key} AND version = ${p.expectedVersion}`
              : await tx.$executeRaw`DELETE FROM house_setting WHERE house_id = ${houseId}::uuid AND key = ${p.def.key} AND version = ${p.expectedVersion}`;
        } else if (!current) {
          newVersion = 1;
          written =
            scope === "PLATFORM"
              ? await tx.$executeRaw`INSERT INTO platform_setting (key, value, version, updated_by_id, updated_at) VALUES (${p.def.key}, ${JSON.stringify(p.value)}::jsonb, 1, ${actorUserId}::uuid, now()) ON CONFLICT (key) DO NOTHING`
              : await tx.$executeRaw`INSERT INTO house_setting (house_id, key, value, version, updated_by_id, updated_at) VALUES (${houseId}::uuid, ${p.def.key}, ${JSON.stringify(p.value)}::jsonb, 1, ${actorUserId}::uuid, now()) ON CONFLICT (house_id, key) DO NOTHING`;
        } else {
          if (JSON.stringify(current.value) === JSON.stringify(p.value)) continue; // unchanged: no new version
          newVersion = p.expectedVersion + 1;
          written =
            scope === "PLATFORM"
              ? await tx.$executeRaw`UPDATE platform_setting SET value = ${JSON.stringify(p.value)}::jsonb, version = version + 1, updated_by_id = ${actorUserId}::uuid, updated_at = now() WHERE key = ${p.def.key} AND version = ${p.expectedVersion}`
              : await tx.$executeRaw`UPDATE house_setting SET value = ${JSON.stringify(p.value)}::jsonb, version = version + 1, updated_by_id = ${actorUserId}::uuid, updated_at = now() WHERE house_id = ${houseId}::uuid AND key = ${p.def.key} AND version = ${p.expectedVersion}`;
        }
        if (written !== 1) throw versionConflict(p.def.key);
        const redacted = p.def.audit === "REDACTED";
        await tx.settingChange.create({
          data: {
            id: uuidv7(),
            scope,
            houseId,
            key: p.def.key,
            version: newVersion,
            previousValue: redacted || !current ? undefined : (current.value as Prisma.InputJsonValue),
            newValue: redacted || p.reset ? undefined : (p.value as Prisma.InputJsonValue),
            isReset: p.reset,
            redacted,
            reason,
            actorUserId,
            requestId,
          },
        });
      }
      await this.audit.record(
        {
          actorUserId,
          houseId,
          action: scope === "PLATFORM" ? "settings.platform_updated" : "settings.house_updated",
          targetType: scope === "PLATFORM" ? "platform_settings" : "house_settings",
          targetId: houseId,
          requestId,
          metadata: {
            reason,
            changes: prepared.map((p) => ({
              key: p.def.key,
              reset: p.reset,
              ...(p.def.audit === "VALUES" ? { previous: rows.get(p.def.key)?.value ?? null, next: p.reset ? null : p.value } : { redacted: true }),
            })),
          },
        },
        tx,
      );
    });
    this.invalidate(scope, houseId);
  }

  invalidate(scope: SettingScope, houseId: string | null): void {
    if (scope === "PLATFORM") {
      this.platformCache = null;
      this.houseCache.clear(); // house effective values inherit from the platform
    } else if (houseId) this.houseCache.delete(houseId);
  }

  /** References must point at objects the scope may use (house schedule, platform asset of the right purpose). */
  private async checkReferences(houseId: string | null, prepared: { def: SettingDefinition; reset: boolean; value: SettingValue }[]): Promise<void> {
    for (const p of prepared) {
      if (p.reset || p.def.type.kind !== "ref" || p.value === null) continue;
      const id = p.value as string;
      if (p.def.type.ref === "incrementSchedule") {
        const s = houseId ? await this.prisma.client.bidIncrementSchedule.findFirst({ where: { id, houseId }, select: { id: true } }) : null;
        if (!s) throw invalid(p.def.key, "UNKNOWN_SCHEDULE");
      } else {
        const purpose = p.def.key === "platform.faviconAssetId" ? "FAVICON" : "LOGO";
        const a = await this.prisma.client.platformAsset.findFirst({ where: { id, purpose }, select: { id: true } });
        if (!a) throw invalid(p.def.key, "UNKNOWN_ASSET");
      }
    }
  }

  async history(scope: SettingScope, houseId: string | null, q: { key?: string; page: number; pageSize: number }): Promise<PageDto<SettingHistoryDto>> {
    const where: Prisma.SettingChangeWhereInput = { scope, houseId, ...(q.key ? { key: q.key } : {}) };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.settingChange.count({ where }),
      this.prisma.client.settingChange.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...skipTake(q.page, q.pageSize) }),
    ]);
    const ids = [...new Set(rows.map((r) => r.actorUserId).filter((x): x is string => Boolean(x)))];
    const users = ids.length ? await this.prisma.client.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    return toPage(
      rows.map((r) => ({
        id: r.id,
        key: r.key,
        version: r.version,
        previousValue: r.redacted ? undefined : ((r.previousValue as SettingValue | null) ?? null),
        newValue: r.redacted ? undefined : r.isReset ? undefined : ((r.newValue as SettingValue | null) ?? null),
        reset: r.isReset,
        reason: r.reason,
        actor: r.actorUserId && byId.has(r.actorUserId) ? { name: byId.get(r.actorUserId)!.name, email: byId.get(r.actorUserId)!.email } : null,
        requestId: r.requestId,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
      q.page,
      q.pageSize,
    );
  }
}
