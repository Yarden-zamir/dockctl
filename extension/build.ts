// Emits one CommonJS `<command>.js` per manifest command beside package.json: the layout Tinycast's
// "Install from GitHub" installs from when the extension has no `ray` CLI, and "Add from folder" reads.
// react, react/jsx-runtime, @raycast/api and Node built-ins stay external; the host supplies them.

import { existsSync } from "node:fs";
import { join } from "node:path";
import manifest from "./package.json" with { type: "json" };

const root = import.meta.dir;
const entry = (name: string) =>
  [".tsx", ".ts"].map((ext) => join(root, "src", name + ext)).find(existsSync);

const missing = manifest.commands.filter((c) => !entry(c.name)).map((c) => c.name);
if (missing.length) throw new Error(`no source for command(s): ${missing.join(", ")}`);

const result = await Bun.build({
  entrypoints: manifest.commands.map((c) => entry(c.name)!),
  outdir: root,
  naming: "[name].js",
  target: "node",
  format: "cjs",
  minify: true,
  external: ["react", "react/jsx-runtime", "@raycast/api"],
  define: { "process.env.NODE_ENV": '"production"' },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
for (const output of result.outputs) console.log(`built ${output.path.slice(root.length + 1)}`);
