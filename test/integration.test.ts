import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SLOT_COUNT, stale } from "../tools/generate";
import { APP_NAMES, dockXml, fakeApp, fixturePlist, tempDir } from "./helpers";

const root = resolve(import.meta.dir, "..");

describe("generated files", () => {
  test("are up to date (bun run generate)", () => expect(stale()).toEqual([]));

  test("manifest has list-dock plus switch-1..10", () => {
    const manifest = JSON.parse(readFileSync(join(root, "extension/package.json"), "utf8"));
    expect(manifest.commands.map((c: { name: string }) => c.name)).toEqual([
      "list-dock",
      ...Array.from({ length: SLOT_COUNT }, (_, i) => `switch-${i + 1}`),
    ]);
    expect(manifest.commands[0].mode).toBe("view");
    expect(manifest.commands.slice(1).every((c: { mode: string }) => c.mode === "no-view")).toBe(true);
    expect(manifest).toMatchObject({ license: "MIT", author: "yarden-zamir", icon: "icon.png" });
    expect(existsSync(join(root, "extension/assets", manifest.icon))).toBe(true);
  });
});

describe("script commands", () => {
  const dir = tempDir();
  const plist = fixturePlist(dir);
  const sh = (n: number, plistPath = plist) => {
    const r = Bun.spawnSync([join(root, `scripts/dock-${n}.sh`)], {
      // No dockctl on PATH or in HOME, so the PlistBuddy fallback runs (unless one is in /opt/homebrew).
      env: { PATH: "/usr/bin:/bin", HOME: dir, DOCKCTL_PLIST: plistPath, DOCKCTL_DRY_RUN: "1" },
    });
    return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
  };

  test.each(Array.from({ length: SLOT_COUNT }, (_, i) => i + 1))("dock-%p.sh", (n) => {
    const file = join(root, `scripts/dock-${n}.sh`);
    expect(statSync(file).mode & 0o777).toBe(0o755);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("# @raycast.schemaVersion 1");
    expect(text).toContain(`# @raycast.title Dock Slot ${n}`);
    expect(text).toContain("# @raycast.mode silent");
    const path = n === 1 ? "/System/Library/CoreServices/Finder.app" : `/Applications/${APP_NAMES[n - 2]!}.app`;
    expect(sh(n)).toEqual({ code: 0, out: `/usr/bin/open ${path}`, err: "" });
  });

  test("decodes escaped paths and reports empty slots", () => {
    const odd = fixturePlist(dir, dockXml(["T3 Code (Nightly)", "Über App"], { spacer: false }), "odd.plist");
    expect(sh(1, odd).out).toBe("/usr/bin/open /System/Library/CoreServices/Finder.app");
    expect(sh(2, odd).out).toBe("/usr/bin/open /Applications/T3 Code (Nightly).app");
    expect(sh(3, odd).out).toBe("/usr/bin/open /Applications/Über App.app");
    const empty = sh(4, odd);
    expect(empty.code).toBe(1);
    expect(empty.err).toBe("Dock slot 4 is empty");
  });
});

describe("extension", () => {
  test("build emits one CommonJS bundle per command with host modules external", () => {
    const build = Bun.spawnSync(["bun", "run", "build"], { cwd: join(root, "extension") });
    expect(build.exitCode).toBe(0);
    const manifest = JSON.parse(readFileSync(join(root, "extension/package.json"), "utf8"));
    for (const { name } of manifest.commands) {
      const js = readFileSync(join(root, "extension", `${name}.js`), "utf8");
      expect(js).toContain('require("@raycast/api")');
      expect(js).not.toMatch(/\bimport\s*\{|export default/);
      if (name === "list-dock") {
        expect(js).toContain('require("react")');
        expect(js).toContain('require("react/jsx-runtime")');
      }
    }
  });

  describe("a hotkey press", () => {
    const dir = tempDir();
    const hud = join(dir, "hud");
    const requestFile = join(hud, "hud.request.json");
    const helper = join(dir, "dockctl-hud");
    const app = fakeApp(dir, "Über App");
    const xml = dockXml(["Über App", "Gone"], { spacer: false }).replace(
      /file:\/\/\/Applications\/%C3%9Cber%20App\.app\//,
      `file://${encodeURI(app)}/`,
    );
    const plist = fixturePlist(dir, xml);
    const press = (slot: number, preferences = {}, extra: Record<string, string> = {}) => {
      const bundle = join(root, `extension/switch-${slot}.js`);
      const r = Bun.spawnSync([process.execPath, join(root, "test/press.ts"), bundle, JSON.stringify(preferences)], {
        env: { PATH: dir, HOME: dir, DOCKCTL_PLIST: plist, DOCKCTL_HUD_DIR: hud, ...extra },
      });
      expect(r.stderr.toString()).toBe("");
      return JSON.parse(r.stdout.toString()) as { opened: string[]; launched: string[]; errors: string[]; closed: number; hudWaited?: boolean };
    };
    const helperRunsAs = (pid: number) => writeFileSync(join(hud, "hud.lock"), `${pid}\n`);
    beforeAll(() => {
      expect(Bun.spawnSync(["bun", "run", "build"], { cwd: join(root, "extension") }).exitCode).toBe(0);
    });
    beforeEach(() => {
      rmSync(hud, { recursive: true, force: true });
      mkdirSync(hud);
      writeFileSync(helper, "");
    });

    test("starts no process while the HUD helper runs, and leaves it the request", () => {
      helperRunsAs(process.pid);
      expect(press(2, { hudTheme: "slot-strip", hudDurationMs: "900" })).toEqual({ opened: [app], launched: [], errors: [], closed: 1 });
      expect(JSON.parse(readFileSync(requestFile, "utf8"))).toMatchObject({
        v: 1, action: "show", slot: 2, name: "Über App", theme: "slot-strip", durationMs: 900,
      });
      expect(statSync(requestFile).mode & 0o777).toBe(0o600);
    });

    test("asks for the HUD while the app is still opening", () => {
      expect(press(1, {}, { PRESS_TIMING: "1" })).toMatchObject({ launched: [helper], hudWaited: false });
      helperRunsAs(process.pid);
      expect(press(2, {}, { PRESS_TIMING: "1" })).toMatchObject({ opened: [app], launched: [], hudWaited: false });
    });

    test("starts the helper only when none runs, or when it left a request unread", () => {
      expect(press(1)).toMatchObject({ opened: ["/System/Library/CoreServices/Finder.app"], launched: [helper] });
      expect(existsSync(requestFile)).toBe(false);
      helperRunsAs(process.pid);
      writeFileSync(requestFile, "{}");
      expect(press(1).launched).toEqual([]);
      utimesSync(requestFile, new Date(0), new Date(0));
      expect(press(1).launched).toEqual([helper]);
    });

    test("starts nothing with the HUD off or not installed", () => {
      expect(press(2, { hudEnabled: false })).toEqual({ opened: [app], launched: [], errors: [], closed: 1 });
      rmSync(helper);
      expect(press(2)).toEqual({ opened: [app], launched: [], errors: [], closed: 1 });
    });

    test("reports an empty slot and a missing app without opening anything", () => {
      expect(press(9)).toEqual({ opened: [], launched: [], closed: 0, errors: ["Dock slot 9: slot 9 is empty: the Dock has slots 1..3, with Finder at 1"] });
      expect(press(3)).toEqual({ opened: [], launched: [], closed: 0, errors: ["Dock slot 3: Gone is not at /Applications/Gone.app"] });
    });
  });
});
