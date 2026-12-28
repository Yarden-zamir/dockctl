// Everything a hotkey press needs, inside the host app. A press must not wait for a process to
// start: a busy Mac, or its security software, can hold every launch for seconds.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DockError, dockSlots, openArgs, resolveSlot, type DockApp } from "./core/dock";
import { HUD_REQUEST_FILE, resolveHudOptions, showRequest, type HudRequest } from "./core/hud";
import { parsePlist } from "./core/plist";

export type { DockApp };

/** Extension preferences for the Dock HUD (see package.json). */
export interface HudPreferences {
  hudEnabled?: boolean;
  hudTheme?: string;
  hudCustomCSS?: string;
  hudDurationMs?: string;
}

/** The host's own `open`, which activates an app without starting `/usr/bin/open`. */
export type OpenInHost = (path: string) => Promise<unknown>;

/** The extension's preferences as the DOCKCTL_HUD_* variables that `resolveHudOptions` reads. */
export function hudEnvironment(preferences: HudPreferences = {}): Record<string, string> {
  const env: Record<string, string> = { DOCKCTL_HUD: preferences.hudEnabled === false ? "0" : "1" };
  if (preferences.hudTheme) env.DOCKCTL_HUD_THEME = preferences.hudTheme;
  if (preferences.hudCustomCSS) env.DOCKCTL_HUD_CUSTOM_CSS = preferences.hudCustomCSS;
  if (preferences.hudDurationMs?.trim()) env.DOCKCTL_HUD_DURATION_MS = preferences.hudDurationMs.trim();
  return env;
}

const plistPath = () => process.env.DOCKCTL_PLIST || join(homedir(), "Library/Preferences/com.apple.dock.plist");

/** The Dock's slots, read from its plist in this process. */
export const readSlots = (): DockApp[] => dockSlots(parsePlist(readFileSync(plistPath())));

// ─── HUD ────────────────────────────────────────────────────────────────────

const hudDir = () => process.env.DOCKCTL_HUD_DIR || join(homedir(), ".cache/dockctl");

/** A running helper takes a request within milliseconds, so one this old has no reader. */
const UNREAD_AFTER_MS = 1000;

function helperIsRunning(dir: string): boolean {
  try {
    const pid = Number(readFileSync(join(dir, "hud.lock"), "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 1) return false;
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // The pid can belong to another process after a restart; an unread request gives that away.
  const unread = statSync(join(dir, HUD_REQUEST_FILE), { throwIfNoEntry: false });
  return !unread || Date.now() - unread.mtimeMs < UNREAD_AFTER_MS;
}

function findHelper(): string | null {
  const dirs = [
    ...(process.env.PATH ?? "").split(":").filter(Boolean),
    join(homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  return dirs.map((dir) => join(dir, "dockctl-hud")).find((path) => existsSync(path)) ?? null;
}

/**
 * Leaves the request for the running helper, and starts the helper only when there is none.
 * Best effort: nothing here can fail a switch.
 */
export function showHud(request: HudRequest): void {
  try {
    const dir = hudDir();
    if (helperIsRunning(dir)) {
      const file = join(dir, HUD_REQUEST_FILE);
      writeFileSync(`${file}.new`, JSON.stringify(request), { mode: 0o600 });
      renameSync(`${file}.new`, file);
      return;
    }
    const helper = findHelper();
    if (!helper) return;
    const payload = Buffer.from(JSON.stringify(request)).toString("base64");
    spawn(helper, ["--request", payload], { detached: true, stdio: "ignore" }).unref();
  } catch {
    // The HUD is optional.
  }
}

// ─── Switch ─────────────────────────────────────────────────────────────────

/** Brings the app in `slot` forward. The HUD does not wait for it: an app that must launch takes seconds. */
export async function switchSlot(slot: number | string, open: OpenInHost, preferences: HudPreferences = {}): Promise<void> {
  const slots = readSlots();
  const app = resolveSlot(slots, String(slot));
  const options = resolveHudOptions({}, { HOME: homedir(), ...hudEnvironment(preferences) });
  const notify = () => {
    if (options.enabled) showHud(showRequest(app, slots, options));
  };
  if (app.path) {
    if (!existsSync(app.path)) throw new DockError(`${app.name} is not at ${app.path}`);
    const opening = open(app.path);
    notify();
    await opening;
  } else {
    // A tile without a path can only be found by name, which the host has no call for.
    notify();
    execFileSync("/usr/bin/open", openArgs(app), { timeout: 10_000 });
  }
}

export const errorMessage = (error: unknown): string => {
  const e = error as { stderr?: unknown; message?: unknown };
  const stderr = typeof e?.stderr === "string" ? e.stderr.trim() : "";
  return stderr || String(e?.message ?? error);
};
