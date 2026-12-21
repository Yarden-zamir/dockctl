// Runs `dockctl` when it is installed, and otherwise reads the Dock plist itself, so the extension
// works before the CLI is installed.

import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dockSlots, openArgs, resolveSlot, type DockApp } from "./core/dock";
import { resolveHudOptions, showRequest } from "./core/hud";
import { parsePlistXml } from "./core/plist";

export type { DockApp };

/** Extension preferences for the Dock HUD (see package.json). */
export interface HudPreferences {
  hudEnabled?: boolean;
  hudTheme?: string;
  hudCustomCSS?: string;
  hudDurationMs?: string;
}

function findTool(name: string): string | null {
  const dirs = [
    ...(process.env.PATH ?? "").split(":").filter(Boolean),
    join(homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  for (const dir of dirs) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export const findDockctl = () => findTool("dockctl");

/** The DOCKCTL_HUD_* variables `dockctl switch` reads, from the extension's preferences. */
export function hudEnvironment(preferences: HudPreferences = {}): Record<string, string> {
  const env: Record<string, string> = { DOCKCTL_HUD: preferences.hudEnabled === false ? "0" : "1" };
  if (preferences.hudTheme) env.DOCKCTL_HUD_THEME = preferences.hudTheme;
  if (preferences.hudCustomCSS) env.DOCKCTL_HUD_CUSTOM_CSS = preferences.hudCustomCSS;
  if (preferences.hudDurationMs?.trim()) env.DOCKCTL_HUD_DURATION_MS = preferences.hudDurationMs.trim();
  return env;
}

const plistPath = () => join(homedir(), "Library/Preferences/com.apple.dock.plist");

const run = (file: string, args: string[], env?: Record<string, string | undefined>) =>
  String(execFileSync(file, args, { encoding: "utf8", timeout: 10_000, ...(env ? { env } : {}) }));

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

/**
 * Without dockctl, asks dockctl-hud directly when it is installed. Best effort: the helper shows the
 * request itself, or forwards it to the instance already running, and nothing here can fail a switch.
 */
function showHudDirectly(app: DockApp, slots: DockApp[], env: Record<string, string | undefined>): void {
  try {
    const options = resolveHudOptions({}, env);
    const helper = options.enabled ? findTool("dockctl-hud") : null;
    if (!helper) return;
    const request = Buffer.from(JSON.stringify(showRequest(app, slots, options))).toString("base64");
    spawn(helper, ["--request", request], { detached: true, stdio: "ignore", env }).unref();
  } catch {
    // The HUD is optional.
  }
}

/** Brings the app in `slot` forward and returns its name when known. */
export function switchSlot(slot: number | string, preferences: HudPreferences = {}): string | null {
  const env = { ...process.env, ...hudEnvironment(preferences) };
  const dockctl = findDockctl();
  if (dockctl) {
    run(dockctl, ["switch", String(slot)], env);
    return null;
  }
  const slots = readSlotsDirectly();
  const app = resolveSlot(slots, String(slot));
  run("/usr/bin/open", openArgs(app));
  showHudDirectly(app, slots, env);
  return app.name;
}

export const errorMessage = (error: unknown): string => {
  const e = error as { stderr?: unknown; message?: unknown };
  const stderr = typeof e?.stderr === "string" ? e.stderr.trim() : "";
  return (stderr || String(e?.message ?? error)).replace(/^dockctl: /, "");
};
