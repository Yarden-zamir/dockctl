// HUD options and request shapes shared by the CLI and the extension. Pure: no I/O.

import { DockError, FINDER_SLOT, type DockApp } from "./dock";

export const HUD_THEMES = ["glass-pill", "slot-strip", "neo-brutalist", "custom"] as const;
export type HudTheme = (typeof HUD_THEMES)[number];
export const DEFAULT_THEME: HudTheme = "glass-pill";
export const DEFAULT_DURATION_MS = 550;
export const DURATION_RANGE = [50, 60_000] as const;
/** Hotkeys cover F1..F10, so the strip shows slots 1..10: Finder and the first nine pinned apps. */
export const STRIP_SLOTS = 10;
/** Where a request waits for a running helper, beside its socket. Writing a file starts no process. */
export const HUD_REQUEST_FILE = "hud.request.json";

export interface HudOptions {
  enabled: boolean;
  theme: HudTheme;
  /** As given, with a leading `~/` expanded; the CLI resolves relative paths against its cwd. */
  customCssPath?: string;
  durationMs: number;
}

export interface HudFlags {
  noHud?: boolean;
  theme?: string;
  customCss?: string;
  duration?: string;
}

export interface HudSlot {
  slot: number;
  name: string;
  path: string | null;
}

/** One line of the dockctl-hud socket protocol. */
export interface HudRequest {
  v: 1;
  action: "show" | "status" | "stop";
  slot?: number;
  name?: string;
  path?: string | null;
  bundleId?: string | null;
  slots?: HudSlot[];
  theme?: HudTheme;
  customCssPath?: string;
  durationMs?: number;
}

export const isHudTheme = (value: string): value is HudTheme => (HUD_THEMES as readonly string[]).includes(value);

function parseDuration(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const ms = Number(value.trim());
  return ms >= DURATION_RANGE[0] && ms <= DURATION_RANGE[1] ? ms : null;
}

/**
 * Flags beat environment variables, which beat defaults. Bad flags are usage errors; bad
 * environment values are ignored, because a stale setting must never break a hotkey.
 */
export function resolveHudOptions(flags: HudFlags, env: Record<string, string | undefined>): HudOptions {
  const envHud = (env.DOCKCTL_HUD ?? "").trim().toLowerCase();
  const enabled = !flags.noHud && !["0", "false", "no", "off"].includes(envHud);

  let theme: HudTheme = DEFAULT_THEME;
  const envTheme = (env.DOCKCTL_HUD_THEME ?? "").trim();
  if (flags.theme !== undefined) {
    if (!isHudTheme(flags.theme)) throw new DockError(`--theme must be one of ${HUD_THEMES.join(", ")}`, 2);
    theme = flags.theme;
  } else if (isHudTheme(envTheme)) {
    theme = envTheme;
  }

  let durationMs = DEFAULT_DURATION_MS;
  if (flags.duration !== undefined) {
    const parsed = parseDuration(flags.duration);
    if (parsed === null) {
      throw new DockError(`--duration must be milliseconds between ${DURATION_RANGE[0]} and ${DURATION_RANGE[1]}`, 2);
    }
    durationMs = parsed;
  } else if (env.DOCKCTL_HUD_DURATION_MS) {
    durationMs = parseDuration(env.DOCKCTL_HUD_DURATION_MS) ?? DEFAULT_DURATION_MS;
  }

  const css = (flags.customCss ?? env.DOCKCTL_HUD_CUSTOM_CSS ?? "").trim();
  const home = env.HOME ?? "";
  const customCssPath = css === "" ? undefined : home && css.startsWith("~/") ? home + css.slice(1) : css;
  return { enabled, theme, ...(customCssPath ? { customCssPath } : {}), durationMs };
}

/** Slots the strip theme shows: 1..10 (Finder first), plus the selected one when it is further along. */
export function stripSlots(slots: DockApp[], selected?: number): HudSlot[] {
  return slots
    .filter((s) => (s.slot >= FINDER_SLOT && s.slot <= STRIP_SLOTS) || s.slot === selected)
    .map(({ slot, name, path }) => ({ slot, name, path }));
}

export function showRequest(app: DockApp, slots: DockApp[], options: HudOptions): HudRequest {
  return {
    v: 1,
    action: "show",
    slot: app.slot,
    name: app.name,
    path: app.path,
    bundleId: app.bundleId,
    slots: stripSlots(slots, app.slot),
    theme: options.theme,
    ...(options.customCssPath ? { customCssPath: options.customCssPath } : {}),
    durationMs: options.durationMs,
  };
}
