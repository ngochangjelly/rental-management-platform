import { onLanguageChange } from "../../i18n.js";
import { roomStockService } from "../../services/room-stock-service.js";
import { roomListingService } from "../../services/room-listing-service.js";
import { todayISO } from "../../utils/lease-dates.js";
import { getRoomTypeDisplayName } from "../../utils/room-type-mapper.js";
import { shareRoomVia } from "./share-sheet.js";
import {
  ROOM_SORTS,
  DEFAULT_SORT,
  areaOptions,
  keepKnownAreas,
  roomFamilyOptions,
  roomFilterEngine,
  createDefaultRoomFilters,
  countActiveRoomFilters,
  effectiveMoveInDate,
  loadRoomFilters,
  saveRoomFilters,
  sortRooms,
  summarize,
  priceBounds,
} from "./room-stock-model.js";
import {
  renderShell,
  renderSearchPanel,
  renderResultsBar,
  renderRoomCard,
  renderSkeletons,
  renderEmpty,
  renderError,
  syncAreaPicker,
} from "./room-stock-view.js";
import "./room-stock.css";

/**
 * Room Availability - every room we manage, free or taken, shown like a
 * booking site so an admin can find a room for a customer and send it.
 *
 * Split by job so each part can grow on its own:
 *   room-stock-model.js  rules: availability, filters, sorting (no DOM)
 *   room-stock-view.js   markup (no state)
 *   this file            state, events, loading, wiring
 */
class RoomStockComponent {
  constructor() {
    this.root = null; //       #roomStockRoot
    this.rooms = [];
    this.today = "";
    this.filters = loadRoomFilters();
    this.sort = DEFAULT_SORT;
    this.state = "idle"; //    idle | loading | ready | error
    this._loadPromise = null;
    this._queryTimer = null;
    this._boundRoot = null;

    // Re-draw in the new language, and when a photo changes anywhere
    onLanguageChange(() => this.state === "ready" && this._buildPage());
    window.addEventListener("room-listings:changed", () => {
      if (this.state === "ready") this.load({ fresh: true, quiet: true });
    });
  }

  // ─── Entry points ──────────────────────────────────────────────────────────

  /** Called each time the section opens. */
  async loadData() {
    return this.state === "ready" ? this._buildPage() : this.load();
  }

  /**
   * Deep link: limit the list to some properties (comma-separated slugs, or "all").
   * Called by AppRouter._goOccupancy.
   */
  async applyRoute(slugsParam) {
    await (this._loadPromise || this.load());
    const slugs = new Set(String(slugsParam || "").split(",").filter(Boolean));
    if (slugs.has("all") || slugs.size === 0) {
      this.filters.propertyIds = [];
    } else {
      const wanted = new Set();
      for (const room of this.rooms) {
        if (slugs.has(this._propertySlug(room.property))) wanted.add(room.propertyId);
      }
      this.filters.propertyIds = [...wanted];
    }
    this._syncControls();
    this._renderResults();
  }

  async load({ fresh = false, quiet = false } = {}) {
    this.root = document.getElementById("roomStockRoot");
    if (!this.root) return;

    if (!quiet) {
      this.state = "loading";
      // The page frame (search panel included) stays put; only the cards are replaced
      if (!this.root.querySelector(".rs-root")) this._mountShell();
      this.root.querySelector("#rsBar").classList.add("is-loading");
      this._grid().innerHTML = renderSkeletons();
    }

    const request = roomStockService.load({ fresh });
    this._loadPromise = request;
    try {
      const { today, rooms } = await request;
      if (this._loadPromise !== request) return; // a newer load took over
      this.today = today;
      this.rooms = rooms;
      this.state = "ready";
      if (rooms.length) {
        this.filters.areas = keepKnownAreas(this.filters.areas, rooms);
        saveRoomFilters(this.filters);
      }
      // A background refresh keeps the page (and any typing) as it is
      if (quiet) {
        this._syncControls();
        this._renderResults();
      } else this._buildPage();
    } catch (error) {
      if (this._loadPromise !== request || quiet) return;
      this.state = "error";
      this._grid().innerHTML = renderError(error.message);
    } finally {
      if (this._loadPromise === request) this._loadPromise = null;
    }
  }

  // ─── Rendering ─────────────────────────────────────────────────────────────

  _grid() {
    return this.root.querySelector("#rsGrid");
  }

  _propertySlug(property) {
    const { SlugUtils } = window;
    return SlugUtils.propertySlug(property) || SlugUtils.toSlug(property.propertyId);
  }

  /** Page frame with the full search panel (area options fill in once there is data). */
  _mountShell() {
    this.root.innerHTML = renderShell();
    this.root.querySelector("#rsSearch").innerHTML = renderSearchPanel({
      areas: areaOptions(this.rooms),
      families: roomFamilyOptions(this.rooms),
      today: this.today || todayISO(),
    });
    this._bindEvents();
    this._syncControls();
  }

  /** Full page for loaded data: frame, search panel, results. */
  _buildPage() {
    this.root = document.getElementById("roomStockRoot");
    if (!this.root) return;
    this._mountShell();
    this._renderResults();
  }

  /** Results header and cards for the current filters. */
  _renderResults() {
    if (this.state !== "ready" || !this.root) return;
    const date = effectiveMoveInDate(this.filters);
    const matching = roomFilterEngine.apply(this.rooms, this.filters);
    const rooms = sortRooms(matching, this.sort, date);
    const summary = summarize(rooms, date);
    const activeFilters = countActiveRoomFilters(this.filters) + (this.filters.moveInDate ? 1 : 0);

    const bar = this.root.querySelector("#rsBar");
    bar.classList.remove("is-loading");
    bar.innerHTML = renderResultsBar({
      summary,
      shown: rooms.length,
      activeFilters,
      sort: this.sort,
      sorts: Object.keys(ROOM_SORTS),
      hideTaken: this.filters.hideTaken,
    });

    this._grid().innerHTML = rooms.length
      ? rooms.map((room) => renderRoomCard(room, date)).join("")
      : renderEmpty({ filtered: this.rooms.length > 0 });
  }

  /** Puts the filter state into the search controls (without rebuilding them). */
  _syncControls() {
    const panel = this.root?.querySelector("#rsSearch");
    if (!panel) return;
    const f = this.filters;
    const set = (name, value) => {
      const el = panel.querySelector(`[data-rs-input="${name}"]`);
      if (el && el !== document.activeElement) el.value = value;
    };
    set("query", f.query);
    syncAreaPicker(panel, f.areas);
    set("priceMin", f.priceMin ?? "");
    set("priceMax", f.priceMax ?? "");
    set("moveInDate", f.moveInDate);
    // Phones: the number of filters hidden behind the Filters button
    const hidden = countActiveRoomFilters({ ...f, query: "" }) + (f.moveInDate ? 1 : 0);
    const badge = panel.querySelector(".rs-filter-count");
    if (badge) {
      badge.textContent = hidden;
      badge.hidden = hidden === 0;
    }
    panel.querySelectorAll("[data-rs-family]").forEach((chip) => {
      const on = f.roomFamilies.includes(chip.dataset.rsFamily);
      chip.classList.toggle("is-active", on);
      chip.setAttribute("aria-pressed", String(on));
    });
  }

  // ─── Events ────────────────────────────────────────────────────────────────

  _bindEvents() {
    // One delegated listener set per root element (the page inside it is rebuilt)
    if (this._boundRoot === this.root) return;
    this._boundRoot = this.root;
    this.root.addEventListener("click", (e) => this._onClick(e));
    this.root.addEventListener("input", (e) => this._onInput(e));
    this.root.addEventListener("change", (e) => this._onInput(e, true));
    this.root.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches('[data-rs-action="photos"]')) {
        e.preventDefault();
        this._onClick(e);
      }
    });
  }

  _onClick(e) {
    const chip = e.target.closest("[data-rs-family]");
    if (chip) return this._toggleFamily(chip.dataset.rsFamily);

    const area = e.target.closest("[data-rs-area]");
    if (area) return this._toggleArea(area.dataset.rsArea);

    const el = e.target.closest("[data-rs-action]");
    if (!el || el.disabled) return;
    const action = el.dataset.rsAction;

    if (action === "toggle-filters") {
      const panel = this.root.querySelector("#rsSearch");
      el.setAttribute("aria-expanded", String(panel.classList.toggle("is-open")));
      return;
    }
    if (action === "reset") return this._reset();
    if (action === "refresh") return this.load({ fresh: true });

    const room = this.rooms.find((r) => r.id === el.closest("[data-room-id]")?.dataset.roomId);
    if (!room) return;
    if (action === "photos") this._openPhotos(room);
    if (action === "share") this._share(room, el);
  }

  _onInput(e, committed = false) {
    const name = e.target.dataset?.rsInput;
    if (!name) return;
    const value = e.target.value;
    const f = this.filters;

    switch (name) {
      case "query":
        f.query = value;
        // Wait for a pause in typing
        clearTimeout(this._queryTimer);
        this._queryTimer = setTimeout(() => this._apply(), 200);
        return;
      case "priceMin":
      case "priceMax": {
        const number = value === "" ? null : Math.max(0, Number(value));
        f[name] = Number.isFinite(number) ? number : null;
        if (!committed) {
          clearTimeout(this._queryTimer);
          this._queryTimer = setTimeout(() => this._apply(), 300);
          return;
        }
        break;
      }
      case "moveInDate":
        f.moveInDate = value >= this.today ? value : "";
        break;
      case "hideTaken":
        f.hideTaken = e.target.checked;
        break;
      case "sort":
        this.sort = ROOM_SORTS[value] ? value : DEFAULT_SORT;
        break;
      default:
        return;
    }
    this._apply();
  }

  _toggleFamily(family) {
    const set = new Set(this.filters.roomFamilies);
    if (!set.delete(family)) set.add(family);
    this.filters.roomFamilies = [...set];
    this._apply();
  }

  /** Adds or removes one area; the empty key ("All areas") clears the choice. */
  _toggleArea(key) {
    const set = new Set(this.filters.areas);
    if (!key) set.clear();
    else if (!set.delete(key)) set.add(key);
    this.filters.areas = [...set];
    this._apply();
  }

  _reset() {
    this.filters = createDefaultRoomFilters();
    this.sort = DEFAULT_SORT;
    this._apply();
  }

  _apply() {
    saveRoomFilters(this.filters);
    this._syncControls();
    this._renderResults();
  }

  // ─── Room actions ──────────────────────────────────────────────────────────

  async _openPhotos(room) {
    try {
      const [listing, { openPhotoViewer }] = await Promise.all([
        roomListingService.getRoom(room.propertyId, room.room),
        import(/* webpackChunkName: "room-photo-viewer" */ "../room-photos/photo-viewer.js"),
      ]);
      if (!listing?.photos?.length) return;
      openPhotoViewer({
        photos: listing.photos,
        title: `${getRoomTypeDisplayName(room.room)} · ${room.property.address}`,
      });
    } catch (error) {
      window.showToast?.(error.message, "error");
    }
  }

  async _share(room, button) {
    button.disabled = true;
    try {
      const listing = await roomListingService.getRoom(room.propertyId, room.room).catch(() => null);
      const bounds = priceBounds(room);
      await shareRoomVia({
        propertyId: room.propertyId,
        room: room.room,
        roomLabel: getRoomTypeDisplayName(room.room),
        address: room.property.address,
        // The price the customer is quoted is the one shown on the card
        listing: { ...listing, minPrice: bounds?.lo ?? 0, maxPrice: bounds?.hi ?? 0 },
      });
    } finally {
      button.disabled = false;
    }
  }
}

const roomStockComponent = new RoomStockComponent();
window.roomStockComponent = roomStockComponent;

export { roomStockComponent };
