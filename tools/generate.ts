// Generates the per-slot files from one place: extension commands switch-1..N (sources and
// manifest entries), script commands dock-1..N.sh, and the extension's copy of src/core.
//
//   bun tools/generate.ts           write
//   bun tools/generate.ts --check   exit 1 if anything is out of date (run by the tests)

import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SLOT_COUNT = 10;
const root = join(import.meta.dir, "..");
const slots = Array.from({ length: SLOT_COUNT }, (_, i) => i + 1);

const switchSource = (n: number) => `import { switchCommand } from "./switch-slot";

export default async function Command() {
  await switchCommand(${n});
}
`;

const script = (n: number) => `#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title Dock Slot ${n}
# @raycast.mode silent

# Optional parameters:
# @raycast.packageName dockctl
# @raycast.icon 🔢
# @raycast.description Switch to the app in Dock slot ${n} (slot 1 is Finder)
# @raycast.author yarden-zamir
# @raycast.authorURL https://github.com/Yarden-zamir

slot=${n}

for candidate in "$(command -v dockctl 2>/dev/null)" "$HOME/.local/bin/dockctl" /opt/homebrew/bin/dockctl /usr/local/bin/dockctl; do
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    exec "$candidate" switch "$slot"
  fi
done

# dockctl is not installed: read the Dock plist directly. Slot 1 is Finder; pinned apps start at
# slot 2 and spacers are not numbered.
finder=/System/Library/CoreServices/Finder.app
if ((slot == 1)); then
  if [[ -n "\${DOCKCTL_DRY_RUN:-}" && "\${DOCKCTL_DRY_RUN}" != 0 ]]; then
    echo "/usr/bin/open $finder"
    exit 0
  fi
  exec /usr/bin/open "$finder"
fi
plist="\${DOCKCTL_PLIST:-$HOME/Library/Preferences/com.apple.dock.plist}"
buddy=/usr/libexec/PlistBuddy
count=1
index=0
while type=$("$buddy" -c "Print :persistent-apps:$index:tile-type" "$plist" 2>/dev/null); do
  if [[ "$type" != *spacer* ]]; then
    count=$((count + 1))
    if ((count == slot)); then
      url=$("$buddy" -c "Print :persistent-apps:$index:tile-data:file-data:_CFURLString" "$plist")
      path=\${url#file://}
      path=\${path%/}
      path=$(printf '%b' "\${path//%/\\\\x}")
      if [[ -n "\${DOCKCTL_DRY_RUN:-}" && "\${DOCKCTL_DRY_RUN}" != 0 ]]; then
        echo "/usr/bin/open $path"
        exit 0
      fi
      exec /usr/bin/open "$path"
    fi
  fi
  index=$((index + 1))
done

echo "Dock slot $slot is empty" >&2
exit 1
`;

interface Output {
  path: string;
  content: string;
  mode?: number;
}

function outputs(): Output[] {
  const files: Output[] = [];
  for (const n of slots) {
    files.push({ path: `extension/src/switch-${n}.ts`, content: switchSource(n) });
    files.push({ path: `scripts/dock-${n}.sh`, content: script(n), mode: 0o755 });
  }
  for (const file of readdirSync(join(root, "src/core"))) {
    files.push({ path: `extension/src/core/${file}`, content: readFileSync(join(root, "src/core", file), "utf8") });
  }
  const manifestPath = join(root, "extension/package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.commands = [
    ...manifest.commands.filter((c: { name: string }) => !/^switch-\d+$/.test(c.name)),
    ...slots.map((n) => ({
      name: `switch-${n}`,
      title: `Switch to Dock Slot ${n}`,
      subtitle: "Dock",
      description: n === 1 ? "Bring Finder, Dock slot 1, to the front." : `Bring the app in Dock slot ${n} to the front (slot 1 is Finder, 2 is the first app after it).`,
      mode: "no-view",
    })),
  ];
  files.push({ path: "extension/package.json", content: JSON.stringify(manifest, null, 2) + "\n" });
  return files;
}

export function stale(): string[] {
  return outputs()
    .filter(({ path, content, mode }) => {
      const full = join(root, path);
      if (!existsSync(full) || readFileSync(full, "utf8") !== content) return true;
      return mode !== undefined && (statSync(full).mode & 0o777) !== mode;
    })
    .map((o) => o.path);
}

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const out = stale();
    if (out.length) {
      console.error(`out of date (run bun run generate):\n  ${out.join("\n  ")}`);
      process.exit(1);
    }
  } else {
    for (const { path, content, mode } of outputs()) {
      writeFileSync(join(root, path), content);
      if (mode !== undefined) chmodSync(join(root, path), mode);
    }
    console.log("generated");
  }
}
