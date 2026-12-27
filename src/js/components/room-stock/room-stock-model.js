/**
 * Room stock - the rules, with no DOM.
 *
 * Everything the screen decides about a room lives here: what it costs, whether
 * it is free on the customer's moving day, which filters hide it and how rooms
 * are ordered. To add a filter, add one entry to ROOM_FILTER_DEFINITIONS (and a
 * default in createDefaultRoomFilters); to add a sort, add one to ROOM_SORTS.
 * The view and the controller do not change for either.
 *
 * A room is the item from GET /api/room-stock:
 *   { id, propertyId, room, status, freeFrom, price: {min,max,current},
 *     photoCount, coverUrl, property: {address, unit, postcode, area, ...} }
 * Dates are "YYYY-MM-DD" strings, compared as text.
 */

import { createFilterEngine } from "../../utils/filter-engine.js";
import { parseRoomType } from "../../utils/room-type-mapper.js";
import { todayISO } from "../../utils/lease-dates.js";

// ─── Availability on a moving day ────────────────────────────────────────────

/** How a room looks to a customer who wants to move in on `date`. */
export const AVAILABILITY = Object.freeze({
  FREE: "free", //         free right now
  SOON: "soon", //         taken now, but free by the moving day
  RESERVED: "reserved", // booked by someone who has not moved in yet
  OCCUPIED: "occupied", // taken on the moving day
});

export function availabilityOn(room, date) {
  if (room.status === "available") return { state: AVAILABILITY.FREE, from: null };
  if (room.freeFrom && room.freeFrom <= date) return { state: AVAILABILITY.SOON, from: room.freeFrom };
  const state = room.status === "reserved" ? AVAILABILITY.RESERVED : AVAILABILITY.OCCUPIED;
  return { state, from: room.freeFrom };
}

export const isOfferable = (availability) =>
  availability.state === AVAILABILITY.FREE || availability.state === AVAILABILITY.SOON;

// ─── Price ───────────────────────────────────────────────────────────────────

/** Lowest and highest price recorded for a room, or null when it has none. */
export function priceBounds(room) {
  const values = [room.price?.min, room.price?.max, room.price?.current].filter((v) => v > 0);
  return values.length ? { lo: Math.min(...values), hi: Math.max(...values) } : null;
}

// ─── Filters ─────────────────────────────────────────────────────────────────

export const NO_AREA = "none"; // key of rooms whose property has no known area

export const roomFamilyOf = (room) => parseRoomType(room.room).family || "OTHER";
export const areaKeyOf = (room) => room.property.area?.code || NO_AREA;

export function createDefaultRoomFilters() {
  return {
    query: "", //        text in address / unit / postcode
    areas: [], //        area codes ("D14"), NO_AREA for unknown
    roomFamilies: [], // "MASTER" | "COMMON" | ...
    priceMin: null, //   S$ per month
    priceMax: null,
    moveInDate: "", //   "" = today
    hideTaken: false, // true = only rooms the customer could take on the moving day
    propertyIds: [], //  deep link: limit to these properties
  };
}

export const effectiveMoveInDate = (filters) => filters.moveInDate || todayISO();

const norm = (text) => String(text || "").toLowerCase().trim();

export const ROOM_FILTER_DEFINITIONS = [
  {
    key: "query",
    isActive: (f) => norm(f.query) !== "",
    matches: (room, f) => {
      const { address, unit, postcode } = room.property;
      const haystack = norm(`${address} ${unit} ${postcode} ${room.property.area?.name || ""}`);
      return norm(f.query).split(/\s+/).every((word) => haystack.includes(word));
    },
  },
  {
    key: "areas",
    isActive: (f) => f.areas.length > 0,
    matches: (room, f) => f.areas.includes(areaKeyOf(room)),
  },
  {
    key: "roomFamilies",
    isActive: (f) => f.roomFamilies.length > 0,
    matches: (room, f) => f.roomFamilies.includes(roomFamilyOf(room)),
  },
  {
    // A room fits the budget when its price range overlaps the wanted range
    key: "price",
    isActive: (f) => f.priceMin !== null || f.priceMax !== null,
    matches: (room, f) => {
      const bounds = priceBounds(room);
      if (!bounds) return false; // can't promise a price it does not have
      if (f.priceMin !== null && bounds.hi < f.priceMin) return false;
      if (f.priceMax !== null && bounds.lo > f.priceMax) return false;
      return true;
    },
  },
  {
    key: "hideTaken",
    isActive: (f) => f.hideTaken,
    matches: (room, f) => isOfferable(availabilityOn(room, effectiveMoveInDate(f))),
  },
  {
    key: "propertyIds",
    isActive: (f) => f.propertyIds.length > 0,
    matches: (room, f) => f.propertyIds.includes(room.propertyId),
  },
];

export const roomFilterEngine = createFilterEngine(ROOM_FILTER_DEFINITIONS);

/** Filters the UI shows as removable chips (the moving day is not one: it always applies). */
export const countActiveRoomFilters = (filters) => roomFilterEngine.countActive(filters);

// ─── Sorting ─────────────────────────────────────────────────────────────────

const RANK = {
  [AVAILABILITY.FREE]: 0,
  [AVAILABILITY.SOON]: 1,
  [AVAILABILITY.RESERVED]: 2,
  [AVAILABILITY.OCCUPIED]: 3,
};

const byPrice = (a, b) => (priceBounds(a)?.lo ?? Infinity) - (priceBounds(b)?.lo ?? Infinity);
const byAddress = (a, b) => a.property.address.localeCompare(b.property.address) || a.room.localeCompare(b.room);

/** Sort descriptors: `compare(a, b, date)`. Ties fall back to price, then address. */
export const ROOM_SORTS = {
  recommended: {
    // Rooms you can offer first (ones with photos ahead), the soonest-to-free next
    compare: (a, b, date) => {
      const [x, y] = [availabilityOn(a, date), availabilityOn(b, date)];
      if (RANK[x.state] !== RANK[y.state]) return RANK[x.state] - RANK[y.state];
      if (isOfferable(x)) return Number(b.photoCount > 0) - Number(a.photoCount > 0);
      return (x.from || "9999").localeCompare(y.from || "9999");
    },
  },
  priceAsc: { compare: (a, b) => byPrice(a, b) },
  priceDesc: {
    compare: (a, b) => (priceBounds(b)?.hi ?? -1) - (priceBounds(a)?.hi ?? -1),
  },
};

export const DEFAULT_SORT = "recommended";

export function sortRooms(rooms, sortKey, date) {
  const sort = ROOM_SORTS[sortKey] || ROOM_SORTS[DEFAULT_SORT];
  return [...rooms].sort((a, b) => sort.compare(a, b, date) || byPrice(a, b) || byAddress(a, b));
}

// ─── Facets (what the filter controls offer) ─────────────────────────────────

/** Areas present in the stock, with how many rooms each holds. Most rooms first. */
export function areaOptions(rooms) {
  const byKey = new Map();
  for (const room of rooms) {
    const key = areaKeyOf(room);
    const entry = byKey.get(key) || { key, name: room.property.area?.name || "", count: 0 };
    entry.count += 1;
    byKey.set(key, entry);
  }
  return [...byKey.values()].sort(
    (a, b) => (a.key === NO_AREA) - (b.key === NO_AREA) || a.key.localeCompare(b.key),
  );
}

/**
 * Chosen areas that still hold rooms. A remembered area whose rooms are gone has
 * no checkbox to untick, so keeping it would hide rooms for no visible reason.
 */
export function keepKnownAreas(selected, rooms) {
  const known = new Set(rooms.map(areaKeyOf));
  return selected.filter((key) => known.has(key));
}

const FAMILY_ORDER = ["MASTER", "COMMON", "BIG_SINGLE", "SMALL_SINGLE", "STORE", "OTHER"];

/**
 * Room families to offer as chips. The standard families are always there, so
 * the search panel looks the same before and after the data loads; an odd
 * family only appears once some room has it.
 */
export function roomFamilyOptions(rooms) {
  const present = new Set(rooms.map(roomFamilyOf));
  return FAMILY_ORDER.filter((family) => family !== "OTHER" || present.has(family));
}

/** Counts shown in the results header. */
export function summarize(rooms, date) {
  const summary = { offerable: 0, taken: 0 };
  for (const room of rooms) {
    if (isOfferable(availabilityOn(room, date))) summary.offerable += 1;
    else summary.taken += 1;
  }
  return summary;
}

// ─── Persistence ─────────────────────────────────────────────────────────────

const STORAGE_KEY = "room_stock_filters_v1";

/** Remembered between visits. The moving day and a deep link are per-visit, never saved. */
export function loadRoomFilters() {
  const defaults = createDefaultRoomFilters();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!saved || typeof saved !== "object") return defaults;
    const num = (v) => (Number.isFinite(v) ? v : null);
    return {
      ...defaults,
      query: typeof saved.query === "string" ? saved.query : "",
      areas: Array.isArray(saved.areas) ? [...new Set(saved.areas.filter((a) => typeof a === "string" && a))] : [],
      roomFamilies: Array.isArray(saved.roomFamilies) ? saved.roomFamilies : [],
      priceMin: num(saved.priceMin),
      priceMax: num(saved.priceMax),
      hideTaken: saved.hideTaken === true,
    };
  } catch {
    return defaults;
  }
}

export function saveRoomFilters(filters) {
  const { moveInDate, propertyIds, ...saved } = filters; // eslint-disable-line no-unused-vars
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    /* storage full or unavailable - filters just won't persist */
  }
}
