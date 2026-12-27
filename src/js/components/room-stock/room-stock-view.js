/**
 * Room stock - markup.
 *
 * Pure functions: data in, HTML string out. No state, no events, no DOM
 * lookups (the controller owns those), so every piece can be changed or
 * reused on its own. Interactive elements carry data-rs-* hooks the
 * controller listens for.
 */

import i18next from "../../i18n.js";
import { getRoomTypeDisplayName, getRoomTypeBadgeStyle, ROOM_FAMILY_LABELS } from "../../utils/room-type-mapper.js";
import { formatPriceRange } from "../room-photos/room-share.js";
import { AVAILABILITY, NO_AREA, availabilityOn, isOfferable, priceBounds } from "./room-stock-model.js";

const t = (key, opts) => i18next.t(`roomStock.${key}`, opts);

export const esc = (text) => {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
};

/** "3 Apr 2027" in the interface language (dates are plain calendar days, so UTC). */
export function formatDay(iso) {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(i18next.language || "en", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const familyLabel = (family) =>
  family === "MASTER" ? t("family.MASTER") : ROOM_FAMILY_LABELS[family] || t("family.OTHER");

// ─── Area picker (multi-select) ──────────────────────────────────────────────

const areaLabel = (area) => (area.key === NO_AREA ? t("area.unknown") : `${area.key} · ${area.name}`);

const areaRow = (key, label, count = "") => `
  <li role="none">
    <button type="button" class="dropdown-item rs-area-option" role="menuitemcheckbox" aria-checked="false"
            data-rs-area="${esc(key)}">
      <span class="rs-check" aria-hidden="true"><i class="bi bi-check-lg"></i></span>
      <span class="rs-area-name">${esc(label)}</span>
      <span class="rs-area-count">${count}</span>
    </button>
  </li>`;

/** Ticking areas keeps the menu open (data-bs-auto-close="outside"). The empty key means "all areas". */
const renderAreaPicker = (areas) => `
  <div class="rs-field rs-more dropdown">
    <span class="rs-label" id="rsAreaLabel">${t("area.label")}</span>
    <span class="rs-input-wrap">
      <i class="bi bi-geo-alt"></i>
      <button type="button" class="rs-input rs-area-toggle" id="rsAreaToggle" data-bs-toggle="dropdown"
              data-bs-auto-close="outside" aria-expanded="false"
              data-bs-popper-config='{"modifiers":[{"name":"flip","enabled":false}]}' aria-labelledby="rsAreaLabel rsAreaValue">
        <span class="rs-area-value" id="rsAreaValue">${t("area.all")}</span>
        <span class="rs-area-badge" hidden></span>
        <i class="bi bi-chevron-down"></i>
      </button>
      <ul class="dropdown-menu rs-area-menu" role="menu" aria-labelledby="rsAreaLabel">
        ${areaRow("", t("area.all"))}
        ${areas.map((a) => areaRow(a.key, areaLabel(a), a.count)).join("")}
      </ul>
    </span>
  </div>`;

/** Ticks the chosen rows and summarises them on the closed control. */
export function syncAreaPicker(panel, selected) {
  const names = new Map();
  panel.querySelectorAll("[data-rs-area]").forEach((row) => {
    const key = row.dataset.rsArea;
    const on = key ? selected.includes(key) : selected.length === 0;
    row.setAttribute("aria-checked", String(on));
    if (key && on) names.set(key, row.querySelector(".rs-area-name").textContent);
  });

  // One area shows its full name; several show their codes, in menu order
  let text = t("area.all");
  if (selected.length === 1) text = names.get(selected[0]) || selected[0];
  else if (selected.length > 1) {
    const keys = names.size ? [...names.keys()] : selected;
    text = keys.map((key) => (key === NO_AREA ? t("area.unknown") : key)).join(", ");
  }
  const value = panel.querySelector(".rs-area-value");
  if (!value) return;
  value.textContent = text;
  value.parentElement.title = [...names.values()].join("\n");
  const badge = panel.querySelector(".rs-area-badge");
  badge.textContent = selected.length;
  badge.hidden = selected.length < 2;
}

// ─── Search panel ────────────────────────────────────────────────────────────

/** Rendered once per data load; the controller then only syncs values (so typing never loses focus). */
export function renderSearchPanel({ areas, families, today }) {
  const familyChips = families
    .map(
      (family) => `
      <button type="button" class="rs-chip" data-rs-family="${esc(family)}" aria-pressed="false">
        ${esc(familyLabel(family))}
      </button>`,
    )
    .join("");

  return `
    <div class="rs-search-grid">
      <label class="rs-field rs-field-query">
        <span class="rs-label">${t("search.label")}</span>
        <span class="rs-input-wrap">
          <i class="bi bi-search"></i>
          <input type="search" class="rs-input" data-rs-input="query" autocomplete="off"
                 placeholder="${esc(t("search.placeholder"))}" enterkeyhint="search">
        </span>
      </label>

      <button type="button" class="rs-filter-toggle" data-rs-action="toggle-filters" aria-expanded="false">
        <i class="bi bi-sliders"></i><span>${t("filters")}</span><span class="rs-filter-count" hidden></span><i class="bi bi-chevron-down rs-chev"></i>
      </button>

      ${renderAreaPicker(areas)}

      <div class="rs-field rs-field-budget rs-more">
        <span class="rs-label">${t("budget.label")}</span>
        <span class="rs-input-wrap rs-budget">
          <i class="bi bi-currency-dollar"></i>
          <input type="number" class="rs-input" data-rs-input="priceMin" inputmode="numeric" min="0" step="50"
                 placeholder="${esc(t("budget.min"))}" aria-label="${esc(t("budget.min"))}">
          <span class="rs-dash">–</span>
          <input type="number" class="rs-input" data-rs-input="priceMax" inputmode="numeric" min="0" step="50"
                 placeholder="${esc(t("budget.max"))}" aria-label="${esc(t("budget.max"))}">
        </span>
      </div>

      <label class="rs-field rs-more">
        <span class="rs-label">${t("moveIn.label")}</span>
        <span class="rs-input-wrap">
          <i class="bi bi-calendar-event"></i>
          <input type="date" class="rs-input" data-rs-input="moveInDate" min="${esc(today)}">
        </span>
      </label>
    </div>

    <div class="rs-types rs-more" role="group" aria-label="${esc(t("roomType.label"))}">
      <span class="rs-types-label">${t("roomType.label")}</span>
      ${familyChips}
    </div>`;
}

// ─── Results header ──────────────────────────────────────────────────────────

export function renderResultsBar({ summary, shown, activeFilters, sort, sorts, hideTaken }) {
  const sortOptions = sorts
    .map((key) => `<option value="${key}" ${key === sort ? "selected" : ""}>${esc(t(`sort.${key}`))}</option>`)
    .join("");

  const headline = shown
    ? t("summary.available", { count: summary.offerable })
    : t("summary.none");
  const taken = summary.taken && !hideTaken ? ` · ${t("summary.taken", { count: summary.taken })}` : "";

  return `
    <div class="rs-summary" aria-live="polite">
      <strong class="rs-summary-main">${headline}</strong><span class="rs-summary-sub">${taken}</span>
      ${activeFilters ? `<button type="button" class="rs-link" data-rs-action="reset">${t("reset")}</button>` : ""}
    </div>
    <div class="rs-tools">
      <label class="rs-switch">
        <input type="checkbox" data-rs-input="hideTaken" ${hideTaken ? "checked" : ""}>
        <span class="rs-switch-track" aria-hidden="true"></span>
        <span>${t("hideTaken")}</span>
      </label>
      <label class="rs-sort">
        <span class="visually-hidden">${t("sort.label")}</span>
        <select class="rs-input rs-input-plain" data-rs-input="sort">${sortOptions}</select>
      </label>
    </div>`;
}

// ─── Cards ───────────────────────────────────────────────────────────────────

function renderStatusPill(availability) {
  switch (availability.state) {
    case AVAILABILITY.FREE:
      return `<span class="rs-pill rs-pill-free"><i class="bi bi-check-circle-fill"></i>${t("status.free")}</span>`;
    case AVAILABILITY.SOON:
      return `<span class="rs-pill rs-pill-soon"><i class="bi bi-calendar-check-fill"></i>${t("status.from", { date: formatDay(availability.from) })}</span>`;
    case AVAILABILITY.RESERVED:
      return `<span class="rs-pill rs-pill-taken"><i class="bi bi-bookmark-fill"></i>${t("status.reserved")}</span>`;
    default:
      return `<span class="rs-pill rs-pill-taken"><i class="bi bi-person-fill"></i>${t("status.occupied")}</span>`;
  }
}

// Taken rooms: when the room frees up, next to the status pill
const renderFreeFrom = (availability) =>
  isOfferable(availability)
    ? ""
    : `<span class="rs-freefrom">${
        availability.from ? t("status.freeFrom", { date: formatDay(availability.from) }) : t("status.noEndDate")
      }</span>`;

function renderCover(room, availability) {
  const offerable = isOfferable(availability);
  const src = room.coverUrl || room.property.imageUrl;
  const image = src
    ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">`
    : `<div class="rs-cover-empty"><i class="bi bi-door-open"></i></div>`;
  const hasPhotos = room.photoCount > 0;
  const label = availability.state === AVAILABILITY.RESERVED ? t("status.reserved") : t("status.occupied");
  return `
    <div class="rs-cover ${hasPhotos ? "rs-cover-clickable" : ""}" ${hasPhotos ? 'data-rs-action="photos" role="button" tabindex="0"' : ""}
         aria-label="${esc(t("action.photos"))}">
      ${image}
      ${hasPhotos ? `<span class="rs-photos"><i class="bi bi-images"></i>${room.photoCount}</span>` : ""}
      ${offerable ? "" : `<div class="rs-scrim"></div><span class="rs-overlay-title">${label}</span>`}
    </div>`;
}

export function renderRoomCard(room, date) {
  const availability = availabilityOn(room, date);
  const offerable = isOfferable(availability);
  const bounds = priceBounds(room);
  const price = bounds ? formatPriceRange(bounds.lo, bounds.hi) : null;
  const { property } = room;
  const roomLabel = getRoomTypeDisplayName(room.room);
  const place = [property.unit, property.address].filter(Boolean).join(" · ");
  const meta = [
    property.area ? `${property.area.code} ${property.area.name}` : null,
    property.propertyType === "condo" ? t("type.condo") : t("type.hdb"),
  ]
    .filter(Boolean)
    .join(" · ");

  return `
    <article class="rs-card rs-card-${availability.state}" data-room-id="${esc(room.id)}">
      <div class="rs-media">${renderCover(room, availability)}</div>
      <div class="rs-body">
        <div class="rs-head">
          <h3 class="rs-room">${esc(roomLabel)}</h3>
          <span class="rs-type-dot" style="${getRoomTypeBadgeStyle(room.room)}" title="${esc(roomLabel)}"></span>
        </div>
        <p class="rs-place" title="${esc(place)}">${esc(place)}</p>
        <p class="rs-meta"><i class="bi bi-geo-alt-fill"></i><span>${esc(meta)}</span></p>
        <div class="rs-statusline">${renderStatusPill(availability)}${renderFreeFrom(availability)}</div>
        <div class="rs-foot">
          <div class="rs-price">
            ${price
              ? `<span class="rs-price-main">${esc(price)}</span><span class="rs-price-unit">${t("perMonth")}</span>`
              : `<span class="rs-price-none">${t("noPrice")}</span>`}
          </div>
          ${offerable
            ? `<button type="button" class="rs-share" data-rs-action="share">
                 <i class="bi bi-send"></i><span>${t("action.share")}</span>
               </button>`
            : ""}
        </div>
      </div>
    </article>`;
}

// ─── States ──────────────────────────────────────────────────────────────────

export const renderSkeletons = (count = 9) =>
  Array.from({ length: count }, () => `
    <div class="rs-card rs-skeleton" aria-hidden="true">
      <div class="rs-media"></div>
      <div class="rs-body"><i></i><i></i><i class="rs-short"></i></div>
    </div>`).join("");

export const renderEmpty = ({ filtered }) => `
  <div class="rs-state">
    <i class="bi bi-house-door"></i>
    <h3>${filtered ? t("empty.filteredTitle") : t("empty.title")}</h3>
    <p>${filtered ? t("empty.filteredText") : t("empty.text")}</p>
    ${filtered ? `<button type="button" class="btn btn-primary" data-rs-action="reset">${t("reset")}</button>` : ""}
  </div>`;

export const renderError = (message) => `
  <div class="rs-state">
    <i class="bi bi-wifi-off"></i>
    <h3>${t("error.title")}</h3>
    <p>${esc(message)}</p>
    <button type="button" class="btn btn-primary" data-rs-action="refresh">${t("error.retry")}</button>
  </div>`;

// ─── Page shell ──────────────────────────────────────────────────────────────

export const renderShell = () => `
  <div class="rs-root">
    <header class="rs-hero">
      <div>
        <h2 class="rs-title">${t("title")}</h2>
        <p class="rs-subtitle">${t("subtitle")}</p>
      </div>
      <button type="button" class="rs-refresh" data-rs-action="refresh" aria-label="${esc(t("refresh"))}" title="${esc(t("refresh"))}">
        <i class="bi bi-arrow-clockwise"></i>
      </button>
    </header>
    <section class="rs-search" id="rsSearch" aria-label="${esc(t("search.label"))}"></section>
    <div class="rs-bar is-loading" id="rsBar"></div>
    <div class="rs-grid" id="rsGrid"></div>
  </div>`;
