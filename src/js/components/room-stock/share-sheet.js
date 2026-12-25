import i18next from "../../i18n.js";
import { roomListingService } from "../../services/room-listing-service.js";
import { buildMessage, copyText } from "../room-photos/room-share.js";
import "./share-sheet.css";

const t = (key, opts) =>
  i18next.t(`roomStock.shareSheet.${key}`, { ...opts, interpolation: { escapeValue: false } });
const toast = (message, type) => window.showToast?.(message, type);
const isTouch = () => window.matchMedia("(pointer: coarse)").matches;
const enc = encodeURIComponent;

/**
 * Where a room link can be sent. Add an entry to offer a new app.
 * `open(ctx)` returns a URL to open, or handles it itself (returns null).
 * ctx = { url, text, message }  (message = text + link, ready to paste)
 */
export const SHARE_TARGETS = [
  {
    key: "messenger",
    icon: "bi-messenger",
    color: "#0084ff",
    open: ({ url, message }) => {
      // Phones have the app; computers have no link that fills the message,
      // so copy it and open Messenger to paste.
      if (isTouch()) return `fb-messenger://share/?link=${enc(url)}`;
      copyText(message).then(() => toast(t("pasteHint"), "success")).catch(() => {});
      return "https://www.messenger.com/";
    },
  },
  {
    key: "whatsapp",
    icon: "bi-whatsapp",
    color: "#25d366",
    open: ({ message }) => `https://wa.me/?text=${enc(message)}`,
  },
  {
    key: "facebook",
    icon: "bi-facebook",
    color: "#1877f2",
    open: ({ url }) => `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}`,
  },
  {
    key: "telegram",
    icon: "bi-telegram",
    color: "#229ed9",
    open: ({ url, text }) => `https://t.me/share/url?url=${enc(url)}&text=${enc(text)}`,
  },
];

let closeCurrent = null;

function openSheet({ url, roomLabel, address, minPrice, maxPrice }) {
  closeCurrent?.();
  const { title, text } = buildMessage({ roomLabel, address, minPrice, maxPrice });
  const ctx = { url, text, message: `${text}\n${url}` };

  const root = document.createElement("div");
  root.className = "rs-sheet";
  root.innerHTML = `
    <div class="rs-sheet-backdrop" data-close></div>
    <div class="rs-sheet-panel" role="dialog" aria-modal="true" aria-label="${t("title")}">
      <div class="rs-sheet-grip"></div>
      <div class="rs-sheet-head">
        <div>
          <div class="rs-sheet-title">${t("title")}</div>
          <div class="rs-sheet-sub"></div>
        </div>
        <button class="rs-sheet-x" data-close aria-label="${t("close")}"><i class="bi bi-x-lg"></i></button>
      </div>
      <div class="rs-sheet-apps">
        ${SHARE_TARGETS.map(
          (x) => `<button class="rs-sheet-app" data-target="${x.key}">
            <span class="rs-sheet-ico" style="background:${x.color}"><i class="bi ${x.icon}"></i></span>
            <span>${t(x.key)}</span></button>`,
        ).join("")}
        <button class="rs-sheet-app" data-copy>
          <span class="rs-sheet-ico rs-sheet-ico-copy"><i class="bi bi-link-45deg"></i></span>
          <span>${t("copy")}</span></button>
      </div>
      <div class="rs-sheet-link"></div>
    </div>`;
  root.querySelector(".rs-sheet-sub").textContent = title;
  root.querySelector(".rs-sheet-link").textContent = url;

  const close = () => {
    root.remove();
    document.removeEventListener("keydown", onKey);
    closeCurrent = null;
  };
  const onKey = (e) => e.key === "Escape" && close();
  closeCurrent = close;
  document.addEventListener("keydown", onKey);

  root.addEventListener("click", async (e) => {
    if (e.target.closest("[data-close]")) return close();
    const app = e.target.closest("[data-target]");
    if (app) {
      const target = SHARE_TARGETS.find((x) => x.key === app.dataset.target);
      const href = target.open(ctx);
      if (href) window.open(href, "_blank", "noopener");
      return close();
    }
    if (e.target.closest("[data-copy]")) {
      try {
        await copyText(ctx.message);
        toast(i18next.t("roomPhotos.linkCopied"), "success");
      } catch {
        window.prompt(i18next.t("roomPhotos.copyManually"), url);
      }
      close();
    }
  });

  document.body.appendChild(root);
  root.querySelector("[data-target]")?.focus();
}

/** Makes (or reuses) the room's public link, then lets the admin pick an app. */
export async function shareRoomVia({ propertyId, room, roomLabel, address, listing }) {
  try {
    const url = listing?.shareUrl || (await roomListingService.enableShare(propertyId, room)).shareUrl;
    openSheet({ url, roomLabel, address, minPrice: listing?.minPrice, maxPrice: listing?.maxPrice });
  } catch (error) {
    toast(error.message, "error");
  }
}
