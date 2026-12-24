import { describe, expect, test } from "bun:test";
import {
  PlistData,
  PlistDate,
  PlistParseError,
  parsePlist,
  parsePlistBinary,
  parsePlistXml,
  plistFromJson,
  plistToJson,
  serializePlistXml,
  type PlistDict,
} from "../src/core/plist";
import { dockXml, fixturePlist, tempDir, toXml } from "./helpers";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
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

describe("binary plists", () => {
  const dir = tempDir();
  const bytes = (path: string) => new Uint8Array(readFileSync(path));
  const viaXml = (path: string) => parsePlistXml(toXml(path));

  test("reads what plutil reads: the fixture and this Mac's real Dock", () => {
    const real = join(homedir(), "Library/Preferences/com.apple.dock.plist");
    for (const path of [fixturePlist(dir), ...(existsSync(real) ? [real] : [])]) {
      expect(parsePlistBinary(bytes(path))).toEqual(viaXml(path));
      expect(parsePlist(bytes(path))).toEqual(viaXml(path));
    }
  });

  test("every value type and size, against plutil", () => {
    const strings = ["", "a", "x".repeat(14), "y".repeat(15), "z".repeat(300), "Über 🔢 日本", "é".repeat(300)];
    const integers = ["0", "255", "256", "65536", "4294967296", "9007199254740993", "-1", "-9223372036854775808", "18446744073709551615"];
    const items = [
      ...strings.map((s) => `<string>${s}</string>`),
      ...integers.map((n) => `<integer>${n}</integer>`),
      "<real>48.5</real>", "<real>-0.1</real>", "<true/>", "<false/>", "<date>1999-12-31T23:59:59Z</date>",
      `<data>${Buffer.from(Array.from({ length: 400 }, (_, i) => i % 256)).toString("base64")}</data>`, "<data></data>",
      "<array/>", "<dict/>", `<dict>${Array.from({ length: 40 }, (_, i) => `<key>k${i}</key><integer>${i}</integer>`).join("")}</dict>`,
      ...Array.from({ length: 300 }, (_, i) => `<string>filler ${i}</string>`),
    ];
    const path = fixturePlist(dir, `<?xml version="1.0"?><plist version="1.0"><array>${items.join("")}</array></plist>`, "types.plist");
    expect(parsePlistBinary(bytes(path))).toEqual(viaXml(path));
  });

  test("rejects damage instead of returning a wrong Dock", () => {
    const good = bytes(fixturePlist(dir));
    expect(() => parsePlistBinary(good.slice(0, 20))).toThrow(PlistParseError);
    expect(() => parsePlistBinary(good.slice(0, good.length - 40))).toThrow(PlistParseError);
    const looped = good.slice();
    looped.fill(0, looped.length - 26, looped.length - 24);
    expect(() => parsePlistBinary(looped)).toThrow();
  });

  test("still reads an XML file", () => {
    expect(parsePlist(new TextEncoder().encode(dockXml()))).toEqual(parsePlistXml(dockXml()));
  });
});
