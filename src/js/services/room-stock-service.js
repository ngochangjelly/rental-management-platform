/**
 * Room stock - API client.
 *
 * One call returns every room of every live property with its price, cover
 * photo and availability (see backend services/roomStock). Kept for a minute
 * so flipping between screens is instant; a photo change drops the cache so
 * covers and photo counts never go stale (room-listings:changed is fired by
 * room-listing-service).
 */

const CACHE_TTL_MS = 60 * 1000;

let cached = null; // { at, promise }

window.addEventListener("room-listings:changed", () => {
  cached = null;
});

export const roomStockService = {
  /** @returns {Promise<{today: string, rooms: object[]}>} */
  load({ fresh = false } = {}) {
    if (!fresh && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.promise;

    const promise = window.API.get(window.API_CONFIG.ENDPOINTS.ROOM_STOCK)
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!response.ok || !data?.success) {
          throw new Error(data?.error || data?.message || `Request failed (${response.status})`);
        }
        return { today: data.today, rooms: data.rooms || [] };
      });

    cached = { at: Date.now(), promise };
    promise.catch(() => {
      if (cached?.promise === promise) cached = null; // never cache a failure
    });
    return promise;
  },
};
