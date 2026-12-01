/**
 * Catalogue toolbar of one auction (Phase 04.6, redesigned in 04.7): search within the sale,
 * category, result (finished sales), a price range that matches the sale state, sort, result
 * count, clear, and the grid/list switch.
 *
 * Wide screens: one compact row of controls. Phones: the search field and a "Filters" button
 * with the number of active filters; the other controls open in a sheet. It is a plain GET form:
 * the state lives in the URL (shareable, survives refresh and back navigation).
 */
import Link from "next/link";
import { LOT_RESULT_FILTERS, type CategoryDto } from "@find/contracts";
import { Button, Icon } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import type { CatalogState } from "@/lib/search-params";
import { SheetClose, SheetToggle } from "./SheetToggle";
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
  // Filters in the sheet (the search field stays visible and is not counted).
  const sheetActive = [state.category, state.result, state.minPrice || state.maxPrice, state.sort !== "catalog" ? state.sort : null].filter(Boolean).length;
  const active = sheetActive > 0 || !!state.q;
  return (
    <form className="f-cattools" action={action} method="get" role="search" aria-label={F.title} data-testid="catalog-filters">
      <div className="f-cattools__row">
        <div className="f-cattools__search">
          <label className="f-visually-hidden" htmlFor="cat-q">
            {F.q}
          </label>
          <Icon name="search" size={16} />
          <input id="cat-q" name="q" className="f-input" type="search" defaultValue={state.q ?? ""} placeholder={F.qPlaceholder} maxLength={100} />
        </div>
        <SheetToggle target="cat-sheet" label={F.open} count={sheetActive} countLabel={F.active(sheetActive)} />
        <div className="f-cattools__sheet" id="cat-sheet" data-open="false" role="group" aria-label={F.title}>
          <div className="f-cattools__sheethead">
            <strong>{F.title}</strong>
            <SheetClose target="cat-sheet" label={F.close} />
          </div>
          {categories.length ? (
            <div className="f-cattools__field">
              <label className="f-cattools__label" htmlFor="cat-category">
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
            <div className="f-cattools__field">
              <label className="f-cattools__label" htmlFor="cat-result">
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
          <fieldset className="f-cattools__field f-cattools__price">
            <legend className="f-cattools__label">
              {F.price} <span className="f-meta">({finished ? F.priceFinal : F.priceOpening})</span>
            </legend>
            <label className="f-visually-hidden" htmlFor="cat-min">
              {F.minPrice}
            </label>
            <input id="cat-min" name="minPrice" className="f-input f-input--ltr" inputMode="decimal" placeholder={F.priceFrom} defaultValue={state.minPrice ?? ""} pattern="[0-9][0-9,]*(\.[0-9]{1,4})?" />
            <span aria-hidden="true">–</span>
            <label className="f-visually-hidden" htmlFor="cat-max">
              {F.maxPrice}
            </label>
            <input id="cat-max" name="maxPrice" className="f-input f-input--ltr" inputMode="decimal" placeholder={F.priceTo} defaultValue={state.maxPrice ?? ""} pattern="[0-9][0-9,]*(\.[0-9]{1,4})?" />
          </fieldset>
          <div className="f-cattools__field">
            <label className="f-cattools__label" htmlFor="cat-sort">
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
            <Button type="submit">
              <span className="f-cattools__apply">{F.apply}</span>
              <span className="f-cattools__show">{F.show}</span>
            </Button>
          </div>
        </div>
      </div>
      <div className="f-cattools__bar">
        <span className="f-cattools__count" role="status" data-testid="result-count">
          {F.count(total)}
          {active ? (
            <Link href={action} className="f-cattools__clear" data-testid="clear-filters">
              {F.clear}
            </Link>
          ) : null}
        </span>
        <ViewToggle view={view} labels={t.cat.view} />
      </div>
      <noscript>
        <style>{`.f-cattools__sheet{display:flex!important;position:static!important}.f-cattools__toggle,.f-cattools__sheethead{display:none!important}`}</style>
      </noscript>
    </form>
  );
}
