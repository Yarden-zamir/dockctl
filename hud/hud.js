// Renders HUD state into the stable DOM. Called by dockctl-hud with a JSON string argument; every
// value lands in textContent, dataset or a numeric style, never in markup or code.
(() => {
  "use strict";
  const root = document.getElementById("dock-hud");
  const key = root.querySelector(".hud-key");
  const name = root.querySelector(".hud-name");
  const strip = root.querySelector(".hud-strip");
  const custom = document.getElementById("custom-theme");
  const MARGIN = 8;
  /** Keeps the pointer off rounded corners when the HUD is clamped at a screen edge. */
  const ARROW_INSET = 14;
  let current = 0;
  let stripSignature = "";

  const keyLabel = (slot) => (slot >= 1 && slot <= 20 ? `F${slot}` : String(slot));
  const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));
  const num = (value, fallback = 0) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
  const shown = (element) => getComputedStyle(element).display !== "none";

  function buildStrip(slots) {
    const signature = JSON.stringify(slots.map((s) => [s.slot, s.name]));
    if (signature !== stripSignature) {
      stripSignature = signature;
      strip.replaceChildren(
        ...slots.map((s) => {
          const item = document.createElement("div");
          item.className = "hud-slot-item";
          item.dataset.slot = String(s.slot);
          const k = document.createElement("span");
          k.className = "hud-slot-key";
          k.textContent = keyLabel(s.slot);
          const n = document.createElement("span");
          n.className = "hud-slot-name";
          n.textContent = String(s.name);
          item.append(k, n);
          return item;
        }),
      );
    }
    const items = [...strip.children];
    slots.forEach((s, i) => {
      const item = items[i];
      item.dataset.selected = s.selected ? "true" : "false";
      item.style.removeProperty("--slot-center");
    });
    return items;
  }

  function place(state, items) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const orientation = state.orientation;
    const anchorX = num(state.anchor?.x, vw / 2);
    const anchorY = num(state.anchor?.y, vh);
    const vertical = orientation === "left" || orientation === "right";
    const useStrip = shown(strip);
    const aligned = useStrip && state.aligned === true && items.length > 0;
    root.dataset.aligned = aligned ? "true" : "false";
    root.style.transform = "none";
    root.style.width = "";
    root.style.height = "";
    strip.style.marginLeft = strip.style.marginTop = strip.style.width = strip.style.height = "";

    if (aligned) {
      // Badges sit over their Dock icons: the strip spans the first to the last icon centre.
      const centers = state.slots.map((s) => num(s.center, NaN));
      const pad = 22;
      const start = Math.min(...centers) - pad;
      const span = Math.max(...centers) - Math.min(...centers) + pad * 2;
      items.forEach((item, i) => item.style.setProperty("--slot-center", `${centers[i] - start}px`));
      if (vertical) {
        root.style.height = `${vh}px`;
        strip.style.marginTop = `${start}px`;
        strip.style.height = `${span}px`;
        const w = root.offsetWidth;
        root.style.transform = `translate(${orientation === "left" ? anchorX : anchorX - w}px, 0px)`;
      } else {
        root.style.width = `${vw}px`;
        strip.style.marginLeft = `${start}px`;
        strip.style.width = `${span}px`;
        const h = root.offsetHeight;
        root.style.transform = `translate(0px, ${anchorY - h}px)`;
      }
      return;
    }

    const w = root.offsetWidth;
    const h = root.offsetHeight;
    // Centre on the selected badge for a strip, on the whole pill otherwise.
    const selected = useStrip ? items.find((item) => item.dataset.selected === "true") : null;
    let x;
    let y;
    let arrow;
    if (vertical) {
      const center = selected ? selected.offsetTop + selected.offsetHeight / 2 : h / 2;
      y = clamp(anchorY - center, MARGIN, vh - h - MARGIN);
      x = orientation === "left" ? anchorX : anchorX - w;
      arrow = clamp(anchorY - y, ARROW_INSET, h - ARROW_INSET);
    } else {
      const center = selected ? selected.offsetLeft + selected.offsetWidth / 2 : w / 2;
      x = clamp(anchorX - center, MARGIN, vw - w - MARGIN);
      y = anchorY - h;
      arrow = clamp(anchorX - x, ARROW_INSET, w - ARROW_INSET);
    }
    root.style.setProperty("--arrow-offset", `${arrow}px`);
    root.style.transform = `translate(${x}px, ${y}px)`;
  }

  window.dockHud = {
    render(state) {
      const seq = num(state.seq);
      if (seq < current) return false;
      current = seq;
      if (typeof state.customCss === "string") custom.textContent = state.customCss;
      root.dataset.theme = String(state.theme || "glass-pill");
      root.dataset.orientation = String(state.orientation || "fallback");
      root.dataset.slot = String(num(state.slot));
      root.dataset.reduceMotion = state.reduceMotion ? "true" : "false";
      key.textContent = keyLabel(num(state.slot));
      name.textContent = String(state.name ?? "");
      const slots = Array.isArray(state.slots) ? state.slots : [];
      const items = buildStrip(slots);
      root.dataset.visible = "true";
      place(state, items);
      return true;
    },
    hide(seq) {
      if (seq !== current) return false;
      root.dataset.visible = "false";
      return true;
    },
  };
})();
