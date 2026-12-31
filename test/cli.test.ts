import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { HELP, VERSION, parseArgs } from "../src/cli";
import { resolveTarget } from "../src/system";
import { APP_NAMES, dockXml, fakeApp, fixturePlist, tempDir, toXml } from "./helpers";

const CLI = resolve(import.meta.dir, "../src/cli.ts");

// The user's real Dock must never change while tests run.
const realDock = join(homedir(), "Library/Preferences/com.apple.dock.plist");
const realStamp = () => (existsSync(realDock) ? statSync(realDock).mtimeMs : null);
let realBefore: number | null;
beforeAll(() => void (realBefore = realStamp()));
afterAll(() => expect(realStamp()).toBe(realBefore));

let dir: string;
let plist: string;
beforeEach(() => {
  dir = tempDir();
  plist = fixturePlist(dir);
});

/** Runs the CLI with HOME pointed at a temp dir, so even a missing --plist can't reach the real Dock. */
function cli(args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(["bun", CLI, ...args], {
    env: { PATH: process.env.PATH!, HOME: dir, DOCKCTL_PLIST: plist, DOCKCTL_DRY_RUN: "1", ...env },
  });
  return { code: result.exitCode, out: result.stdout.toString().trimEnd(), err: result.stderr.toString().trim() };
}

const names = () => JSON.parse(cli(["list", "--json"]).out).map((s: { name: string }) => s.name);

describe("parseArgs", () => {
  test("splits positionals and flags, including --flag=value", () => {
    const parsed = parseArgs(["switch", "3", "--source=live", "--plist", "/x", "--json", "--restart"]);
    expect(parsed.positionals).toEqual(["switch", "3"]);
    expect(parsed.flags).toMatchObject({ source: "live", plist: "/x", json: true, restart: true });
  });
  test("-- ends options", () => {
    expect(parseArgs(["switch", "--", "--weird"]).positionals).toEqual(["switch", "--weird"]);
  });
  test("rejects unknown options and missing values", () => {
    expect(() => parseArgs(["--nope"])).toThrow(/unknown option/);
    expect(() => parseArgs(["--plist"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--json=1"])).toThrow(/takes no value/);
  });
  test("target resolution: flag, env, default", () => {
    expect(resolveTarget("/a.plist", {}).path).toBe("/a.plist");
    expect(resolveTarget(undefined, { DOCKCTL_PLIST: "/b.plist" }).path).toBe("/b.plist");
    expect(resolveTarget(undefined, {}).isUserDock).toBe(true);
    expect(resolveTarget("/b.plist", {}).isUserDock).toBe(false);
  });
});

describe("help and version", () => {
  test("--version", () => expect(cli(["--version"]).out).toBe(VERSION));
  test("--help and no command", () => {
    expect(cli(["--help"]).out).toBe(HELP);
    expect(cli([]).out).toBe(HELP);
  });
  test("unknown command exits 2", () => {
    const r = cli(["frobnicate"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown command "frobnicate"');
  });
});

describe("list", () => {
  test("text output numbers Finder 1 then apps 2..N", () => {
    const lines = cli(["list"]).out.split("\n");
    expect(lines.length).toBe(APP_NAMES.length + 1);
    expect(lines[0]).toMatch(/^ 1  Finder\s+\/System\/Library\/CoreServices\/Finder\.app$/);
    expect(lines[1]).toMatch(/^ 2  Safari\s+\/Applications\/Safari\.app$/);
    expect(lines[10]).toMatch(/^11  Zoom\s+\/Applications\/Zoom\.app$/);
  });
  test("--json", () => {
    const slots = JSON.parse(cli(["list", "--json"]).out);
    expect(slots[0]).toEqual({ slot: 1, name: "Finder", path: "/System/Library/CoreServices/Finder.app", bundleId: "com.apple.finder" });
    expect(slots[1]).toMatchObject({ slot: 2, name: "Safari" });
    expect(slots[10]).toMatchObject({ slot: 11, name: "Zoom" });
  });
  test("--plist overrides DOCKCTL_PLIST", () => {
    const other = fixturePlist(dir, dockXml(["Solo"]), "other.plist");
    expect(JSON.parse(cli(["list", "--json", "--plist", other]).out).map((s: { name: string }) => s.name)).toEqual(["Finder", "Solo"]);
  });
  test("missing plist and bad --source fail", () => {
    expect(cli(["list", "--plist", join(dir, "missing.plist")]).err).toContain("Dock plist not found");
    expect(cli(["list", "--source", "web"]).code).toBe(2);
  });
});

describe("switch", () => {
  test("slot 1 opens Finder, slot 2 the first app after it, slot 10 the ninth", () => {
    expect(cli(["switch", "1"]).out).toBe("/usr/bin/open /System/Library/CoreServices/Finder.app");
    expect(cli(["switch", "2"]).out).toBe("/usr/bin/open /Applications/Safari.app");
    expect(cli(["switch", "10"]).out).toBe("/usr/bin/open /Applications/Music.app");
    expect(cli(["switch", "11"]).out).toBe("/usr/bin/open /Applications/Zoom.app");
  });
  test("by name, and the open/focus aliases", () => {
    expect(cli(["switch", "slack"]).out).toBe("/usr/bin/open /Applications/Slack.app");
    expect(cli(["open", "SAFARI"]).out).toBe("/usr/bin/open /Applications/Safari.app");
    expect(cli(["focus", "canary"]).out).toBe("/usr/bin/open /Applications/Google Chrome Canary.app");
  });
  test("--app opens what the caller sees at a slot, also when it is not pinned", () => {
    expect(cli(["switch", "14", "--app", "/Applications/Ferry.app/"]).out).toBe("/usr/bin/open /Applications/Ferry.app");
    expect(cli(["switch", "2", "--app", "/Applications/Slack.app"]).out).toBe("/usr/bin/open /Applications/Slack.app");
    expect(cli(["switch", "ferry", "--app", "/Applications/Ferry.app"])).toMatchObject({ code: 2, err: expect.stringContaining("slot number") });
    expect(cli(["switch", "3", "--app", "Ferry.app"])).toMatchObject({ code: 2, err: expect.stringContaining("full path") });
    expect(cli(["list", "--app", "/Applications/Ferry.app"])).toMatchObject({ code: 2, err: expect.stringContaining("only works with switch") });
  });
  test("errors", () => {
    expect(cli(["switch"]).code).toBe(2);
    const empty = cli(["switch", "42"]);
    expect(empty.code).toBe(1);
    expect(empty.err).toContain("slot 42 is empty: the Dock has slots 1..12, with Finder at 1");
    expect(cli(["switch", "0"]).err).toContain("slot 0 does not exist: the Dock has slots 1..12");
    expect(cli(["switch", "goo"]).err).toContain("more than one app");
    expect(cli(["switch", "1", "2"]).code).toBe(2);
  });
});

describe("add", () => {
  test("appends by default with the bundle id from Info.plist", () => {
    const app = fakeApp(dir, "New Thing", "com.example.newthing");
    const r = cli(["add", app]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("Added New Thing at slot 13");
    const slots = JSON.parse(cli(["list", "--json"]).out);
    expect(slots[12]).toEqual({ slot: 13, name: "New Thing", path: app, bundleId: "com.example.newthing" });
  });
  test("--position inserts before the current occupant; 2 is right after Finder", () => {
    const app = fakeApp(dir, "Early");
    expect(cli(["add", app, "--position", "2"]).out).toBe("Added Early at slot 2");
    expect(names().slice(0, 3)).toEqual(["Finder", "Early", "Safari"]);
    cli(["add", fakeApp(dir, "Middle"), "--position", "4"]);
    expect(names().slice(0, 5)).toEqual(["Finder", "Early", "Safari", "Middle", "Mail"]);
  });
  test("--position 1 maps to 2, since Finder stays at slot 1", () => {
    expect(cli(["add", fakeApp(dir, "First"), "--position", "1"]).out).toBe("Added First at slot 2 (slot 1 is always Finder)");
    expect(names().slice(0, 3)).toEqual(["Finder", "First", "Safari"]);
  });
  test("--position one past the last slot appends", () => {
    expect(cli(["add", fakeApp(dir, "Last"), "--position", "13"]).out).toBe("Added Last at slot 13");
    expect(names().at(-1)).toBe("Last");
  });
  test("keeps unrelated keys and tile data intact", () => {
    const before = toXml(plist);
    cli(["add", fakeApp(dir, "X"), "--position", "3"]);
    const after = toXml(plist);
    for (const key of ["<key>autohide</key>", "<real>48.5</real>", "9007199254740993", "Ym9va0gCAAAAAAUQ", "small-spacer-tile"]) {
      expect(after).toContain(key);
    }
    expect(after.match(/<key>book<\/key>/g)!.length).toBe(before.match(/<key>book<\/key>/g)!.length);
    const header = Bun.spawnSync(["/usr/bin/head", "-c", "8", plist]).stdout.toString();
    expect(header).toBe("bplist00");
  });
  test("errors: missing app, duplicate, bad position", () => {
    expect(cli(["add", join(dir, "Nope.app")]).err).toContain("not an app bundle");
    const app = fakeApp(dir, "Dup");
    cli(["add", app]);
    expect(cli(["add", app]).err).toContain("Dup is already in the Dock at slot 13");
    expect(cli(["add", fakeApp(dir, "Far"), "--position", "99"]).err).toContain("out of range: use 2..14");
    expect(cli(["add", fakeApp(dir, "Neg"), "--position", "0"]).code).toBe(2);
    expect(cli(["add", fakeApp(dir, "Abc"), "--position", "x"]).code).toBe(2);
  });
  test("--restart runs killall Dock (dry run)", () => {
    expect(cli(["add", fakeApp(dir, "R"), "--restart"]).out).toBe("Added R at slot 13\n/usr/bin/killall Dock");
  });
});

describe("remove", () => {
  test("by index and by name", () => {
    expect(cli(["remove", "11"]).out).toBe("Removed Zoom from slot 11");
    expect(cli(["rm", "mail"]).out).toBe("Removed Mail from slot 3");
    expect(names()).toEqual(["Finder", ...APP_NAMES.filter((n) => n !== "Zoom" && n !== "Mail")]);
  });
  test("keeps the spacer", () => {
    cli(["remove", "2"]);
    expect(toXml(plist)).toContain("small-spacer-tile");
  });
  test("Finder and unknown apps cannot be removed", () => {
    expect(cli(["remove", "1"]).err).toContain("Finder is always slot 1 in the Dock and cannot be removed");
    expect(cli(["remove", "finder"]).err).toContain("Finder is always slot 1 in the Dock and cannot be removed");
    expect(cli(["remove", "0"]).err).toContain("slot 0 does not exist");
    expect(cli(["remove", "nope"]).code).toBe(1);
    expect(names()).toEqual(["Finder", ...APP_NAMES]);
  });
});

describe("move", () => {
  test.each([
    [2, 4, ["Mail", "Slack", "Safari", "Visual Studio Code"]],
    [4, 2, ["Slack", "Safari", "Mail", "Visual Studio Code"]],
    [2, 12, ["Mail", "Slack"]],
  ])("%p → %p", (from, to, prefix) => {
    const r = cli(["move", String(from), String(to)]);
    expect(r.code).toBe(0);
    const after = names();
    expect(after[0]).toBe("Finder");
    expect(after.slice(1, 1 + prefix.length)).toEqual(prefix as string[]);
    expect(after[to - 1]).toBe(APP_NAMES[from - 2]!);
    expect(after.length).toBe(APP_NAMES.length + 1);
  });
  test("move to the last slot", () => {
    expect(cli(["move", "2", "12"]).out).toBe("Moved Safari from slot 2 to slot 12");
    expect(names()[11]).toBe("Safari");
  });
  test("errors: Finder is fixed at slot 1", () => {
    expect(cli(["move", "1", "3"]).err).toContain("Finder is always slot 1 in the Dock and cannot be moved");
    expect(cli(["move", "3", "1"]).err).toContain("Finder is always slot 1 in the Dock and cannot be displaced");
    expect(cli(["move", "0", "3"]).err).toContain("from 0 is out of range: use 2..12");
    expect(cli(["move", "2", "13"]).err).toContain("to 13 is out of range: use 2..12");
    expect(cli(["move", "2"]).code).toBe(2);
    expect(cli(["move", "3", "3"]).out).toBe("Mail is already at slot 3");
    expect(names()).toEqual(["Finder", ...APP_NAMES]);
  });
});

describe("backup and restore", () => {
  test("backup to stdout and file", () => {
    const doc = JSON.parse(cli(["backup"]).out);
    expect(doc.format).toBe("dockctl-backup");
    expect(doc.apps.map((a: { name: string }) => a.name)).toEqual(APP_NAMES);
    expect(doc.tiles.length).toBe(APP_NAMES.length + 1); // includes the spacer
    const file = join(dir, "dock.json");
    expect(cli(["backup", file]).out).toBe(`Backed up ${APP_NAMES.length} apps to ${file}`);
    expect(JSON.parse(readFileSync(file, "utf8")).tiles).toEqual(doc.tiles);
  });

  test("restore is lossless after changes", () => {
    const file = join(dir, "dock.json");
    const original = toXml(plist);
    cli(["backup", file]);
    cli(["remove", "2"]);
    cli(["move", "2", "6"]);
    expect(toXml(plist)).not.toBe(original);
    expect(cli(["restore", file]).out).toBe(`Restored ${APP_NAMES.length} apps from ${file}`);
    expect(toXml(plist)).toBe(original);
  });

  test("restore from an apps-only backup", () => {
    const a = fakeApp(dir, "Alpha", "com.example.alpha");
    const file = join(dir, "apps.json");
    writeFileSync(file, JSON.stringify({ format: "dockctl-backup", version: 1, apps: [{ path: a }] }));
    expect(cli(["restore", file]).code).toBe(0);
    expect(JSON.parse(cli(["list", "--json"]).out)[1]).toEqual({ slot: 2, name: "Alpha", path: a, bundleId: "com.example.alpha" });
  });

  test("bad backups are refused without touching the plist", () => {
    const before = toXml(plist);
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{nope");
    expect(cli(["restore", bad]).err).toContain("not valid JSON");
    writeFileSync(bad, JSON.stringify({ format: "other" }));
    expect(cli(["restore", bad]).err).toContain("not a dockctl backup");
    writeFileSync(bad, JSON.stringify({ format: "dockctl-backup", tiles: [{}] }));
    expect(cli(["restore", bad]).err).toContain("without tile-type");
    expect(cli(["restore", join(dir, "missing.json")]).err).toContain("backup not found");
    expect(cli(["restore"]).code).toBe(2);
    expect(toXml(plist)).toBe(before);
  });

  test("write commands refuse --source live", () => {
    expect(cli(["remove", "2", "--source", "live"]).code).toBe(2);
  });
});

describe("compiled binary", () => {
  const binary = resolve(import.meta.dir, "../dist/dockctl");
  test.skipIf(!existsSync(binary))("lists a fixture", () => {
    const r = Bun.spawnSync([binary, "list", "--json", "--plist", plist], { env: { HOME: dir } });
    expect(JSON.parse(r.stdout.toString())[10].name).toBe("Zoom");
  });
});
