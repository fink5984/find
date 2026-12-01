import path from "node:path";
import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

/**
 * Note: the same-origin API proxy (/api/*, /media/u/*) is implemented as Route Handlers
 * (src/app/api/[...path], src/app/media/u/[...path]) rather than `rewrites()`, because rewrite
 * destinations are fixed at build time while API_INTERNAL_URL must be configurable at runtime.
 */
const config: NextConfig = {
  // A second local server (visual QA) can build into its own folder without touching `.next`.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  // The design system ships TypeScript source.
  transpilePackages: ["@find/ui"],
  turbopack: { root: path.resolve(process.cwd(), "../..") },
  async redirects() {
    return [
      // Hebrew is the default locale.
      { source: "/", destination: "/he", permanent: false },
      // Phase 04.6: management moved out of the public site into /{locale}/management.
      { source: "/:locale(he|en)/admin", destination: "/:locale/management/platform", permanent: false },
      { source: "/:locale(he|en)/admin/:path*", destination: "/:locale/management/platform/:path*", permanent: false },
      { source: "/:locale(he|en)/manage", destination: "/:locale/management", permanent: false },
      { source: "/:locale(he|en)/manage/:path+", destination: "/:locale/management/houses/:path+", permanent: false },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The private preview is framed by the workspace (desktop / mobile frames) on the same origin.
      { source: "/:locale/preview/:path*", headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }] },
    ];
  },
};

export default config;
