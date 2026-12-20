import { describe, expect, test } from "bun:test";
import {
  PlistData,
  PlistDate,
  parsePlistXml,
  plistFromJson,
  plistToJson,
  serializePlistXml,
  type PlistDict,
} from "../src/core/plist";
import { dockXml, fixturePlist, tempDir, toXml } from "./helpers";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

describe("parsePlistXml", () => {
  test("parses every value type", () => {
    const root = parsePlistXml(`<?xml version="1.0"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "x">
<plist version="1.0"><dict>
  <key>s</key><string>a &amp; b &lt;c&gt; &#x263A; &#65;</string>
  <key>empty</key><string></string>
  <key>selfEmpty</key><string/>
  <key>i</key><integer>-42</integer>
  <key>big</key><integer>9007199254740993</integer>
  <key>r</key><real>1.5</real>
  <key>t</key><true/>
  <key>f</key><false/>
  <key>d</key><data>
    AAEC
    AwQ=
  </data>
  <key>date</key><date>2026-01-02T03:04:05Z</date>
  <key>a</key><array><string>x</string><array/><dict/></array>
</dict></plist>`) as PlistDict;
    expect(root.s).toBe("a & b <c> ☺ A");
    expect(root.empty).toBe("");
    expect(root.selfEmpty).toBe("");
    expect(root.i).toBe(-42n);
    expect(root.big).toBe(9007199254740993n);
    expect(root.r).toBe(1.5);
    expect(root.t).toBe(true);
    expect(root.f).toBe(false);
    expect(root.d).toEqual(new PlistData("AAECAwQ="));
    expect(root.date).toEqual(new PlistDate("2026-01-02T03:04:05Z"));
    expect(root.a).toEqual(["x", [], {}]);
  });

  test("rejects malformed input", () => {
    expect(() => parsePlistXml("<dict></dict>")).toThrow();
    expect(() => parsePlistXml("<plist><dict><string>no key</string></dict></plist>")).toThrow();
    expect(() => parsePlistXml("<plist><weird/></plist>")).toThrow(/unsupported/);
  });
});

describe("serializePlistXml", () => {
  test("round-trips through our parser", () => {
    const root = parsePlistXml(dockXml());
    expect(parsePlistXml(serializePlistXml(root))).toEqual(root);
  });

  test("plutil accepts the output and it is lossless against the original", () => {
    const dir = tempDir();
    const original = fixturePlist(dir);
    const reserialized = join(dir, "again.plist");
    writeFileSync(reserialized, serializePlistXml(parsePlistXml(toXml(original))));
    const lint = Bun.spawnSync(["/usr/bin/plutil", "-lint", reserialized]);
    expect(lint.exitCode).toBe(0);
    expect(toXml(reserialized)).toBe(toXml(original));
  });

  test("escapes markup in strings and keys", () => {
    const xml = serializePlistXml({ "a<b": "x & <y>" });
    expect(xml).toContain("<key>a&lt;b</key>");
    expect(xml).toContain("<string>x &amp; &lt;y&gt;</string>");
    expect(parsePlistXml(xml)).toEqual({ "a<b": "x & <y>" });
  });
});

describe("JSON mapping", () => {
  test("is lossless for ints, data and dates", () => {
    const root = parsePlistXml(dockXml());
    const json = JSON.parse(JSON.stringify(plistToJson(root)));
    expect(plistFromJson(json)).toEqual(root);
  });
});
