// Subcommands. Each returns the text to print; errors are thrown as DockError.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DockError,
  dockSlots,
  isSpacer,
  openArgs,
  pathToFileUrl,
  persistentApps,
  resolveSlot,
  type DockApp,
} from "./core/dock";
import { plistFromJson, plistToJson, type PlistDict, type PlistValue } from "./core/plist";
import * as system from "./system";

export type Source = "plist" | "live";

export interface Context {
  target: system.Target;
  source: Source;
  json: boolean;
  restart: boolean;
  dryRun: boolean;
  position?: number;
}

export function readSlots(ctx: Context): DockApp[] {
  return ctx.source === "live" ? system.readLiveSlots() : dockSlots(system.readPlist(ctx.target.path));
}

export function list(ctx: Context): string {
  const slots = readSlots(ctx);
  if (ctx.json) {
    return JSON.stringify(
      slots.map(({ slot, name, path, bundleId }) => ({ slot, name, path, bundleId })),
      null,
      2,
    );
  }
  const width = Math.max(...slots.map((s) => s.name.length));
  const digits = String(slots.length - 1).length;
  return slots
    .map((s) => `${String(s.slot).padStart(digits)}  ${s.name.padEnd(width)}  ${s.path ?? ""}`.trimEnd())
    .join("\n");
}

export function switchTo(ctx: Context, query: string | undefined): string {
  if (query === undefined) throw new DockError("usage: dockctl switch <index|name>", 2);
  const app = resolveSlot(readSlots(ctx), query);
  return system.openApp(openArgs(app), ctx.dryRun) ?? "";
}

// ─── Writes ─────────────────────────────────────────────────────────────────

function edit(ctx: Context, change: (tiles: PlistValue[], slots: DockApp[]) => string): string {
  const root = system.readForWrite(ctx.target) as PlistDict;
  const tiles = [...persistentApps(root)];
  const message = change(tiles, dockSlots({ "persistent-apps": tiles }));
  system.writePlist(ctx.target, { ...root, "persistent-apps": tiles });
  const lines = [message];
  if (ctx.restart) {
    const dry = system.restartDock(ctx.dryRun);
    if (dry) lines.push(dry);
  } else if (ctx.target.isUserDock) {
    lines.push("Run `killall Dock` or pass --restart to see the change.");
  }
  return lines.join("\n");
}

function pinnedSlot(slots: DockApp[], query: string, label: string): DockApp {
  const app = resolveSlot(slots, query);
  if (app.slot === 0) throw new DockError(`Finder is always first in the Dock and cannot be ${label}`);
  return app;
}

function parseSlotNumber(value: string | undefined, max: number, what: string): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new DockError(`${what} must be a slot number between 1 and ${max}`, 2);
  }
  const number = Number(value);
  if (number < 1 || number > max) {
    throw new DockError(`${what} ${number} is out of range: use 1..${max}`, 2);
  }
  return number;
}

/** Index in `tiles` that puts a tile at app slot `position` (1-based, may be N+1). */
function insertionIndex(tiles: PlistValue[], position: number): number {
  const slots = dockSlots({ "persistent-apps": tiles });
  const occupant = slots[position];
  if (occupant) return occupant.tileIndex;
  const last = slots[slots.length - 1]!;
  return last.slot === 0 ? tiles.length : last.tileIndex + 1;
}

export function makeTile(appPath: string, bundleId: string | null): PlistDict {
  const label = (appPath.split("/").pop() ?? appPath).replace(/\.app$/i, "");
  const tileData: PlistDict = {
    "file-data": { _CFURLString: pathToFileUrl(appPath), _CFURLStringType: 15n },
    "file-label": label,
    "file-type": 41n,
  };
  if (bundleId) tileData["bundle-identifier"] = bundleId;
  return { "tile-data": tileData, "tile-type": "file-tile" };
}

export function add(ctx: Context, appArg: string | undefined): string {
  if (!appArg) throw new DockError("usage: dockctl add <app-path> [--position <1..N>]", 2);
  const appPath = resolve(appArg).replace(/\/+$/, "");
  if (!system.isDirectory(appPath)) throw new DockError(`not an app bundle: ${appPath}`);
  return edit(ctx, (tiles, slots) => {
    const existing = slots.find((s) => s.path === appPath);
    if (existing) throw new DockError(`${existing.name} is already in the Dock at slot ${existing.slot}`);
    const max = slots.length; // N + 1
    const position =
      ctx.position === undefined ? max : parseSlotNumber(String(ctx.position), max, "--position");
    const tile = makeTile(appPath, system.bundleIdentifier(appPath));
    tiles.splice(insertionIndex(tiles, position), 0, tile);
    return `Added ${(tile["tile-data"] as PlistDict)["file-label"]} at slot ${position}`;
  });
}

export function remove(ctx: Context, query: string | undefined): string {
  if (query === undefined) throw new DockError("usage: dockctl remove <index|name>", 2);
  return edit(ctx, (tiles, slots) => {
    const app = pinnedSlot(slots, query, "removed");
    tiles.splice(app.tileIndex, 1);
    return `Removed ${app.name} from slot ${app.slot}`;
  });
}

export function move(ctx: Context, from: string | undefined, to: string | undefined): string {
  if (from === undefined || to === undefined) {
    throw new DockError("usage: dockctl move <from-index> <to-index>", 2);
  }
  return edit(ctx, (tiles, slots) => {
    const max = slots.length - 1;
    if (max < 1) throw new DockError("the Dock has no pinned apps to move");
    const source = slots[parseSlotNumber(from, max, "from")]!;
    const destination = parseSlotNumber(to, max, "to");
    if (source.slot === destination) return `${source.name} is already at slot ${destination}`;
    const [tile] = tiles.splice(source.tileIndex, 1);
    tiles.splice(insertionIndex(tiles, destination), 0, tile!);
    return `Moved ${source.name} from slot ${source.slot} to slot ${destination}`;
  });
}

// ─── Backup / restore ───────────────────────────────────────────────────────

export const BACKUP_FORMAT = "dockctl-backup";

export function backup(ctx: Context, file: string | undefined): string {
  const root = system.readPlist(ctx.target.path);
  const tiles = persistentApps(root);
  const document = {
    format: BACKUP_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    apps: dockSlots(root)
      .filter((s) => s.slot > 0)
      .map(({ slot, name, path, bundleId }) => ({ slot, name, path, bundleId })),
    tiles: tiles.map(plistToJson),
  };
  const text = JSON.stringify(document, null, 2) + "\n";
  if (!file || file === "-") return text.trimEnd();
  writeFileSync(file, text);
  return `Backed up ${document.apps.length} apps to ${file}`;
}

function tilesFromBackup(document: unknown): PlistValue[] {
  const doc = document as { format?: unknown; tiles?: unknown; apps?: unknown };
  if (!doc || typeof doc !== "object" || doc.format !== BACKUP_FORMAT) {
    throw new DockError(`not a dockctl backup (expected "format": "${BACKUP_FORMAT}")`);
  }
  if (Array.isArray(doc.tiles)) {
    const tiles = doc.tiles.map(plistFromJson);
    for (const tile of tiles) {
      if (!tile || typeof tile !== "object" || Array.isArray(tile) || !("tile-type" in tile)) {
        throw new DockError("backup contains a tile without tile-type");
      }
    }
    return tiles;
  }
  if (Array.isArray(doc.apps)) {
    return doc.apps.map((app: { path?: unknown }) => {
      if (typeof app?.path !== "string") throw new DockError("backup app entry has no path");
      return makeTile(app.path, system.bundleIdentifier(app.path));
    });
  }
  throw new DockError("backup has neither tiles nor apps");
}

export function restore(ctx: Context, file: string | undefined): string {
  if (!file) throw new DockError("usage: dockctl restore <file>", 2);
  if (!existsSync(file)) throw new DockError(`backup not found: ${file}`);
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new DockError(`backup is not valid JSON: ${(error as Error).message}`);
  }
  const restored = tilesFromBackup(document);
  return edit(ctx, (tiles) => {
    tiles.splice(0, tiles.length, ...restored);
    const count = restored.filter((t) => !isSpacer(t)).length;
    return `Restored ${count} apps from ${file}`;
  });
}
