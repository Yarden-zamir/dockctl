# dockctl

Switch to macOS Dock apps by slot number, from the terminal, a Tinycast or Raycast extension,
or script commands.

Slot `0` is always Finder. Slots `1..N` are your pinned apps in Dock order, so `dockctl switch 10`
opens the tenth app after Finder. Spacers are not numbered.

```console
$ dockctl list
0  Finder              /System/Library/CoreServices/Finder.app
1  Safari              /Applications/Safari.app
2  Slack               /Applications/Slack.app
3  Visual Studio Code  /Applications/Visual Studio Code.app
$ dockctl switch 2        # or: dockctl switch slack
```

## Install

Requires macOS and [Bun](https://bun.sh) 1.5 to build.

```sh
git clone https://github.com/Yarden-zamir/dockctl && cd dockctl
bun run build                         # compiles the standalone binary dist/dockctl
install -m 755 dist/dockctl ~/.local/bin/dockctl
```

The extension and script commands look for `dockctl` on `PATH`, in `~/.local/bin` and in
`/opt/homebrew/bin` (and `/usr/local/bin`). They also work without it by reading the Dock plist
themselves.

## CLI

```text
dockctl list [--json] [--source plist|live]
dockctl switch <index|name> [--source plist|live]     aliases: open, focus
dockctl add <app-path> [--position <1..N>] [--restart]
dockctl remove <index|name> [--restart]
dockctl move <from-index> <to-index> [--restart]
dockctl backup [file]                                 stdout when no file is given
dockctl restore <file> [--restart]
dockctl --version | --help
```

- **Names** match case-insensitively: exact name, then the `.app` file name, then bundle id, then
  a unique prefix, then a unique substring. An ambiguous name fails and lists the candidates.
- **`--source plist`** (default) reads `~/Library/Preferences/com.apple.dock.plist` with `plutil`.
  It takes a few milliseconds and needs no permission.
- **`--source live`** asks System Events for the Dock's items, so it also numbers running apps
  that are not pinned. It needs Accessibility access for the app running `dockctl`.
- **Edits** (`add`, `remove`, `move`, `restore`) go through `defaults import com.apple.dock`, so
  the preferences daemon sees them. The Dock shows them after `killall Dock`, which `--restart`
  runs for you.
- **Backups** are JSON with a readable `apps` list and the raw `tiles`. `restore` puts back the
  exact tiles. A hand-written backup with only `apps[].path` also works.
- **`--plist <path>`** or `DOCKCTL_PLIST` points every command at another plist file, which is
  written in place. Use it to try edits on a copy.
- **`--dry-run`** or `DOCKCTL_DRY_RUN=1` prints the `open` and `killall` commands instead of
  running them.

## Tinycast or Raycast extension

The extension has **List Dock Apps**, which shows numbered slots with actions to switch, copy the
path or show the app in Finder, and **Switch to Dock Slot 1** to **10**, which switch without
opening a window.

- **Tinycast**: Settings → Extensions → Install New → **Install from GitHub**, then enter
  `Yarden-zamir/dockctl/tree/main/extension`.
- **From a checkout**: run `bun run build` in `extension/`, then use **Add from folder** on
  `extension/`. The build writes one CommonJS `<command>.js` per command beside `package.json`.

## Script commands

`scripts/dock-1.sh` to `scripts/dock-10.sh` are Raycast script commands in silent mode. Import the
`scripts/` folder with Tinycast's **Import Raycast Scripts**, or add it as a script directory in
Raycast.

## Hotkeys

Assign F1 to F10 to **Switch to Dock Slot 1** to **10** in Tinycast's hotkey settings. Tinycast
accepts a bare F-key as a hotkey, so one key press brings each Dock app forward. On keyboards whose
top row sends media keys, Tinycast's Key Remapping can turn those keys back into F-keys, or you can
hold fn.

## Development

```sh
bun test                 # unit and CLI tests; they only touch temporary plists
bun run typecheck        # tsc over the CLI, tests and the extension's shared code
bun run generate         # regenerate switch-N commands, scripts and the extension's core copy
bun run build:extension  # build the extension bundles
```

`src/core/` holds the plist parser and Dock model shared by the CLI and the extension.
`extension/src/core/` is a generated copy, because Install from GitHub fetches only `extension/`.
The tests fail when generated files are stale.

## License

MIT
