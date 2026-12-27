/**
 * Hover and press animations, using Motion (https://motion.dev).
 *
 * Mouse: cards lift on hover. Mouse and touch: cards, list rows and buttons
 * shrink slightly while pressed, then spring back.
 *
 * Listeners sit on the document, so cards rendered later are covered too.
 * Nothing runs when the user has "reduce motion" turned on.
 */
import { animate } from "motion";

const CARDS = ".property-grid-card:not(.property-card-locked), .feature-card, .stat-card";
const ROWS = ".pm-row:not(.pm-row-skeleton)";
const BUTTONS = ".btn";
const TARGETS = `${CARDS}, ${ROWS}, ${BUTTONS}`;

const SPRING = { type: "spring", stiffness: 420, damping: 26 };
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const hovered = new WeakSet();
let pressed = null;

function findTarget(node) {
  if (reducedMotion.matches || !(node instanceof Element)) return null;
  const el = node.closest(TARGETS); // innermost only: a button inside a card
  if (!el || el.matches(":disabled, .disabled")) return null;
  if (el.matches(BUTTONS) && !el.classList.contains("ix")) {
    // Joined buttons would split apart; buttons positioned with a CSS
    // transform would jump.
    if (el.closest(".btn-group, .input-group")) return null;
    if (getComputedStyle(el).transform !== "none") return null;
  }
  return el;
}

function settle(el) {
  const isPressed = el === pressed;
  const lifted = hovered.has(el) && el.matches(CARDS);
  const scale = isPressed ? (el.matches(BUTTONS) ? 0.95 : 0.975) : 1;
  el.classList.add("ix");
  const animation = animate(el, { y: lifted && !isPressed ? -4 : 0, scale }, SPRING);
  if (!isPressed && !lifted) {
    animation.then(() => {
      // Back at rest: remove what we added so the stylesheet is in charge again.
      if (el === pressed || hovered.has(el)) return;
      el.style.transform = "";
      el.classList.remove("ix");
    });
  }
}

function setHover(event, isOver) {
  if (event.pointerType !== "mouse") return;
  const el = findTarget(event.target);
  if (!el || !el.matches(CARDS) || el.contains(event.relatedTarget)) return;
  if (isOver) hovered.add(el);
  else hovered.delete(el);
  settle(el);
}

function release() {
  const el = pressed;
  if (!el) return;
  pressed = null;
  settle(el);
}

// CSS transitions on transform would lag behind the spring.
const style = document.createElement("style");
style.textContent =
  ".ix { transition-property: color, background-color, border-color, box-shadow !important; }";
document.head.appendChild(style);

document.addEventListener("pointerover", (e) => setHover(e, true));
document.addEventListener("pointerout", (e) => setHover(e, false));
document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  pressed = findTarget(e.target);
  if (pressed) settle(pressed);
});
// pointercancel fires when a touch turns into a scroll.
["pointerup", "pointercancel", "dragstart"].forEach((type) =>
  document.addEventListener(type, release),
);
