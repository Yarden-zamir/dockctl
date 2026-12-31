#!/usr/bin/env bun
import pkg from "../package.json" with { type: "json" };
import * as commands from "./commands";
import { DockError } from "./core/dock";
import { HUD_THEMES, resolveHudOptions } from "./hud";
import { isDryRun, resolveTarget } from "./system";

export const VERSION: string = pkg.version;

export const HELP = `dockctl ${VERSION} — read and switch macOS Dock apps by slot

Usage:
  dockctl list [--json] [--source plist|live]
  dockctl switch <index|name> [--source plist|live] [HUD options]   (aliases: open, focus)
  dockctl switch <index> --app <path> [HUD options]
  dockctl add <app-path> [--position <2..N+1>] [--restart]
  dockctl remove <index|name> [--restart]
  dockctl move <from-index> <to-index> [--restart]
  dockctl backup [file]
  dockctl restore <file> [--restart]
  dockctl hud status [--json]                      Helper, Accessibility and Dock icon detection
  dockctl hud preview <index|name> [HUD options]   Show the HUD without switching
  dockctl hud stop                                 Stop the background HUD helper

Slots match what you see in the Dock, counting from 1: slot 1 is always Finder, and
slots 2..N are the pinned apps in Dock order (spacers are not numbered). So
\`dockctl switch 1\` opens Finder and \`dockctl switch 10\` opens the ninth app after Finder.
Finder cannot be removed or moved, and no app can be moved or added into slot 1.

Options:
  --plist <path>     Dock plist to use (env DOCKCTL_PLIST; default ~/Library/Preferences/com.apple.dock.plist)
  --source <s>       plist (default, fast, no permission) or live (System Events, needs Accessibility;
                     includes running apps that are not pinned)
  --app <path>       The app at that slot, for a caller that reads the Dock itself. Opens an app
                     that runs and is not pinned, without the wait of --source live
  --json             JSON output for list
  --position <n>     Slot for add: 2 puts the app right after Finder, and the app now in
                     that slot moves one right. 1 means 2, since Finder is fixed.
                     Default: after the last app
  --restart          Restart the Dock after a change
  --dry-run          Print open/killall commands instead of running them (env DOCKCTL_DRY_RUN=1)

HUD options (switch and hud preview; flags beat environment variables):
  --no-hud           Do not show the HUD (env DOCKCTL_HUD=0)
  --theme <t>        ${HUD_THEMES.join(" | ")} (env DOCKCTL_HUD_THEME; default glass-pill)
  --custom-css <f>   Stylesheet for --theme custom (env DOCKCTL_HUD_CUSTOM_CSS)
  --duration <ms>    How long the HUD stays up (env DOCKCTL_HUD_DURATION_MS; default 550)
  -h, --help         Show this help
  -v, --version      Show the version`;

interface Parsed {
  positionals: string[];
  flags: {
    plist?: string;
    source?: string;
    position?: string;
    app?: string;
    theme?: string;
    customCss?: string;
    duration?: string;
    json: boolean;
    restart: boolean;
    dryRun: boolean;
    noHud: boolean;
    help: boolean;
    version: boolean;
  };
}

type ValueFlag = "plist" | "source" | "position" | "app" | "theme" | "customCss" | "duration";
const VALUE_FLAGS: Record<string, ValueFlag> = {
  "--plist": "plist",
  "--source": "source",
  "--position": "position",
  "--app": "app",
  "--theme": "theme",
  "--custom-css": "customCss",
  "--duration": "duration",
};
const BOOLEAN_FLAGS: Record<string, keyof Parsed["flags"]> = {
  "--json": "json",
  "--no-hud": "noHud",
  "--restart": "restart",
  "--dry-run": "dryRun",
  "--help": "help",
  "-h": "help",
  "--version": "version",
  "-v": "version",
};

export function parseArgs(argv: string[]): Parsed {
  const parsed: Parsed = {
    positionals: [],
    flags: { json: false, restart: false, dryRun: false, noHud: false, help: false, version: false },
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      parsed.positionals.push(...argv.slice(i + 1));
      break;
    }
    const [name, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (name in VALUE_FLAGS) {
      const value = inline ?? argv[++i];
      if (value === undefined || value === "") throw new DockError(`${name} needs a value`, 2);
      parsed.flags[VALUE_FLAGS[name]!] = value;
    } else if (name in BOOLEAN_FLAGS) {
      if (inline !== undefined) throw new DockError(`${name} takes no value`, 2);
      (parsed.flags[BOOLEAN_FLAGS[name]!] as boolean) = true;
    } else if (arg.startsWith("-") && arg.length > 1 && !/^-\d+$/.test(arg)) {
      throw new DockError(`unknown option ${arg}`, 2);
    } else {
      parsed.positionals.push(arg);
    }
  }
  return parsed;
}

export async function run(argv: string[], env = process.env): Promise<string> {
  const { positionals, flags } = parseArgs(argv);
  if (flags.version) return VERSION;
  const [command, ...rest] = positionals;
  if (flags.help || command === undefined || command === "help") return HELP;

  const source = flags.source ?? "plist";
  if (source !== "plist" && source !== "live") {
    throw new DockError(`--source must be plist or live, not ${source}`, 2);
  }
  let position: number | undefined;
  if (flags.position !== undefined) {
    if (!/^\d+$/.test(flags.position)) throw new DockError("--position must be a positive number", 2);
    position = Number(flags.position);
  }
  const ctx: commands.Context = {
    target: resolveTarget(flags.plist, env),
    source,
    json: flags.json,
    restart: flags.restart,
    dryRun: isDryRun(flags.dryRun, env),
    position,
    app: flags.app,
  };
  const expectArgs = (max: number) => {
    if (rest.length > max) throw new DockError(`too many arguments for ${command}`, 2);
  };
  const hudOptions = () => resolveHudOptions(flags, env);
  const writesOnly = () => {
    if (source === "live") throw new DockError(`${command} edits pinned apps and only works with --source plist`, 2);
  };

  if (flags.app !== undefined && !["switch", "open", "focus"].includes(command)) {
    throw new DockError("--app only works with switch", 2);
  }
  switch (command) {
    case "list":
    case "ls":
      expectArgs(0);
      return commands.list(ctx);
    case "switch":
    case "open":
    case "focus":
      expectArgs(1);
      return commands.switchTo(ctx, rest[0], hudOptions());
    case "add":
      writesOnly();
      expectArgs(1);
      return commands.add(ctx, rest[0]);
    case "remove":
    case "rm":
      writesOnly();
      expectArgs(1);
      return commands.remove(ctx, rest[0]);
    case "move":
    case "mv":
      writesOnly();
      expectArgs(2);
      return commands.move(ctx, rest[0], rest[1]);
    case "backup":
      writesOnly();
      expectArgs(1);
      return commands.backup(ctx, rest[0]);
    case "restore":
      writesOnly();
      expectArgs(1);
      return commands.restore(ctx, rest[0]);
    case "hud": {
      const [action, query] = rest;
      if (action === "status") {
        expectArgs(1);
        return commands.hudStatus(ctx);
      }
      if (action === "preview") {
        expectArgs(2);
        return commands.hudPreview(ctx, query, hudOptions());
      }
      if (action === "stop") {
        expectArgs(1);
        return commands.hudStop();
      }
      throw new DockError("usage: dockctl hud <status|preview <index|name>|stop>", 2);
    }
    default:
      throw new DockError(`unknown command "${command}". Run dockctl --help`, 2);
  }
}

if (import.meta.main) {
  try {
    const output = await run(process.argv.slice(2));
    if (output) console.log(output);
  } catch (error) {
    if (error instanceof DockError) {
      console.error(`dockctl: ${error.message}`);
      process.exit(error.exitCode);
    }
    console.error(`dockctl: ${(error as Error)?.stack ?? error}`);
    process.exit(1);
  }
}
