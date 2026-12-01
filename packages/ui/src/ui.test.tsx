import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Art, Badge, buttonClass, FilterChips, LotCard, Pagination, pageWindow, PriceLine, SaleResult } from "./index";

describe("pageWindow", () => {
  it("lists all pages when few", () => {
    expect(pageWindow(1, 5)).toEqual([1, 2, 3, 4, 5]);
  });
  it("collapses distant pages into gaps", () => {
    expect(pageWindow(10, 20)).toEqual([1, "gap", 9, 10, 11, "gap", 20]);
    expect(pageWindow(1, 20)).toEqual([1, 2, "gap", 20]);
    expect(pageWindow(3, 20)).toEqual([1, 2, 3, 4, "gap", 20]);
  });
});

describe("buttonClass", () => {
  it("composes variants", () => {
    expect(buttonClass()).toBe("f-btn");
    expect(buttonClass({ variant: "outline", size: "sm", block: true })).toBe("f-btn f-btn--outline f-btn--sm f-btn--block");
  });
});

describe("components", () => {
  it("Badge always renders visible text plus a shape mark", () => {
    const html = renderToStaticMarkup(<Badge tone="live">Open now</Badge>);
    expect(html).toContain("Open now");
    expect(html).toContain('class="f-badge__mark" aria-hidden="true"');
  });

  it("FilterChips marks the active option with aria-current", () => {
    const html = renderToStaticMarkup(
      <FilterChips
        label="Categories"
        options={[
          { key: "a", href: "/a", label: "All", active: true },
          { key: "b", href: "/b", label: "Books" },
        ]}
      />,
    );
    expect(html).toContain('href="/a" class="f-chip" aria-current="true"');
    expect(html).not.toContain('href="/b" class="f-chip" aria-current');
  });

  it("LotCard has exactly one link, a decorative image and the lot number once", () => {
    const html = renderToStaticMarkup(
      <LotCard
        href="/lot/1"
        title="Vase"
        image={{ url: "/v.svg", width: 4, height: 3, alt: "Vase" }}
        lotLabel="Lot 1"
        kicker="Ceramics"
        outcome={<PriceLine label="Opening price" amount="$1,200" />}
        emptyImageLabel="No image"
      />,
    );
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('alt=""');
    expect(html.match(/Lot 1/g)).toHaveLength(1);
    expect(html).toContain("--f-img-ratio:1.333");
  });

  it("SaleResult is typography, not an alert: no icon, explicit status and price", () => {
    const sold = renderToStaticMarkup(<SaleResult tone="sold" label="Sold" amount="$3,200" basis="Hammer price" />);
    expect(sold).toContain('data-result="sold"');
    expect(sold).toContain("$3,200");
    expect(sold).toContain("Hammer price");
    expect(sold).not.toContain("<svg");
    const unsold = renderToStaticMarkup(<SaleResult tone="unsold" label="Not sold" />);
    expect(unsold).not.toContain("f-result__amount");
    expect(unsold).not.toContain("<svg");
  });

  it("Art offers the thumbnail through srcset only when it is smaller", () => {
    const big = renderToStaticMarkup(<Art image={{ url: "/d.webp", thumbnailUrl: "/t.webp", width: 1600, height: 800, alt: "" }} emptyLabel="" sizes="300px" />);
    expect(big).toContain('srcSet="/t.webp 480w, /d.webp 1600w"');
    const small = renderToStaticMarkup(<Art image={{ url: "/d.webp", thumbnailUrl: "/t.webp", width: 300, height: 200, alt: "" }} emptyLabel="" />);
    expect(small).not.toContain("srcSet");
  });
  it("Pagination exposes current page and disables edges", () => {
    const html = renderToStaticMarkup(
      <Pagination
        page={1}
        totalPages={3}
        hrefForPage={(p) => `?page=${p}`}
        labels={{ nav: "Pages", previous: "Prev", next: "Next", page: (n) => `Page ${n}` }}
      />,
    );
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('aria-disabled="true">Prev');
    expect(html).toContain('href="?page=2" rel="next"');
  });
});
