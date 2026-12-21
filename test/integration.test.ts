import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SLOT_COUNT, stale } from "../tools/generate";
import { APP_NAMES, dockXml, fixturePlist, tempDir } from "./helpers";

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

  describe("with dockctl on PATH", () => {
    const dir = tempDir();
    const saved = { ...process.env };
    beforeAll(() => {
      const shim = join(dir, "dockctl");
      writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${join(root, "src/cli.ts")}" "$@"\n`);
      chmodSync(shim, 0o755);
      Object.assign(process.env, {
        PATH: `${dir}:/usr/bin:/bin`,
        DOCKCTL_PLIST: fixturePlist(dir),
        DOCKCTL_DRY_RUN: "1",
      });
    });
    afterAll(() => {
      for (const key of ["PATH", "DOCKCTL_PLIST", "DOCKCTL_DRY_RUN"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });

    test("finds it and reads slots through it", async () => {
      const dock = await import("../extension/src/dock");
      expect(dock.findDockctl()).toBe(join(dir, "dockctl"));
      const slots = dock.readSlots();
      expect(slots[0]).toMatchObject({ slot: 1, name: "Finder" });
      expect(slots[10]).toMatchObject({ slot: 11, name: "Zoom" });
      expect(dock.switchSlot(10)).toBeNull(); // dry run: dockctl prints instead of opening
    });

    test("surfaces dockctl's error text", async () => {
      const dock = await import("../extension/src/dock");
      let message = "";
      try {
        dock.switchSlot(42);
      } catch (error) {
        message = dock.errorMessage(error);
      }
      expect(message).toBe("slot 42 is empty: the Dock has slots 1..12, with Finder at 1");
    });
  });
});
