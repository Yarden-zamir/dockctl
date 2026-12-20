#!/usr/bin/env bun
import pkg from "../package.json" with { type: "json" };
import * as commands from "./commands";
import { DockError } from "./core/dock";
import { isDryRun, resolveTarget } from "./system";

export const VERSION: string = pkg.version;

export const HELP = `dockctl ${VERSION} — read and switch macOS Dock apps by slot

Usage:
  dockctl list [--json] [--source plist|live]
  dockctl switch <index|name> [--source plist|live]     (aliases: open, focus)
  dockctl add <app-path> [--position <1..N>] [--restart]
  dockctl remove <index|name> [--restart]
  dockctl move <from-index> <to-index> [--restart]
  dockctl backup [file]
  dockctl restore <file> [--restart]

Slots: 0 is Finder; 1..N are pinned apps in Dock order.

Options:
  --plist <path>     Dock plist to use (env DOCKCTL_PLIST; default ~/Library/Preferences/com.apple.dock.plist)
  --source <s>       plist (default, fast, no permission) or live (System Events, needs Accessibility;
                     includes running apps that are not pinned)
  --json             JSON output for list
  --position <n>     Slot for add (default: after the last app)
  --restart          Restart the Dock after a change
  --dry-run          Print open/killall commands instead of running them (env DOCKCTL_DRY_RUN=1)
  -h, --help         Show this help
  -v, --version      Show the version`;

interface Parsed {
  positionals: string[];
  flags: { plist?: string; source?: string; position?: string; json: boolean; restart: boolean; dryRun: boolean; help: boolean; version: boolean };
}

const VALUE_FLAGS = new Set(["--plist", "--source", "--position"]);
const BOOLEAN_FLAGS: Record<string, keyof Parsed["flags"]> = {
  "--json": "json",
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
    flags: { json: false, restart: false, dryRun: false, help: false, version: false },
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      parsed.positionals.push(...argv.slice(i + 1));
      break;
    }
    const [name, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (VALUE_FLAGS.has(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined || value === "") throw new DockError(`${name} needs a value`, 2);
      parsed.flags[name.slice(2) as "plist" | "source" | "position"] = value;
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

export function run(argv: string[], env = process.env): string {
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
  };
  const expectArgs = (max: number) => {
    if (rest.length > max) throw new DockError(`too many arguments for ${command}`, 2);
  };
  const writesOnly = () => {
    if (source === "live") throw new DockError(`${command} edits pinned apps and only works with --source plist`, 2);
  };

  switch (command) {
    case "list":
    case "ls":
      expectArgs(0);
      return commands.list(ctx);
    case "switch":
    case "open":
    case "focus":
      expectArgs(1);
      return commands.switchTo(ctx, rest[0]);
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
    default:
      throw new DockError(`unknown command "${command}". Run dockctl --help`, 2);
  }
}

if (import.meta.main) {
  try {
    const output = run(process.argv.slice(2));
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
