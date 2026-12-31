// Subcommands. Each returns the text to print; errors are thrown as DockError.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DockError,
  FINDER_SLOT,
  FIRST_PINNED_SLOT,
  appAtSlot,
  dockSlots,
  isSpacer,
  openArgs,
  pathToFileUrl,
  persistentApps,
  resolveSlot,
  type DockApp,
} from "./core/dock";
import { plistFromJson, plistToJson, type PlistDict, type PlistValue } from "./core/plist";
import * as hud from "./hud";
import * as system from "./system";

export type Source = "plist" | "live";

export interface Context {
  target: system.Target;
  source: Source;
  json: boolean;
  restart: boolean;
  dryRun: boolean;
  position?: number;
  /** The app at the slot, for `switch`. */
  app?: string;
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
  const digits = String(slots[slots.length - 1]?.slot ?? FINDER_SLOT).length;
  return slots
    .map((s) => `${String(s.slot).padStart(digits)}  ${s.name.padEnd(width)}  ${s.path ?? ""}`.trimEnd())
    .join("\n");
}

export async function switchTo(ctx: Context, query: string | undefined, options?: hud.HudOptions): Promise<string> {
  if (query === undefined) throw new DockError("usage: dockctl switch <index|name>", 2);
  const pinned = readSlots(ctx);
  const app = ctx.app === undefined ? resolveSlot(pinned, query) : appAtSlot(pinned, query, ctx.app);
  const slots = ctx.app === undefined ? pinned : [...pinned.filter((s) => s.slot !== app.slot), app];
  if (ctx.dryRun || !options?.enabled) return system.openApp(openArgs(app), ctx.dryRun) ?? "";
  // The HUD request goes out while `open` runs, so it appears as the app comes forward.
  // It is fire-and-forget: whatever happens to it, the switch's own result stands.
  const notify = hud.sendHud(hud.showRequest(app, slots, options), { spawn: true, timeoutMs: 300 }).catch(() => null);
  try {
    await system.openAppAsync(openArgs(app));
  } finally {
    await notify;
  }
  return "";
}

// ─── HUD ────────────────────────────────────────────────────────────────────

function slotsOrEmpty(ctx: Context): DockApp[] {
  try {
    return readSlots(ctx);
  } catch {
    return [];
  }
}

export async function hudStatus(ctx: Context): Promise<string> {
  const binary = hud.findHudBinary();
  const slots = hud.stripSlots(slotsOrEmpty(ctx));
  const result = binary
    ? await hud.sendHud({ v: 1, action: "status", slots }, { spawn: true, awaitSpawned: true, timeoutMs: 1000 })
    : ({ status: "unavailable", error: "dockctl-hud is not installed" } as const);
  const reply = result.status === "delivered" ? result.reply : null;
  if (ctx.json) {
    return JSON.stringify(
      {
        helper: binary,
        socket: hud.socketPath(),
        running: reply !== null,
        ...(reply ?? {}),
        ...(result.status === "unavailable" ? { error: result.error } : {}),
        slots: slots.length,
      },
      null,
      2,
    );
  }
  const lines = [
    `helper         ${binary ?? "not found (build with bun run build, install dist/dockctl-hud next to dockctl)"}`,
    `socket         ${hud.socketPath()}`,
  ];
  if (!reply) {
    lines.push(`running        no${result.status === "unavailable" ? ` (${result.error})` : ""}`);
    return lines.join("\n");
  }
  const reason = typeof reply.fallbackReason === "string" ? reply.fallbackReason : null;
  lines.push(
    `running        yes (pid ${reply.pid}, version ${reply.version})`,
    `accessibility  ${reply.axTrusted ? "granted" : "not granted: the HUD shows at the bottom centre of the screen"}`,
    `dock           ${reply.dockFound ? `found, ${reply.orientation}` : "not found"}`,
    `dock icons     ${reply.matchedCount}/${slots.length} slots matched, ${reply.visibleCount ?? 0} on screen`,
  );
  if (reason) lines.push(`fallback       ${reason}`);
  return lines.join("\n");
}

export async function hudPreview(ctx: Context, query: string | undefined, options: hud.HudOptions): Promise<string> {
  if (query === undefined) throw new DockError("usage: dockctl hud preview <index|name>", 2);
  const slots = readSlots(ctx);
  const app = resolveSlot(slots, query);
  const request = hud.showRequest(app, slots, options);
  if (ctx.dryRun) return JSON.stringify(request);
  const result = await hud.sendHud(request, { spawn: true, timeoutMs: 1000 });
  if (result.status === "unavailable") throw new DockError(`HUD unavailable: ${result.error}`);
  return "";
}

export async function hudStop(): Promise<string> {
  const result = await hud.sendHud({ v: 1, action: "stop" }, { spawn: false, timeoutMs: 1000 });
  if (result.status === "delivered") return "Stopped the HUD helper";
  if (result.status === "not-running") return "The HUD helper is not running";
  throw new DockError(`cannot stop the HUD helper: ${result.status === "unavailable" ? result.error : result.status}`);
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

const finderIsFixed = (label: string) =>
  `Finder is always slot ${FINDER_SLOT} in the Dock and cannot be ${label}; pinned apps start at slot ${FIRST_PINNED_SLOT}`;

function pinnedSlot(slots: DockApp[], query: string, label: string): DockApp {
  const app = resolveSlot(slots, query);
  if (app.slot === FINDER_SLOT) throw new DockError(finderIsFixed(label));
  return app;
}

/** A pinned-app slot number in 2..max. Slot 1 is Finder and never a valid source or target. */
function parseSlotNumber(value: string | undefined, max: number, what: string, label: string): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new DockError(`${what} must be a slot number between ${FIRST_PINNED_SLOT} and ${max}`, 2);
  }
  const number = Number(value);
  if (number === FINDER_SLOT) throw new DockError(finderIsFixed(label), 2);
  if (number < FIRST_PINNED_SLOT || number > max) {
    throw new DockError(`${what} ${number} is out of range: use ${FIRST_PINNED_SLOT}..${max}`, 2);
  }
  return number;
}

/** Index in `tiles` that puts a tile at slot `position` (2..N+2; slot 1 is Finder). */
function insertionIndex(tiles: PlistValue[], position: number): number {
  const slots = dockSlots({ "persistent-apps": tiles });
  const occupant = slots.find((s) => s.slot === position && s.slot !== FINDER_SLOT);
  if (occupant) return occupant.tileIndex;
  const last = slots[slots.length - 1]!;
  return last.slot === FINDER_SLOT ? tiles.length : last.tileIndex + 1;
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
  if (!appArg) throw new DockError(`usage: dockctl add <app-path> [--position <${FIRST_PINNED_SLOT}..N>]`, 2);
  const appPath = resolve(appArg).replace(/\/+$/, "");
  if (!system.isDirectory(appPath)) throw new DockError(`not an app bundle: ${appPath}`);
  return edit(ctx, (tiles, slots) => {
    const existing = slots.find((s) => s.path === appPath);
    if (existing) throw new DockError(`${existing.name} is already in the Dock at slot ${existing.slot}`);
    const max = slots.length + 1; // one past the last slot: append
    // --position 1 is Finder's slot, so it means "first pinned app", slot 2.
    const requested = ctx.position === FINDER_SLOT ? FIRST_PINNED_SLOT : ctx.position;
    const position =
      requested === undefined ? max : parseSlotNumber(String(requested), max, "--position", "displaced");
    const tile = makeTile(appPath, system.bundleIdentifier(appPath));
    tiles.splice(insertionIndex(tiles, position), 0, tile);
    const note = requested !== ctx.position ? ` (slot ${FINDER_SLOT} is always Finder)` : "";
    return `Added ${(tile["tile-data"] as PlistDict)["file-label"]} at slot ${position}${note}`;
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
    const max = slots.length; // the last slot
    if (max < FIRST_PINNED_SLOT) throw new DockError("the Dock has no pinned apps to move");
    const source = slots[parseSlotNumber(from, max, "from", "moved") - 1]!;
    const destination = parseSlotNumber(to, max, "to", "displaced");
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
      .filter((s) => s.slot !== FINDER_SLOT)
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
