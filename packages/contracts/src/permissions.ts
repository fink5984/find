/**
 * Role-based permissions for auction-house workspaces.
 *
 * The API is the ONLY enforcer (server-side guards). The web app uses this matrix purely to
 * hide controls a user cannot use. Never trust a client-side check.
 */

export const HOUSE_ROLES = ["OWNER", "MANAGER", "CATALOG_EDITOR", "AUCTIONEER", "SUPPORT", "READ_ONLY"] as const;
export type HouseRole = (typeof HOUSE_ROLES)[number];

export const PERMISSIONS = [
  "house.view", // see the workspace (dashboard, lists)
  "house.settings", // edit the house profile
  "team.view",
  "team.manage", // invite / change roles / remove (only roles strictly below one's own)
  "auction.edit", // create and edit auctions and their settings
  "auction.publish", // publish / schedule / cancel / archive
  "catalog.view",
  "catalog.edit", // lots, bulk edits, images
  "catalog.import",
  "media.upload",
  "bidders.view",
  "bidders.review", // approve / decline / limits / suspend
  "audit.view",
  // Package 03: auction engine
  "auction.operate", // execution transitions: pre-bidding, start/pause/resume, open/close/pass lots
  "auction.rules", // create a new version of the bidding rules / increment schedules
  "auction.correct", // high-risk: administrative corrections and reserve overrides
  "bidding.confidential", // see proxy maximums and reserve state of live lots
  // Package 04: live auction studio
  "live.view", // open the clerk studio / auctioneer view read-only
  "live.manage", // create and configure sessions, staff, queue, paddles, phone assignments, hall displays
  "live.floor_bid", // enter floor (paddle) bids for registered, approved bidders
  "live.phone_bid", // enter telephone bids for assigned, approved bidders
  "live.broadcast", // publish audio/video and start/stop the broadcast
  "live.ingress", // generate, read and rotate OBS ingress credentials (secrets)
  "live.supervise", // take over operator control without a handover
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL: readonly Permission[] = PERMISSIONS;

export const ROLE_PERMISSIONS: Record<HouseRole, readonly Permission[]> = {
  OWNER: ALL,
  MANAGER: ALL,
  CATALOG_EDITOR: ["house.view", "team.view", "auction.edit", "catalog.view", "catalog.edit", "catalog.import", "media.upload", "bidders.view"],
  AUCTIONEER: ["house.view", "team.view", "catalog.view", "bidders.view", "auction.operate", "bidding.confidential", "live.view", "live.floor_bid", "live.phone_bid", "live.broadcast"],
  SUPPORT: ["house.view", "team.view", "catalog.view", "bidders.view", "bidders.review", "live.view", "live.phone_bid"],
  READ_ONLY: ["house.view", "catalog.view", "bidders.view"],
};

/** Higher rank = more authority. Used for "may only manage roles strictly below your own". */
export const ROLE_RANK: Record<HouseRole, number> = {
  OWNER: 100,
  MANAGER: 80,
  CATALOG_EDITOR: 40,
  AUCTIONEER: 40,
  SUPPORT: 30,
  READ_ONLY: 10,
};

export function hasPermission(role: HouseRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * Whether `actor` may grant `target` to someone else. Owners are created only by platform
 * administrators (initial owner invitation), so nobody can grant OWNER inside a house.
 */
export function canAssignRole(actor: HouseRole, target: HouseRole): boolean {
  if (target === "OWNER") return false;
  if (!hasPermission(actor, "team.manage")) return false;
  return ROLE_RANK[actor] > ROLE_RANK[target];
}

/** Whether `actor` may change or remove a member who currently holds `memberRole`. */
export function canManageMember(actor: HouseRole, memberRole: HouseRole): boolean {
  return hasPermission(actor, "team.manage") && ROLE_RANK[actor] > ROLE_RANK[memberRole];
}
