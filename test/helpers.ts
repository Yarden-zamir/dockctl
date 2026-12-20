import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const APP_NAMES = [
  "Safari", "Mail", "Slack", "Visual Studio Code", "Google Chrome", "Google Chrome Canary",
  "Notes", "Calendar", "Music", "Zoom", "Terminal",
];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const url = (name: string) => `file:///Applications/${encodeURIComponent(name).replace(/%2F/g, "/")}.app/`;

export function appTileXml(name: string, bundleId: string, guid: number): string {
  return `<dict>
  <key>GUID</key><integer>${guid}</integer>
  <key>tile-data</key>
  <dict>
    <key>book</key><data>Ym9va0gCAAAAAAUQ</data>
    <key>bundle-identifier</key><string>${esc(bundleId)}</string>
    <key>file-data</key>
    <dict><key>_CFURLString</key><string>${esc(url(name))}</string><key>_CFURLStringType</key><integer>15</integer></dict>
    <key>file-label</key><string>${esc(name)}</string>
    <key>file-mod-date</key><integer>181479133571769</integer>
    <key>file-type</key><integer>41</integer>
    <key>is-beta</key><false/>
  </dict>
  <key>tile-type</key><string>file-tile</string>
</dict>`;
}

const SPACER = `<dict><key>tile-data</key><dict/><key>tile-type</key><string>small-spacer-tile</string></dict>`;

/** Dock XML: the given apps, with a spacer after the second, plus unrelated keys to preserve. */
export function dockXml(names = APP_NAMES, { spacer = true } = {}): string {
  const tiles = names.map((n, i) => appTileXml(n, `com.example.${n.toLowerCase().replace(/\W+/g, "")}`, 1000 + i));
  if (spacer && tiles.length > 2) tiles.splice(2, 0, SPACER);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>autohide</key><true/>
  <key>tilesize</key><real>48.5</real>
  <key>mod-count</key><integer>9007199254740993</integer>
  <key>lastShowIndicatorTime</key><date>2026-12-20T10:00:00Z</date>
  <key>persistent-apps</key>
  <array>
${tiles.join("\n")}
  </array>
  <key>persistent-others</key>
  <array/>
</dict>
</plist>
`;
}

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "dockctl-test-"));
}

/** Writes a binary plist like the one the Dock keeps, and returns its path. */
export function fixturePlist(dir: string, xml = dockXml(), name = "com.apple.dock.plist"): string {
  const path = join(dir, name);
  writeFileSync(path, xml);
  const result = Bun.spawnSync(["/usr/bin/plutil", "-convert", "binary1", path]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return path;
}

export function fakeApp(dir: string, name: string, bundleId?: string): string {
  const app = join(dir, `${name}.app`);
  mkdirSync(join(app, "Contents"), { recursive: true });
  if (bundleId) {
    writeFileSync(
      join(app, "Contents/Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>`,
    );
  }
  return app;
}

export function toXml(path: string): string {
  return Bun.spawnSync(["/usr/bin/plutil", "-convert", "xml1", "-o", "-", path]).stdout.toString();
}
