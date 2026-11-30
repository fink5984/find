/**
 * Catalogue toolbar of one auction (Phase 04.6): search within the sale, category, result (for
 * finished sales), a price range that matches the sale state, sort, result count, clear, and the
 * grid/list switch. A plain GET form: the state lives in the URL (shareable, survives refresh and
 * back navigation) and works without JavaScript.
 */
import Link from "next/link";
import { LOT_RESULT_FILTERS, type CategoryDto } from "@find/contracts";
import { Button, buttonClass } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import type { CatalogState } from "@/lib/search-params";
import { ViewToggle } from "./ViewToggle";

export function CatalogFilters({
  action,
  state,
  categories,
  finished,
  total,
  view,
  locale,
  t,
}: {
  action: string;
  state: CatalogState;
  categories: CategoryDto[];
  finished: boolean;
  total: number;
  view: "grid" | "list";
  locale: Locale;
  t: Dictionary;
}) {
  const F = t.cat.filters;
  const sorts = finished ? (["catalog", "sold_desc", "sold_asc"] as const) : (["catalog", "price_asc", "price_desc"] as const);
  const active = !!(state.q || state.category || state.result || state.minPrice || state.maxPrice || state.sort !== "catalog");
  return (
    <div className="f-cattools" data-testid="catalog-filters">
      <form className="f-cattools__form" action={action} method="get" role="search" aria-label={F.title}>
        <div className="f-control">
          <label className="f-control__label" htmlFor="cat-q">
            {F.q}
          </label>
          <input id="cat-q" name="q" className="f-input" type="search" defaultValue={state.q ?? ""} placeholder={F.qPlaceholder} maxLength={100} />
        </div>
        {categories.length ? (
          <div className="f-control">
            <label className="f-control__label" htmlFor="cat-category">
              {F.category}
            </label>
            <select id="cat-category" name="category" className="f-input" defaultValue={state.category ?? ""}>
              <option value="">{F.allCategories}</option>
              {categories.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name[locale]}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {finished ? (
          <div className="f-control">
            <label className="f-control__label" htmlFor="cat-result">
              {F.result}
            </label>
            <select id="cat-result" name="result" className="f-input" defaultValue={state.result ?? ""} data-testid="filter-result">
              <option value="">{F.resultAll}</option>
              {LOT_RESULT_FILTERS.map((r) => (
                <option key={r} value={r}>
                  {F.resultOptions[r]}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="f-control">
          <label className="f-control__label" htmlFor="cat-min">
            {F.minPrice} <span className="f-meta">({finished ? F.priceFinal : F.priceOpening})</span>
          </label>
          <input id="cat-min" name="minPrice" className="f-input f-input--ltr" inputMode="decimal" defaultValue={state.minPrice ?? ""} pattern="[0-9][0-9,]*(\.[0-9]{1,4})?" />
        </div>
        <div className="f-control">
          <label className="f-control__label" htmlFor="cat-max">
            {F.maxPrice}
          </label>
          <input id="cat-max" name="maxPrice" className="f-input f-input--ltr" inputMode="decimal" defaultValue={state.maxPrice ?? ""} pattern="[0-9][0-9,]*(\.[0-9]{1,4})?" />
        </div>
        <div className="f-control">
          <label className="f-control__label" htmlFor="cat-sort">
            {F.sort}
          </label>
          <select id="cat-sort" name="sort" className="f-input" defaultValue={(sorts as readonly string[]).includes(state.sort) ? state.sort : "catalog"}>
            {sorts.map((s) => (
              <option key={s} value={s}>
                {F.sorts[s]}
              </option>
            ))}
          </select>
        </div>
        <div className="f-cattools__actions">
          <Button type="submit">{F.apply}</Button>
          {active ? (
            <Link href={action} className={buttonClass({ variant: "outline" })} data-testid="clear-filters">
              {F.clear}
            </Link>
          ) : null}
        </div>
      </form>
      <div className="f-cattools__bar">
        <span className="f-cattools__count" role="status" data-testid="result-count">
          {F.count(total)}
        </span>
        <ViewToggle view={view} labels={t.cat.view} />
      </div>
    </div>
  );
}
