#!/usr/bin/env node
/**
 * Generates the local placeholder lot images used by the seed
 * (apps/web/public/media/placeholders/<kind>-<a|b|c>.svg).
 *
 * Original, flat vector illustrations created for this project — no third-party imagery.
 * Re-run with: node scripts/generate-placeholders.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(import.meta.dirname, "../apps/web/public/media/placeholders");
mkdirSync(out, { recursive: true });

const INK = "#3b3630";
const shadow = (cx = 200, cy = 256, rx = 92) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="11" fill="#2a241e" opacity=".14"/>`;

const DRAWINGS = {
  vase: () => `${shadow()}
    <path d="M168 64h64v14c0 10-6 16-6 24 24 14 50 44 50 86 0 44-34 66-76 66s-76-22-76-66c0-42 26-72 50-86 0-8-6-14-6-24z" fill="#b59a72" stroke="#7a6449" stroke-width="2"/>
    <path d="M136 168c40 14 88 14 128 0" fill="none" stroke="#6f5a42" stroke-width="5" opacity=".55"/>
    <path d="M140 196c38 12 82 12 120 0" fill="none" stroke="#6f5a42" stroke-width="2" opacity=".45"/>
    <ellipse cx="200" cy="64" rx="32" ry="7" fill="#5d4c3a"/>`,
  bowl: () => `${shadow(200, 232, 110)}
    <path d="M84 150h232c0 50-48 84-116 84S84 200 84 150z" fill="#7d9aa6" stroke="#4e6a76" stroke-width="2"/>
    <ellipse cx="200" cy="150" rx="116" ry="20" fill="#c9d8dc" stroke="#4e6a76" stroke-width="2"/>
    <ellipse cx="200" cy="152" rx="92" ry="12" fill="#a9c0c7"/>
    <path d="M110 176c56 18 124 18 180 0" fill="none" stroke="#3e5862" stroke-width="3" opacity=".5"/>`,
  book: () => `${shadow(200, 252, 128)}
    <g transform="rotate(-4 200 150)">
      <rect x="70" y="54" width="260" height="190" rx="6" fill="#5b3f2d"/>
      <path d="M82 62q58-8 118 8 60-16 118-8v172q-58-8-118 8-60-16-118-8z" fill="#ead8ae" stroke="#a88b5f"/>
      <path d="M200 70v172" stroke="#8f7650" stroke-width="2"/>
      <g stroke="#8a7350" stroke-width="1.6" opacity=".7">
        ${Array.from({ length: 12 }, (_, i) => `<path d="M98 ${92 + i * 11}h84M218 ${92 + i * 11}h84"/>`).join("")}
      </g>
    </g>`,
  watch: () => `${shadow(200, 262, 70)}
    <rect x="172" y="20" width="56" height="260" rx="14" fill="#8e969b"/>
    ${Array.from({ length: 11 }, (_, i) => `<path d="M172 ${36 + i * 22}h56" stroke="#6f777c" stroke-width="2"/>`).join("")}
    <circle cx="200" cy="150" r="70" fill="#c7ccce" stroke="#5f676c" stroke-width="3"/>
    <circle cx="200" cy="150" r="56" fill="#22282c"/>
    ${Array.from({ length: 12 }, (_, i) => `<path d="M200 100v8" stroke="#e4dcc4" stroke-width="3" transform="rotate(${i * 30} 200 150)"/>`).join("")}
    <path d="M200 150l-20-20M200 150l28-34" stroke="#eee5cc" stroke-width="4" stroke-linecap="round"/>
    <rect x="268" y="142" width="12" height="16" rx="3" fill="#9aa1a5"/>`,
  painting: () => `${shadow(200, 262, 124)}
    <rect x="72" y="40" width="256" height="210" fill="#7a5a32"/>
    <rect x="88" y="56" width="224" height="178" fill="#e9dcbc"/>
    <path d="M88 186l58-52 44 34 52-60 70 70v56H88z" fill="#7f9475"/>
    <path d="M88 206l74-38 62 30 88-26v62H88z" fill="#5f7657"/>
    <circle cx="262" cy="96" r="16" fill="#d9a05b"/>`,
  print: () => `${shadow(200, 262, 118)}
    <rect x="86" y="34" width="228" height="222" fill="#fbf8f1" stroke="#cfc5b1" stroke-width="2"/>
    <rect x="112" y="60" width="176" height="150" fill="#203951"/>
    <circle cx="170" cy="120" r="34" fill="#d98c4e"/>
    <rect x="196" y="122" width="70" height="70" fill="#e7d3a3"/>
    <path d="M118 230h64M240 230h44" stroke="#8a8174" stroke-width="2"/>`,
  chair: () => `${shadow(200, 266, 96)}
    <path d="M138 52h124v20H138z" fill="#9b6b3f"/>
    <path d="M144 72h12v90h-12zM244 72h12v90h-12z" fill="#8a5d35"/>
    <path d="M152 92h96M152 116h96M152 140h96" stroke="#8a5d35" stroke-width="6"/>
    <path d="M118 160h164v18H118z" fill="#c5a26e"/>
    <path d="M126 178h12l-6 84h-10zM262 178h12l4 84h-10zM150 178h10v70h-8zM240 178h10l-2 70h-8z" fill="#7a5130"/>`,
  lamp: () => `${shadow(200, 262, 70)}
    <path d="M150 66h100l26 70H124z" fill="#c9a24d" stroke="#8c6c26" stroke-width="2"/>
    <path d="M196 136h8v104h-8z" fill="#9c7a33"/>
    <ellipse cx="200" cy="246" rx="52" ry="10" fill="#9c7a33"/>
    <path d="M204 170l40-22" stroke="#9c7a33" stroke-width="5" stroke-linecap="round"/>`,
  ring: () => `${shadow(200, 236, 74)}
    <ellipse cx="200" cy="178" rx="70" ry="58" fill="none" stroke="#c8a24f" stroke-width="16"/>
    <ellipse cx="200" cy="178" rx="70" ry="58" fill="none" stroke="#e5c979" stroke-width="4"/>
    <circle cx="200" cy="112" r="30" fill="#2f4f8a" stroke="#c8a24f" stroke-width="5"/>
    ${Array.from({ length: 8 }, (_, i) => `<circle cx="${200 + 38 * Math.cos((i * Math.PI) / 4)}" cy="${112 + 38 * Math.sin((i * Math.PI) / 4)}" r="6" fill="#f2f2ee" stroke="#b8b8b0"/>`).join("")}
    <path d="M188 100l10-8 14 12" stroke="#a9c1ec" stroke-width="3" fill="none"/>`,
  coin: () => `${shadow(200, 244, 84)}
    <circle cx="200" cy="150" r="88" fill="#a9a8a2" stroke="#76756f" stroke-width="3"/>
    <circle cx="200" cy="150" r="74" fill="none" stroke="#86857f" stroke-width="2" stroke-dasharray="3 5"/>
    <path d="M176 108c22-10 52 0 56 26 4 30-24 52-50 46-10-2-18-10-20-20 14 8 34 2 38-14 4-18-14-30-24-38z" fill="#86857f"/>
    <circle cx="200" cy="150" r="88" fill="none" stroke="#cfcec8" stroke-width="2" opacity=".6"/>`,
  map: () => `${shadow(200, 262, 128)}
    <path d="M74 52l84 16 84-16 84 16v190l-84-16-84 16-84-16z" fill="#eadcb7" stroke="#a88f62" stroke-width="2"/>
    <path d="M158 68v190M242 52v190" stroke="#c4ad7f" stroke-width="2"/>
    <path d="M96 210c30-36 30-80 70-102s60-10 90 10 40 52 50 66" fill="none" stroke="#6b8aa0" stroke-width="10" opacity=".55"/>
    <path d="M98 108c22 6 40 0 54-10M250 196c18 6 36 2 52-8" stroke="#8a6f45" stroke-width="2" fill="none"/>
    <circle cx="214" cy="134" r="5" fill="#b72d37"/>`,
  candlestick: () => `${shadow(200, 262, 96)}
    ${[150, 250]
      .map(
        (x) => `
      <rect x="${x - 6}" y="30" width="12" height="26" rx="5" fill="#f3ead4"/>
      <path d="M${x} 18c6 6 6 12 0 14-6-2-6-8 0-14z" fill="#e3a447"/>
      <path d="M${x - 22} 58h44l-10 14h-24z" fill="#c9ccce"/>
      <path d="M${x - 8} 72h16v120h-16z" fill="#b7bbbe"/>
      <path d="M${x - 14} 120h28M${x - 14} 160h28" stroke="#8e9396" stroke-width="5"/>
      <path d="M${x - 40} 252c4-36 22-56 40-60 18 4 36 24 40 60z" fill="#c9ccce" stroke="#8e9396" stroke-width="2"/>`,
      )
      .join("")}`,
};

const VARIANTS = {
  a: { bg: "#e8e3da", transform: "" },
  b: { bg: "#eee5d6", transform: "translate(200 150) scale(1.18) translate(-200 -150)" },
  c: { bg: "#e2e4df", transform: "translate(200 150) scale(0.86) rotate(-6) translate(-200 -150)" },
};

let count = 0;
for (const [kind, draw] of Object.entries(DRAWINGS)) {
  for (const [variant, { bg, transform }] of Object.entries(VARIANTS)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="1200" height="900" role="img" aria-label="${kind} placeholder">
  <rect width="400" height="300" fill="${bg}"/>
  <g stroke-linejoin="round" color="${INK}"${transform ? ` transform="${transform}"` : ""}>${draw()}</g>
</svg>
`;
    writeFileSync(path.join(out, `${kind}-${variant}.svg`), svg.replace(/\n\s+\n/g, "\n"));
    count++;
  }
}
console.warn(`wrote ${count} placeholder images to ${path.relative(process.cwd(), out)}`);
