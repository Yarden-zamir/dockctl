// Runs `dockctl` when it is installed, and otherwise reads the Dock plist itself, so the extension
// works before the CLI is installed.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dockSlots, openArgs, resolveSlot, type DockApp } from "./core/dock";
import { parsePlistXml } from "./core/plist";

export type { DockApp };

export function findDockctl(): string | null {
  const dirs = [
    ...(process.env.PATH ?? "").split(":").filter(Boolean),
    join(homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  for (const dir of dirs) {
    const candidate = join(dir, "dockctl");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const plistPath = () => join(homedir(), "Library/Preferences/com.apple.dock.plist");

const run = (file: string, args: string[]) =>
  String(execFileSync(file, args, { encoding: "utf8", timeout: 10_000 }));

function readSlotsDirectly(): DockApp[] {
  return dockSlots(parsePlistXml(run("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", plistPath()])));
}

export function readSlots(): DockApp[] {
  const dockctl = findDockctl();
  if (dockctl) {
    try {
      const slots = JSON.parse(run(dockctl, ["list", "--json"])) as Omit<DockApp, "tileIndex">[];
      return slots.map((slot) => ({ ...slot, tileIndex: -1 }));
    } catch {
      // An old or broken install: fall through to reading the plist.
    }
  }
  return readSlotsDirectly();
}

/** Brings the app in `slot` forward and returns its name when known. */
export function switchSlot(slot: number | string): string | null {
  const dockctl = findDockctl();
  if (dockctl) {
    run(dockctl, ["switch", String(slot)]);
    return null;
  }
  const app = resolveSlot(readSlotsDirectly(), String(slot));
  run("/usr/bin/open", openArgs(app));
  return app.name;
}

export const errorMessage = (error: unknown): string => {
  const e = error as { stderr?: unknown; message?: unknown };
  const stderr = typeof e?.stderr === "string" ? e.stderr.trim() : "";
  return (stderr || String(e?.message ?? error)).replace(/^dockctl: /, "");
};
