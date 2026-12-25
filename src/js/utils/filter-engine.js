/**
 * Generic filter engine.
 *
 * A filter criterion is a small, self-contained descriptor:
 *   { key, isActive(filters), matches(item, filters, context) }
 * `isActive` decides whether the criterion applies at all, `matches` whether
 * an item passes it. The engine only ever iterates the list it is given, so a
 * new criterion is one more entry in that list (open/closed) - nothing in the
 * engine, or in the screen using it, changes.
 *
 * Pure and DOM-free on purpose, so filtering can be reasoned about (and unit
 * tested) apart from rendering. Used by property-filters.js and
 * components/room-stock/room-stock-filters.js.
 */
export function createFilterEngine(definitions) {
  const getActive = (filters) => definitions.filter((def) => def.isActive(filters));

  return {
    definitions,
    getActive,
    /** Number of distinct criteria applied (not the number of values picked within them). */
    countActive: (filters) => getActive(filters).length,
    /** Items passing every active criterion. */
    apply(items, filters, context = {}) {
      const active = getActive(filters);
      if (active.length === 0) return items;
      return items.filter((item) => active.every((def) => def.matches(item, filters, context)));
    },
  };
}
