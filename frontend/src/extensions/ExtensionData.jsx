import React, { useId, useMemo, useState } from "react";
import { localeTag, t } from "../shared/i18n/i18n.js";
import { composing } from "../shared/lib/hotkeys.js";
import { Chevron } from "../shared/ui/MotionWidgets";
import { stepIndex } from "../shared/ui/listKeys.js";
import { Empty } from "../settings/SettingsKit";
import { FilterField, ScrollBox } from "../settings/ScrollBox";
import { filterOptions, matchesWords, queryWords } from "../settings/listFilter.js";

export const choiceOptions = (options) => options.map((o) => typeof o === "string" ? { value: o, label: o } : o);

export function EmptyState({ title, description, action, className = "", style }) {
  return (
    <div className={"extUiEmpty setRows " + className} style={style}>
      <Empty action={action}>
        <strong>{title}</strong>
        {description ? <span className="settingDesc">{description}</span> : null}
      </Empty>
    </div>
  );
}

// A local filter can live in a view's form. Enter shouldn't submit that form.
function Filter({ label, placeholder = t("Search…"), ...props }) {
  return <FilterField {...props} label={t("Search…") + " " + label} placeholder={placeholder}
    onKeyDown={(event) => { if (event.key === "Enter" && !composing(event)) event.preventDefault(); }} />;
}

export function MultiSelect({ label, value, onChange, options, name, hint, error, disabled, searchAt = 8,
  className = "", style, placeholder, "aria-label": ariaLabel }) {
  const id = useId();
  const [query, search] = useState("");
  const choices = choiceOptions(options);
  const searching = choices.length > searchAt || !!query;
  const shown = filterOptions(choices, query);
  const selected = new Set(value);
  const valid = choices.filter((o) => selected.has(o.value) && !o.disabled);
  const problem = error || (valid.length < selected.size && t("Unavailable"));
  const described = [hint && id + "-hint", problem && id + "-error"].filter(Boolean).join(" ");
  function change(choice, checked) {
    onChange(choices.filter((o) => o.value === choice ? checked : selected.has(o.value)).map((o) => o.value));
  }
  return (
    <fieldset className={"extUiMulti " + className} style={style} disabled={disabled} aria-label={ariaLabel}
      aria-invalid={problem ? true : undefined} aria-describedby={described || undefined}>
      <legend>{label}</legend>
      {hint ? <span className="settingDesc" id={id + "-hint"}>{hint}</span> : null}
      <ScrollBox density="compact" rows={shown.length}
        head={searching && <Filter label={ariaLabel || label} value={query} onChange={search} placeholder={placeholder} />}>
        {shown.length ? shown.map((o) => (
          <label key={o.value} className="extUiOption">
            <input type="checkbox" checked={selected.has(o.value)} disabled={o.disabled}
              onChange={(event) => change(o.value, event.currentTarget.checked)} />
            <span>{o.label}{o.detail || o.group
              ? <span className="settingDesc">{[o.group, o.detail].filter(Boolean).join(" · ")}</span>
              : null}</span>
          </label>
        )) : <Empty>{t("No results")}</Empty>}
      </ScrollBox>
      {/* Filtering must not drop checked options from FormData. */}
      {name && valid.map((o) => <input key={o.value} type="hidden" name={name} value={o.value} />)}
      {problem ? <span id={id + "-error"} className="settingDesc aiKeysError" role="alert">{problem}</span> : null}
    </fieldset>
  );
}

function orderedRows(rows, columns, query, sort, locale) {
  const words = queryWords(query);
  const result = words.length
    ? rows.filter((row) => matchesWords(words, ...columns.map((col) => row[col.key])))
    : rows;
  if (!sort || !columns.some((col) => col.key === sort.key && col.sortable !== false)) return result;
  const compare = new Intl.Collator(locale, { numeric: true, sensitivity: "base" }).compare;
  return [...result].sort((a, b) => {
    const left = a[sort.key], right = b[sort.key];
    const delta = typeof left === "number" && typeof right === "number"
      ? left - right : compare(left ?? "", right ?? "");
    return sort.descending ? -delta : delta;
  });
}

// Selection is controlled by the view. Header selection applies only to
// visible rows, so moving between pages and filters is non-destructive.
export function Table({ label, columns, rows, filterable = true, pageSize = 10, selected = [], onSelectionChange,
  empty, className = "", style }) {
  const [query, search] = useState("");
  const [sort, order] = useState(null);
  const [page, go] = useState(0);
  const locale = localeTag();
  const result = useMemo(() => orderedRows(rows, columns, filterable ? query : "", sort, locale),
    [rows, columns, filterable, query, sort, locale]);
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 10;
  const pages = Math.max(1, Math.ceil(result.length / size));
  const current = Math.min(page, pages - 1);
  const visible = result.slice(current * size, (current + 1) * size);
  const picked = new Set(selected);
  const count = visible.filter((row) => picked.has(row.id)).length;
  function select(targets, checked) {
    const next = new Set(picked);
    for (const { id } of targets) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    onSelectionChange([...next]);
  }
  return (
    <div className={"extUiTable " + className} style={style}>
      {filterable && <Filter label={label} value={query} onChange={(text) => { search(text); go(0); }} />}
      <div className="extUiTableScroll">
        <table aria-label={label}>
          <thead><tr>
            {onSelectionChange && <th scope="col">
              <input type="checkbox" aria-label={t("Select all rows on this page")} disabled={!visible.length}
                checked={!!count && count === visible.length}
                ref={(node) => { if (node) node.indeterminate = count > 0 && count < visible.length; }}
                onChange={(event) => select(visible, event.currentTarget.checked)} />
            </th>}
            {columns.map(({ key, label: title, sortable = true }) => {
              const active = sortable && sort?.key === key;
              return (
                <th key={key} scope="col" aria-sort={active ? (sort.descending ? "descending" : "ascending") : undefined}>
                  {sortable ? <button type="button" className="uiBtn ghost sm" aria-label={t("Sort by {column}", { column: title })}
                    onClick={() => { order({ key, descending: active && !sort.descending }); go(0); }}>
                    {title}{active && <Chevron open={!sort.descending} />}
                  </button> : title}
                </th>
              );
            })}
          </tr></thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.id}>
                {onSelectionChange && <td>
                  <input type="checkbox" aria-label={t("Select {title}", { title: row[columns[0]?.key] ?? row.id })}
                    checked={picked.has(row.id)} onChange={(event) => select([row], event.currentTarget.checked)} />
                </td>}
                {columns.map((col) => <td key={col.key}>{col.render ? col.render(row) : String(row[col.key] ?? "")}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && (empty ?? <EmptyState title={t("No results")} />)}
      </div>
      {pages > 1 && <div className="extUiPages">
        <button type="button" className="uiBtn sm" disabled={!current} onClick={() => go(current - 1)}>{t("Previous page")}</button>
        <span role="status">{t("Page {n}", { n: current + 1 })} / {pages}</span>
        <button type="button" className="uiBtn sm" disabled={current + 1 === pages} onClick={() => go(current + 1)}>{t("Next page")}</button>
      </div>}
    </div>
  );
}

function treeRows(items, expanded, rows = [], parent = -1, level = 1) {
  items.forEach((item, index) => {
    const open = item.children?.length ? expanded.has(item.value) : undefined;
    rows.push({ item, parent, level, open, index, count: items.length });
    if (open) treeRows(item.children, expanded, rows, rows.length - 1, level + 1);
  });
  return rows;
}

// Keep one tab stop and let arrows explore the hierarchy without
// selecting. Activating a branch also toggles its disclosure.
export function Tree({ label, items, value, onChange, defaultExpanded = [], className = "", style }) {
  const [expanded, setExpanded] = useState(() => new Set(defaultExpanded));
  const [focus, setFocus] = useState(value);
  const rows = treeRows(items, expanded);
  const active = rows.find(({ item }) => item.value === focus)
    || rows.find(({ item }) => item.value === value) || rows[0];
  function toggle(row) {
    const next = new Set(expanded);
    if (row.open) next.delete(row.item.value);
    else next.add(row.item.value);
    setExpanded(next);
  }
  function move(event, row, index) {
    if (event.altKey || event.ctrlKey || event.metaKey || composing(event)) return;
    let next = stepIndex(event.key, index, rows.length);
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const right = event.key === "ArrowRight";
      if (row.open === !right) toggle(row);
      else if (!right) next = row.parent;
      else if (row.open) next = index + 1;
    } else if (next == null) return;
    event.preventDefault();
    if (rows[next]) event.currentTarget.parentElement.children[next].focus();
  }
  if (!rows.length) return <EmptyState title={t("No results")} className={className} style={style} />;
  return (
    <div role="tree" aria-label={label} className={"extUiTree " + className} style={style}>
      {rows.map((row, index) => (
        <button key={row.item.value} type="button" role="treeitem" className="uiBtn ghost sm"
          style={{ "--ext-level": row.level }} tabIndex={row === active ? 0 : -1}
          aria-selected={value === row.item.value} aria-expanded={row.open} aria-level={row.level}
          aria-posinset={row.index + 1} aria-setsize={row.count}
          onFocus={() => setFocus(row.item.value)} onKeyDown={(event) => move(event, row, index)}
          onClick={() => { if (row.open !== undefined) toggle(row); onChange(row.item.value); }}>
          {row.open !== undefined && <Chevron dir="right" open={row.open} />}
          {row.item.label}
        </button>
      ))}
    </div>
  );
}
