// Talks to dockctl-hud, the persistent helper that shows which Dock app a switch selected.
// Nothing here may fail a switch: callers catch everything and the send is bounded in time.

import { existsSync, statSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as core from "./core/hud";
import type { HudFlags, HudOptions, HudRequest } from "./core/hud";

export * from "./core/hud";

export type HudReply = Record<string, unknown> & { ok?: boolean };

/** Options from flags and environment, with a relative custom CSS path resolved against the cwd. */
export function resolveHudOptions(flags: HudFlags, env: Record<string, string | undefined> = process.env): HudOptions {
  const options = core.resolveHudOptions(flags, { HOME: homedir(), ...env });
  return options.customCssPath ? { ...options, customCssPath: resolve(options.customCssPath) } : options;
}

// ─── Transport ──────────────────────────────────────────────────────────────

export const hudDir = (env = process.env) =>
  env.DOCKCTL_HUD_DIR && env.DOCKCTL_HUD_DIR !== "" ? env.DOCKCTL_HUD_DIR : join(homedir(), ".cache/dockctl");
export const socketPath = (env = process.env) => join(hudDir(env), "hud.sock");

const isExecutable = (path: string) => {
  try {
    return statSync(path).isFile() && (statSync(path).mode & 0o111) !== 0;
  } catch {
    return false;
  }
};

/** DOCKCTL_HUD_BIN, then next to this binary, then the repo's dist/, then PATH and the usual bins. */
export function findHudBinary(env = process.env): string | null {
  if (env.DOCKCTL_HUD_BIN !== undefined) return env.DOCKCTL_HUD_BIN !== "" && isExecutable(env.DOCKCTL_HUD_BIN) ? env.DOCKCTL_HUD_BIN : null;
  const candidates = [
    join(dirname(process.execPath), "dockctl-hud"),
    join(import.meta.dir, "../dist/dockctl-hud"),
    ...(env.PATH ?? "").split(":").filter(Boolean).map((dir) => join(dir, "dockctl-hud")),
    join(homedir(), ".local/bin/dockctl-hud"),
    "/opt/homebrew/bin/dockctl-hud",
    "/usr/local/bin/dockctl-hud",
  ];
  return candidates.find((path) => existsSync(path) && isExecutable(path)) ?? null;
}

type Exchange = { kind: "reply"; reply: HudReply } | { kind: "absent" } | { kind: "failed"; error: string };

/** One request/response over the socket. "absent" means nothing listens: no socket, or a stale one. */
function exchange(request: HudRequest, path: string, timeoutMs: number): Promise<Exchange> {
  return new Promise((done) => {
    let buffer = "";
    let settled = false;
    const finish = (result: Exchange) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      done(result);
    };
    const socket = connect({ path });
    const timer = setTimeout(() => finish({ kind: "failed", error: "timed out" }), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        finish({ kind: "reply", reply: JSON.parse(buffer.slice(0, newline)) as HudReply });
      } catch {
        finish({ kind: "failed", error: "unreadable reply" });
      }
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (["ENOENT", "ECONNREFUSED", "ENOTSOCK"].includes(error.code ?? "")) finish({ kind: "absent" });
      else finish({ kind: "failed", error: error.message });
    });
    socket.on("close", () => finish({ kind: "failed", error: "connection closed without a reply" }));
  });
}

/** Starts the helper detached. With a request, the helper shows it first (or forwards it to a live one). */
export function spawnHud(binary: string, request: HudRequest | null, env = process.env): boolean {
  try {
    const args = request ? ["--request", Buffer.from(JSON.stringify(request)).toString("base64")] : [];
    const child = Bun.spawn([binary, ...args], {
      stdio: ["ignore", "ignore", "ignore"],
      detached: true,
      env: { ...env },
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export interface SendOptions {
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  /** Start the helper when nothing listens. */
  spawn?: boolean;
  /** After spawning, wait for the helper and return its reply (status); otherwise return at once. */
  awaitSpawned?: boolean;
}

export type SendResult =
  | { status: "delivered"; reply: HudReply }
  | { status: "spawned" }
  | { status: "not-running" }
  | { status: "unavailable"; error: string };

export async function sendHud(request: HudRequest, options: SendOptions = {}): Promise<SendResult> {
  const env = (options.env ?? process.env) as NodeJS.ProcessEnv;
  const path = socketPath(env);
  const timeoutMs = options.timeoutMs ?? 400;
  const first = await exchange(request, path, timeoutMs);
  if (first.kind === "reply") return { status: "delivered", reply: first.reply };
  if (first.kind === "failed") return { status: "unavailable", error: first.error };
  if (!options.spawn) return { status: "not-running" };
  const binary = findHudBinary(env);
  if (!binary) return { status: "unavailable", error: "dockctl-hud is not installed" };
  if (!options.awaitSpawned) {
    // The helper shows this request itself as soon as its page loads; no need to wait for it.
    return spawnHud(binary, request.action === "show" ? request : null, env)
      ? { status: "spawned" }
      : { status: "unavailable", error: `cannot start ${binary}` };
  }
  if (!spawnHud(binary, null, env)) return { status: "unavailable", error: `cannot start ${binary}` };
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    await Bun.sleep(40);
    const retry = await exchange(request, path, timeoutMs);
    if (retry.kind === "reply") return { status: "delivered", reply: retry.reply };
    if (retry.kind === "failed") return { status: "unavailable", error: retry.error };
  }
  return { status: "unavailable", error: `${binary} did not start` };
}
