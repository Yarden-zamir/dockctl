// Dock model shared by the CLI and the extension. Pure functions over parsed plist values.

import type { PlistDict, PlistValue } from "./plist";

export const FINDER_PATH = "/System/Library/CoreServices/Finder.app";
/** Finder is always the first Dock slot, as the user sees it. */
export const FINDER_SLOT = 1;
/** The first pinned app after Finder. */
export const FIRST_PINNED_SLOT = 2;

export interface DockApp {
  /** 1 is Finder; 2..N+1 are pinned apps in Dock order (spacers are not numbered). */
  slot: number;
  name: string;
  path: string | null;
  bundleId: string | null;
  /** Index into `persistent-apps`, or -1 for Finder. */
  tileIndex: number;
}

export class DockError extends Error {
  constructor(
    message: string,
    public readonly exitCode = 1,
  ) {
    super(message);
  }
}

export const finderSlot = (): DockApp => ({
  slot: FINDER_SLOT,
  name: "Finder",
  path: FINDER_PATH,
  bundleId: "com.apple.finder",
  tileIndex: -1,
});

const asDict = (value: PlistValue | undefined): PlistDict | undefined =>
  value && typeof value === "object" && !Array.isArray(value) && value.constructor === Object
    ? (value as PlistDict)
    : undefined;

const asString = (value: PlistValue | undefined): string | null =>
  typeof value === "string" ? value : null;

/** `file:///Applications/Foo%20Bar.app/` → `/Applications/Foo Bar.app` */
export function fileUrlToPath(url: string): string | null {
  if (url.startsWith("/")) return url.replace(/\/+$/, "") || "/";
  if (!url.startsWith("file://")) return null;
  let rest = url.slice("file://".length);
  if (rest.startsWith("localhost/")) rest = rest.slice("localhost".length);
  try {
    rest = decodeURIComponent(rest);
  } catch {
    return null;
  }
  return rest.replace(/\/+$/, "") || "/";
}

export function pathToFileUrl(path: string): string {
  const encoded = path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `file://${encoded}/`;
}

const appNameFromPath = (path: string): string =>
  (path.split("/").pop() ?? path).replace(/\.app$/i, "");

export const isSpacer = (tile: PlistValue): boolean => {
  const type = asString(asDict(tile)?.["tile-type"]);
  return type !== null && type.includes("spacer");
};

export function persistentApps(root: PlistValue): PlistValue[] {
  const dict = asDict(root);
  if (!dict) throw new DockError("Dock plist root is not a dictionary");
  const apps = dict["persistent-apps"];
  if (apps === undefined) return [];
  if (!Array.isArray(apps)) throw new DockError("persistent-apps is not an array");
  return apps;
}

export function tileToApp(tile: PlistValue, slot: number, tileIndex: number): DockApp {
  const data = asDict(asDict(tile)?.["tile-data"]) ?? {};
  const url = asString(asDict(data["file-data"])?.["_CFURLString"]);
  const path = url ? fileUrlToPath(url) : null;
  const name = asString(data["file-label"]) ?? (path ? appNameFromPath(path) : `Tile ${tileIndex}`);
  return { slot, name, path, bundleId: asString(data["bundle-identifier"]), tileIndex };
}

/** Slot 1 = Finder, then every non-spacer `persistent-apps` tile numbered 2..N+1, so `slots[i].slot === i + 1`. */
export function dockSlots(root: PlistValue): DockApp[] {
  const slots = [finderSlot()];
  persistentApps(root).forEach((tile, tileIndex) => {
    if (!isSpacer(tile)) slots.push(tileToApp(tile, slots.length + 1, tileIndex));
  });
  return slots;
}

/**
 * Resolves `<index|name>`. Digits are a slot number; otherwise the match is case-insensitive,
 * trying exact name, exact bundle file name, bundle id, then a unique prefix, then a unique substring.
 */
export function resolveSlot(slots: DockApp[], query: string): DockApp {
  const trimmed = query.trim();
  if (trimmed === "") throw new DockError("missing app index or name", 2);
  if (/^\d+$/.test(trimmed)) {
    const slot = Number(trimmed);
    const app = slots.find((s) => s.slot === slot);
    if (!app) {
      const range = `the Dock has slots ${FINDER_SLOT}..${slots.length}, with Finder at ${FINDER_SLOT}`;
      throw new DockError(slot < FINDER_SLOT ? `slot ${slot} does not exist: ${range}` : `slot ${slot} is empty: ${range}`);
    }
    return app;
  }
  const needle = trimmed.toLowerCase();
  const tiers: Array<(app: DockApp) => boolean> = [
    (a) => a.name.toLowerCase() === needle,
    (a) => !!a.path && appNameFromPath(a.path).toLowerCase() === needle,
    (a) => a.bundleId?.toLowerCase() === needle,
    (a) => a.name.toLowerCase().startsWith(needle),
    (a) => a.name.toLowerCase().includes(needle),
  ];
  for (const tier of tiers) {
    const matches = slots.filter(tier);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      const names = matches.map((m) => `${m.slot}:${m.name}`).join(", ");
      throw new DockError(`"${query}" matches more than one app (${names}); use a slot number`);
    }
  }
  throw new DockError(`no Dock app matches "${query}"`);
}

/**
 * The app that the caller sees at a slot. The plist has only pinned apps, and the Dock also shows
 * running ones after them, so a caller that reads the Dock itself says which app it is.
 */
export function appAtSlot(slots: DockApp[], query: string, path: string): DockApp {
  const slot = /^\d+$/.test(query.trim()) ? Number(query) : 0;
  if (slot < FINDER_SLOT) throw new DockError("--app needs a slot number", 2);
  if (!path.startsWith("/")) throw new DockError("--app must be a full path", 2);
  const app = path.replace(/\/+$/, "");
  const pinned = slots.find((s) => s.path === app);
  return { ...(pinned ?? { name: appNameFromPath(app), path: app, bundleId: null, tileIndex: -1 }), slot };
}

/** Command that brings an app forward: `open <path>`, or `open -a <name>` without a path. */
export function openArgs(app: Pick<DockApp, "name" | "path">): string[] {
  return app.path ? [app.path] : ["-a", app.name];
}
