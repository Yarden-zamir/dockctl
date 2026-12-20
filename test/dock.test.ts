import { describe, expect, test } from "bun:test";
import {
  DockError,
  FINDER_PATH,
  dockSlots,
  fileUrlToPath,
  openArgs,
  pathToFileUrl,
  resolveSlot,
} from "../src/core/dock";
import { parsePlistXml } from "../src/core/plist";
import { parseLiveOutput } from "../src/system";
import { APP_NAMES, dockXml } from "./helpers";

const slots = dockSlots(parsePlistXml(dockXml()));

describe("dockSlots", () => {
  test("slot 0 is always Finder", () => {
    expect(slots[0]).toMatchObject({ slot: 0, name: "Finder", path: FINDER_PATH, tileIndex: -1 });
    expect(dockSlots({})[0]!.name).toBe("Finder");
    expect(dockSlots({}).length).toBe(1);
  });

  test("slots 1..N follow persistent-apps order, skipping spacers", () => {
    expect(slots.map((s) => s.name)).toEqual(["Finder", ...APP_NAMES]);
    expect(slots.map((s) => s.slot)).toEqual(slots.map((_, i) => i));
    // The spacer sits at tile index 2, so apps after it are one tile further on.
    expect(slots[2]!.tileIndex).toBe(1);
    expect(slots[3]!.tileIndex).toBe(3);
  });

  test("slot 10 is the tenth pinned app, never Finder", () => {
    const ten = resolveSlot(slots, "10");
    expect(ten.name).toBe(APP_NAMES[9]!);
    expect(ten.name).not.toBe("Finder");
    expect(ten.path).toBe("/Applications/Zoom.app");
    expect(resolveSlot(slots, "0").name).toBe("Finder");
    expect(resolveSlot(slots, "1").name).toBe(APP_NAMES[0]!);
  });

  test("decodes paths and bundle ids", () => {
    expect(slots[4]).toMatchObject({
      name: "Visual Studio Code",
      path: "/Applications/Visual Studio Code.app",
      bundleId: "com.example.visualstudiocode",
    });
  });

  test("rejects a non-dictionary root", () => {
    expect(() => dockSlots([])).toThrow(DockError);
    expect(() => dockSlots({ "persistent-apps": "x" })).toThrow(/not an array/);
  });
});

describe("resolveSlot", () => {
  test.each([
    ["slack", "Slack"],
    ["SLACK", "Slack"],
    ["visual studio code", "Visual Studio Code"],
    ["com.example.mail", "Mail"],
    ["finder", "Finder"],
    ["vis", "Visual Studio Code"],
    ["studio", "Visual Studio Code"],
    ["google chrome", "Google Chrome"], // exact beats prefix of "Google Chrome Canary"
    ["canary", "Google Chrome Canary"],
    [" Zoom ", "Zoom"],
  ])("%p → %p", (query, name) => {
    expect(resolveSlot(slots, query).name).toBe(name);
  });

  test("matches the bundle file name when the label differs", () => {
    const custom = [...slots, { slot: 12, name: "Zoom Workplace", path: "/Applications/zoom.us.app", bundleId: null, tileIndex: 12 }];
    expect(resolveSlot(custom, "zoom.us").name).toBe("Zoom Workplace");
  });

  test("ambiguous, unknown and out-of-range queries fail", () => {
    expect(() => resolveSlot(slots, "goo")).toThrow(/more than one app/);
    expect(() => resolveSlot(slots, "nope")).toThrow(/no Dock app matches/);
    expect(() => resolveSlot(slots, "12")).toThrow(/slot 12 is empty: the Dock has slots 0..11/);
    expect(() => resolveSlot(slots, "")).toThrow(/missing/);
  });
});

describe("paths", () => {
  test("fileUrlToPath", () => {
    expect(fileUrlToPath("file:///Applications/Google%20Chrome.app/")).toBe("/Applications/Google Chrome.app");
    expect(fileUrlToPath("file://localhost/Applications/A.app/")).toBe("/Applications/A.app");
    expect(fileUrlToPath("/Applications/B.app/")).toBe("/Applications/B.app");
    expect(fileUrlToPath("https://x")).toBeNull();
    expect(fileUrlToPath("file:///bad%E0%A4%A")).toBeNull();
  });

  test("pathToFileUrl is the inverse", () => {
    const path = "/Applications/T3 Code (Nightly).app";
    expect(pathToFileUrl(path)).toBe("file:///Applications/T3%20Code%20(Nightly).app/");
    expect(fileUrlToPath(pathToFileUrl(path))).toBe(path);
  });

  test("openArgs uses the path, or -a with only a name", () => {
    expect(openArgs({ name: "X", path: "/Applications/X.app" })).toEqual(["/Applications/X.app"]);
    expect(openArgs({ name: "X", path: null })).toEqual(["-a", "X"]);
  });
});

describe("parseLiveOutput", () => {
  test("keeps application items in order with Finder as slot 0", () => {
    const output = [
      "AXApplicationDockItem\tFinder\tfile:///System/Library/CoreServices/Finder.app/",
      "AXApplicationDockItem\tSafari\tfile:///Applications/Safari.app/",
      "AXSeparatorDockItem\t\t",
      "AXApplicationDockItem\tPreview\t",
      "AXFolderDockItem\tDownloads\tfile:///Users/x/Downloads/",
      "AXTrashDockItem\tBin\t",
      "",
    ].join("\n");
    expect(parseLiveOutput(output)).toEqual([
      { slot: 0, name: "Finder", path: FINDER_PATH, bundleId: null, tileIndex: -1 },
      { slot: 1, name: "Safari", path: "/Applications/Safari.app", bundleId: null, tileIndex: -1 },
      { slot: 2, name: "Preview", path: null, bundleId: null, tileIndex: -1 },
    ]);
  });
});
