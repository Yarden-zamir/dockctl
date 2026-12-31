# dockctl

Switch to macOS Dock apps by slot number, from the terminal, a Tinycast or Raycast extension,
or script commands.

Slots count the Dock the way you see it, from 1. Slot `1` is always Finder, and slots `2..N` are
your pinned apps in Dock order. So `dockctl switch 1` opens Finder, `dockctl switch 2` opens the
first app after Finder, and `dockctl switch 10` opens the ninth app after Finder. Spacers are not
numbered.

```console
$ dockctl list
1  Finder              /System/Library/CoreServices/Finder.app
2  Safari              /Applications/Safari.app
3  Slack               /Applications/Slack.app
4  Visual Studio Code  /Applications/Visual Studio Code.app
$ dockctl switch 3        # or: dockctl switch slack
```

## Install

Requires macOS 26, [Bun](https://bun.sh) 1.5 and the Xcode command line tools (Swift 6) to build.

```sh
git clone https://github.com/Yarden-zamir/dockctl && cd dockctl
bun run build                         # compiles dist/dockctl and the HUD helper dist/dockctl-hud
install -m 755 dist/dockctl dist/dockctl-hud ~/.local/bin/
```

Keep `dockctl-hud` next to `dockctl`: `dockctl switch` starts it from there.

The extension and script commands look for `dockctl` on `PATH`, in `~/.local/bin` and in
`/opt/homebrew/bin` (and `/usr/local/bin`). They also work without it by reading the Dock plist
themselves.

## CLI

```text
dockctl list [--json] [--source plist|live]
dockctl switch <index|name> [--source plist|live] [HUD options]   aliases: open, focus
dockctl switch <index> --app <path> [HUD options]
dockctl add <app-path> [--position <2..N+1>] [--restart]
dockctl remove <index|name> [--restart]
dockctl move <from-index> <to-index> [--restart]
dockctl backup [file]                                 stdout when no file is given
dockctl restore <file> [--restart]
dockctl hud status [--json]
dockctl hud preview <index|name> [HUD options]
dockctl hud stop
dockctl --version | --help
```

- **Names** match case-insensitively: exact name, then the `.app` file name, then bundle id, then
  a unique prefix, then a unique substring. An ambiguous name fails and lists the candidates.
- **`--source plist`** (default) reads `~/Library/Preferences/com.apple.dock.plist` with `plutil`.
  It takes a few milliseconds and needs no permission.
- **`--source live`** asks System Events for the Dock's items, so it also numbers running apps
  that are not pinned. It needs Accessibility access for the app running `dockctl`.
- **`switch <index> --app <path>`** opens that app and shows it at that slot. It is for a caller that
  reads the Dock itself, which has running apps after the pinned ones, and takes no longer than a
  pinned slot.
- **Finder is fixed at slot 1.** `remove 1` and `move 1 …` fail, and so does `move … 1`. Pinned
  apps live in slots `2..N`. `add --position 2` puts an app right after Finder and shifts the app
  that was there one slot right. `--position 1` means the same as `2`. Without `--position`, `add`
  appends after the last app.
- **Edits** (`add`, `remove`, `move`, `restore`) go through `defaults import com.apple.dock`, so
  the preferences daemon sees them. The Dock shows them after `killall Dock`, which `--restart`
  runs for you.
- **Backups** are JSON with a readable `apps` list and the raw `tiles`. `restore` puts back the
  exact tiles. A hand-written backup with only `apps[].path` also works.
- **`--plist <path>`** or `DOCKCTL_PLIST` points every command at another plist file, which is
  written in place. Use it to try edits on a copy.
- **`--dry-run`** or `DOCKCTL_DRY_RUN=1` prints the `open` and `killall` commands instead of
  running them.

## Dock HUD

After `dockctl switch`, a small HUD appears above the app's Dock icon for about half a second, so a
hotkey press shows which app it picked. It does not wait for the app, which can take seconds to launch. It points right of a left Dock and left of a right Dock.

```text
--no-hud              no HUD for this switch            env DOCKCTL_HUD=0 (or false)
--theme <name>        glass-pill (default), slot-strip, neo-brutalist or custom
                                                        env DOCKCTL_HUD_THEME
--custom-css <file>   stylesheet for --theme custom     env DOCKCTL_HUD_CUSTOM_CSS
--duration <ms>       time on screen, 50..60000         env DOCKCTL_HUD_DURATION_MS (default 550)
```

Flags beat environment variables. A bad flag is a usage error. A bad environment value is ignored,
so a stale setting never breaks a hotkey. The HUD never fails a switch, and `--dry-run` skips it.

- **`dockctl hud preview 3 --theme slot-strip`** shows the HUD for slot 3 without switching. Use it
  to try themes.
- **`dockctl hud status`** says whether the helper runs, whether it has Accessibility access and how
  many Dock icons it found.
- **`dockctl hud stop`** stops the helper. With Accessibility access it otherwise stays until you log out. Run it after installing
  a new build, so the next switch starts that one.

**How it works.** `dockctl-hud` is a small Swift helper with no Dock icon. The first switch starts
it, and it listens on `~/.cache/dockctl/hud.sock` (directory `0700`, socket `0600`, one instance per
user). It keeps one transparent WebKit page loaded, so later switches only update that page. The
page loads nothing from the network. The extension leaves its requests in `hud.request.json` in the
same directory, and the helper deletes each one as it reads it.

**Placement needs Accessibility.** The helper reads Dock icon positions through the Accessibility
API, as the app that started it (Tinycast, Raycast or your terminal). It never asks for the
permission. Without it, or when the Dock is hidden, the HUD shows at the bottom centre of the screen
under the pointer. The helper keeps the permissions of whichever app started it. One without access
leaves about a minute after its last request, so an app that has access can start its own. To
switch over at once, for example after granting access, run `dockctl hud stop`.

### Themes and custom CSS

| Theme | Look |
| --- | --- |
| `glass-pill` | Dark pill with an `F3` keycap, the app name and a blue rim glow. Slot 1 reads `F1 · Finder` |
| `slot-strip` | `F1`..`F10` badges lined up over Finder and the next nine Dock icons, the active one reading `F3 · Slack` |
| `neo-brutalist` | Yellow and black, `2px` border, hard offset shadow, uppercase name |
| `custom` | Your stylesheet on top of the base layout. Falls back to `glass-pill` if the file is missing |

`--theme custom --custom-css theme.css` loads the file into `<style id="custom-theme">` after the
built-in styles, and reloads it when the file changes. [`examples/custom-theme.css`](examples/custom-theme.css)
is a starting point:

```sh
dockctl hud preview 3 --theme custom --custom-css examples/custom-theme.css
```

The DOM is stable, so you can style any part of it:

```html
<div id="dock-hud" data-theme="custom" data-orientation="bottom" data-slot="3"
     data-visible="true" data-aligned="false" data-reduce-motion="false">
  <div class="hud-pill"><span class="hud-key">F3</span><span class="hud-name">Slack</span></div>
  <div class="hud-strip">
    <div class="hud-slot-item" data-slot="1" data-selected="false">
      <span class="hud-slot-key">F1</span><span class="hud-slot-name">Finder</span>
    </div>
    …
  </div>
</div>
```

| Selector | Meaning |
| --- | --- |
| `#dock-hud[data-theme]` | Active theme. Scope custom rules to `[data-theme="custom"]` |
| `[data-orientation]` | `bottom`, `left` or `right` for the Dock side; `fallback` when the HUD is centred and has no pointer |
| `[data-slot]` | Slot number of the selected app, `1` for Finder |
| `[data-visible]` | `true` while shown. The base style fades opacity out over `--fade-ms` |
| `[data-aligned]` | `true` when strip badges sit over their Dock icons |
| `.hud-pill`, `.hud-key`, `.hud-name` | The pill, its keycap and the app name |
| `.hud-strip`, `.hud-slot-item[data-selected]`, `.hud-slot-key`, `.hud-slot-name` | The strip and its badges |
| `.hud-pill::after`, `.hud-slot-item[data-selected="true"]::after` | The pointer toward the Dock |

A theme shows either `.hud-pill` or `.hud-strip` with `display`; the HUD positions whichever is
visible. The base style reads these custom properties on `#dock-hud`: `--hud-bg`, `--hud-fg`,
`--hud-arrow`, `--arrow-size`, `--arrow-inset`, `--strip-pad`, `--item-h` and `--fade-ms`. Remote
resources such as `@import` and `url(https://…)` are blocked; use system fonts and `data:` URLs.
Reduce Motion turns the fade off.

## Tinycast or Raycast extension

The extension has **List Dock Apps**, which shows numbered slots in Dock order, Finder first at
slot 1, with actions to switch, copy the path or show the app in Finder, and **Switch to Dock
Slot 1** to **10**, which switch without opening a window. Slot 1 is Finder.

- **Tinycast**: Settings → Extensions → Install New → **Install from GitHub**, then enter
  `Yarden-zamir/dockctl/tree/main/extension`.
- **From a checkout**: run `bun run build` in `extension/`, then use **Add from folder** on
  `extension/`. The build writes one CommonJS `<command>.js` per command beside `package.json`.

Extension preferences set the HUD for its commands: **Dock HUD** (on or off), **HUD Theme**,
**Custom CSS** (a file, used with the Custom CSS theme) and **HUD Duration (ms)**. The HUD needs
`dockctl-hud` in `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`. The extension starts it when it
is not running, always after the switch.

**A switch starts no process.** The extension does not need `dockctl`. It reads the Dock's plist itself and asks
Tinycast or Raycast to open the app. macOS can hold every new process for seconds while the Mac is busy
or its security software is checking launches, and a hotkey that runs commands waits for each one in
turn.

## Script commands

`scripts/dock-1.sh` to `scripts/dock-10.sh` are Raycast script commands in silent mode. `dock-1.sh`
opens Finder, and `dock-2.sh` to `dock-10.sh` open the first nine apps after it. Import the
`scripts/` folder with Tinycast's **Import Raycast Scripts**, or add it as a script directory in
Raycast.

## Hotkeys

Assign F1 to F10 to **Switch to Dock Slot 1** to **10** in Tinycast's hotkey settings. F1 is
Finder and F2 to F10 are the next nine Dock apps, matching the `slot-strip` badges. Tinycast
accepts a bare F-key as a hotkey, so one key press brings each Dock app forward. On keyboards whose
top row sends media keys, Tinycast's Key Remapping can turn those keys back into F-keys, or you can
hold fn.

## Development

```sh
bun test                 # unit and CLI tests; they only touch temporary plists
bun run typecheck        # tsc over the CLI, tests and the extension's shared code
bun run generate         # regenerate switch-N commands, scripts and the extension's core copy
bun run build:extension  # build the extension bundles
bun run build:hud        # only the HUD helper
DOCKCTL_HUD_DEBUG=1 dist/dockctl-hud   # run the helper in the foreground with timing logs
```

`hud/` holds the helper: Swift sources in `hud/Sources/`, and the page it renders, assembled by
`hud/build.ts` from `template.html`, `themes.css` and `hud.js`. `DOCKCTL_HUD_DIR` moves the socket
and lock (tests use it), and `DOCKCTL_HUD_BIN` picks the helper binary.

`src/core/` holds the plist parser and Dock model shared by the CLI and the extension.
`extension/src/core/` is a generated copy, because Install from GitHub fetches only `extension/`.
The tests fail when generated files are stale.

## License

MIT
