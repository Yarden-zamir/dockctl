// Everything that touches the machine: plutil, defaults, open, killall, osascript.

import { existsSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DockError, fileUrlToPath, type DockApp } from "./core/dock";
import { parsePlistXml, serializePlistXml, type PlistValue } from "./core/plist";

export const DOCK_DOMAIN = "com.apple.dock";
export const defaultPlistPath = () => join(homedir(), "Library/Preferences/com.apple.dock.plist");

export interface Target {
  path: string;
  /** The live preferences file: writes go through `defaults import` so cfprefsd sees them. */
  isUserDock: boolean;
}

export function resolveTarget(flag: string | undefined, env = process.env): Target {
  const chosen = flag ?? env.DOCKCTL_PLIST;
  const path = resolve(chosen && chosen !== "" ? chosen : defaultPlistPath());
  return { path, isUserDock: path === resolve(defaultPlistPath()) };
}

export const isDryRun = (flag: boolean, env = process.env) =>
  flag || (env.DOCKCTL_DRY_RUN ?? "") !== "" && env.DOCKCTL_DRY_RUN !== "0";

function run(cmd: string[], stdin?: string) {
  const result = Bun.spawnSync(cmd, {
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString().trim(),
  };
}

export function readPlist(path: string): PlistValue {
  if (!existsSync(path)) throw new DockError(`Dock plist not found: ${path}`);
  const result = run(["/usr/bin/plutil", "-convert", "xml1", "-o", "-", path]);
  if (!result.ok) throw new DockError(`cannot read ${path}: ${result.stderr || "plutil failed"}`);
  return parsePlistXml(result.stdout);
}

/** Reads the state a write will replace; for the user's Dock that is cfprefsd's view. */
export function readForWrite(target: Target): PlistValue {
  if (!target.isUserDock) return readPlist(target.path);
  const result = run(["/usr/bin/defaults", "export", DOCK_DOMAIN, "-"]);
  if (!result.ok) throw new DockError(`cannot export ${DOCK_DOMAIN}: ${result.stderr}`);
  return parsePlistXml(result.stdout);
}

export function writePlist(target: Target, root: PlistValue): void {
  const xml = serializePlistXml(root);
  if (target.isUserDock) {
    const result = run(["/usr/bin/defaults", "import", DOCK_DOMAIN, "-"], xml);
    if (!result.ok) throw new DockError(`cannot import ${DOCK_DOMAIN}: ${result.stderr}`);
    return;
  }
  const temp = join(dirname(target.path), `.dockctl-${process.pid}-${Date.now()}.plist`);
  try {
    writeFileSync(temp, xml);
    const result = run(["/usr/bin/plutil", "-convert", "binary1", temp]);
    if (!result.ok) throw new DockError(`cannot write ${target.path}: ${result.stderr}`);
    renameSync(temp, target.path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function bundleIdentifier(appPath: string): string | null {
  const info = join(appPath, "Contents/Info.plist");
  if (!existsSync(info)) return null;
  const result = run(["/usr/bin/plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", info]);
  return result.ok ? result.stdout.trim() || null : null;
}

export const isDirectory = (path: string) => existsSync(path) && statSync(path).isDirectory();

export function openApp(args: string[], dryRun: boolean): string | null {
  const command = ["/usr/bin/open", ...args];
  if (dryRun) return command.join(" ");
  const result = run(command);
  if (!result.ok) throw new DockError(`open failed: ${result.stderr || "unknown error"}`);
  return null;
}

/** Like openApp, but leaves the event loop free while `open` runs. */
export async function openAppAsync(args: string[]): Promise<void> {
  const child = Bun.spawn(["/usr/bin/open", ...args], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (code !== 0) throw new DockError(`open failed: ${stderr.trim() || "unknown error"}`);
}

export function restartDock(dryRun: boolean): string | null {
  if (dryRun) return "/usr/bin/killall Dock";
  const result = run(["/usr/bin/killall", "Dock"]);
  if (!result.ok) throw new DockError(`killall Dock failed: ${result.stderr}`);
  return null;
}

// ─── Live Dock (System Events) ──────────────────────────────────────────────

const LIVE_SCRIPT = `
tell application "System Events" to tell process "Dock"
  set theItems to UI elements of list 1
  set theNames to name of every UI element of list 1
  set theRoles to subrole of every UI element of list 1
end tell
set out to ""
repeat with i from 1 to count of theItems
  set u to ""
  try
    tell application "System Events" to set u to (value of attribute "AXURL" of item i of theItems) as text
  end try
  set n to item i of theNames
  if n is missing value then set n to ""
  set r to item i of theRoles
  if r is missing value then set r to ""
  set out to out & r & tab & n & tab & u & linefeed
end repeat
return out`;

/** Parses `subrole<TAB>name<TAB>url` lines: application items only, Finder first as slot 1. */
export function parseLiveOutput(output: string): DockApp[] {
  const apps: DockApp[] = [];
  for (const line of output.split(/\r?\n/)) {
    const [role = "", name = "", url = ""] = line.split("\t");
    if (role !== "AXApplicationDockItem" || name === "") continue;
    apps.push({
      slot: apps.length + 1,
      name,
      path: url ? fileUrlToPath(url.trim()) : null,
      bundleId: null,
      tileIndex: -1,
    });
  }
  return apps;
}

export const ACCESSIBILITY_HELP =
  "Reading the live Dock needs Accessibility access for the app running dockctl " +
  "(System Settings → Privacy & Security → Accessibility). " +
  "Grant it, or use the default --source plist, which needs no permission.";

export function readLiveSlots(): DockApp[] {
  const result = run(["/usr/bin/osascript", "-e", LIVE_SCRIPT]);
  if (!result.ok) {
    if (/-1719|-25211|-1743|assistive|not allowed|not authori[sz]ed/i.test(result.stderr)) {
      throw new DockError(`${ACCESSIBILITY_HELP}\n(osascript: ${result.stderr})`);
    }
    throw new DockError(`cannot read the live Dock: ${result.stderr}`);
  }
  return parseLiveOutput(result.stdout);
}
