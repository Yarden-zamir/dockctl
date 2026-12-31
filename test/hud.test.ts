import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assembleHtml } from "../hud/build";
import { appAtSlot, dockSlots, finderSlot } from "../src/core/dock";
import { parsePlistXml } from "../src/core/plist";
import { resolveHudOptions, sendHud, showRequest, stripSlots, type HudRequest } from "../src/hud";
import { dockXml, fixturePlist } from "./helpers";

const root = resolve(import.meta.dir, "..");
const CLI = join(root, "src/cli.ts");
const slots = dockSlots(parsePlistXml(dockXml()));

/** Short temp dirs: a Unix socket path must stay under 104 bytes. */
const shortDir = () => mkdtempSync(join(tmpdir(), "dh-"));

describe("resolveHudOptions", () => {
  test("defaults", () => {
    expect(resolveHudOptions({}, {})).toEqual({ enabled: true, theme: "glass-pill", durationMs: 550 });
  });
  test("environment overrides defaults", () => {
    const env = { DOCKCTL_HUD_THEME: "slot-strip", DOCKCTL_HUD_DURATION_MS: "900", DOCKCTL_HUD_CUSTOM_CSS: "/x.css" };
    expect(resolveHudOptions({}, env)).toEqual({ enabled: true, theme: "slot-strip", durationMs: 900, customCssPath: "/x.css" });
  });
  test("flags override the environment", () => {
    const env = { DOCKCTL_HUD_THEME: "slot-strip", DOCKCTL_HUD_DURATION_MS: "900", DOCKCTL_HUD_CUSTOM_CSS: "/x.css" };
    const flags = { theme: "neo-brutalist", duration: "1200", customCss: "/y.css" };
    expect(resolveHudOptions(flags, env)).toEqual({ enabled: true, theme: "neo-brutalist", durationMs: 1200, customCssPath: "/y.css" });
  });
  test("DOCKCTL_HUD=0/false and --no-hud disable it", () => {
    for (const value of ["0", "false", "FALSE", "off", "no"]) {
      expect(resolveHudOptions({}, { DOCKCTL_HUD: value }).enabled).toBe(false);
    }
    expect(resolveHudOptions({}, { DOCKCTL_HUD: "1" }).enabled).toBe(true);
    expect(resolveHudOptions({ noHud: true }, { DOCKCTL_HUD: "1" }).enabled).toBe(false);
  });
  test("bad environment values fall back quietly; bad flags are usage errors", () => {
    expect(resolveHudOptions({}, { DOCKCTL_HUD_THEME: "sparkles", DOCKCTL_HUD_DURATION_MS: "soon" })).toMatchObject({
      theme: "glass-pill",
      durationMs: 550,
    });
    expect(resolveHudOptions({}, { DOCKCTL_HUD_DURATION_MS: "10" }).durationMs).toBe(550);
    expect(() => resolveHudOptions({ theme: "sparkles" }, {})).toThrow(/--theme must be one of/);
    expect(() => resolveHudOptions({ duration: "10" }, {})).toThrow(/--duration must be/);
    expect(() => resolveHudOptions({ duration: "1.5" }, {})).toThrow(/--duration must be/);
  });
  test("custom CSS paths expand ~ and resolve against the cwd", () => {
    expect(resolveHudOptions({ customCss: "~/a.css" }, { HOME: "/Users/someone" }).customCssPath).toBe("/Users/someone/a.css");
    expect(resolveHudOptions({ customCss: "rel/a.css" }, {}).customCssPath).toBe(resolve("rel/a.css"));
    expect(resolveHudOptions({}, { DOCKCTL_HUD_CUSTOM_CSS: "  " }).customCssPath).toBeUndefined();
  });
});

describe("requests", () => {
  test("an app that the caller names shows at its slot, and a pinned one keeps what is known of it", () => {
    const pinned = [finderSlot(), { slot: 2, name: "Mail", path: "/Applications/Mail.app", bundleId: "com.apple.mail", tileIndex: 0 }];
    expect(appAtSlot(pinned, "5", "/Applications/Ferry.app/")).toEqual({
      slot: 5, name: "Ferry", path: "/Applications/Ferry.app", bundleId: null, tileIndex: -1,
    });
    expect(appAtSlot(pinned, "3", "/Applications/Mail.app")).toMatchObject({ slot: 3, name: "Mail", bundleId: "com.apple.mail" });
  });
  test("the strip lists slots 1..10 starting with Finder, plus the selected slot beyond them", () => {
    const strip = stripSlots(slots);
    expect(strip.map((s) => s.slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(strip[0]).toEqual({ slot: 1, name: "Finder", path: "/System/Library/CoreServices/Finder.app" });
    expect(strip[1]!.name).toBe("Safari");
    expect(stripSlots(slots, 11).map((s) => s.slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(stripSlots(slots, 1).map((s) => s.slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
  test("show request carries the app, the strip and the options", () => {
    const options = resolveHudOptions({ theme: "custom", customCss: "/c.css", duration: "700" }, {});
    const request = showRequest(slots[3]!, slots, options);
    expect(request).toMatchObject({
      v: 1,
      action: "show",
      slot: 4,
      name: "Slack",
      path: "/Applications/Slack.app",
      bundleId: "com.example.slack",
      theme: "custom",
      customCssPath: "/c.css",
      durationMs: 700,
    });
    expect(request.slots![0]).toEqual({ slot: 1, name: "Finder", path: "/System/Library/CoreServices/Finder.app" });
    expect(request.slots![1]).toEqual({ slot: 2, name: "Safari", path: "/Applications/Safari.app" });
    expect(showRequest(slots[0]!, slots, options)).toMatchObject({ slot: 1, name: "Finder", bundleId: "com.apple.finder" });
  });
});

describe("transport", () => {
  let dir: string;
  let server: Server | null;
  let received: HudRequest[];

  beforeEach(() => {
    dir = shortDir();
    server = null;
    received = [];
  });
  afterEach(() => {
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A stand-in helper that records requests and answers with `reply` (raw text), or never answers. */
  function listen(reply: ((request: HudRequest) => string) | null = () => '{"ok":true}\n') {
    return new Promise<void>((ready) => {
      server = createServer((socket) => {
        let buffer = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk) => {
          buffer += chunk;
          if (!buffer.includes("\n")) return;
          const request = JSON.parse(buffer.slice(0, buffer.indexOf("\n"))) as HudRequest;
          received.push(request);
          if (reply) socket.end(reply(request));
        });
      });
      server.listen(join(dir, "hud.sock"), ready);
    });
  }

  const env = (extra: Record<string, string> = {}) => ({ DOCKCTL_HUD_DIR: dir, DOCKCTL_HUD_BIN: "", ...extra });

  test("delivers one JSON line and returns the reply", async () => {
    await listen((r) => JSON.stringify({ ok: true, echo: r.action }) + "\n");
    const result = await sendHud({ v: 1, action: "status" }, { env: env() });
    expect(result).toEqual({ status: "delivered", reply: { ok: true, echo: "status" } });
    expect(received).toEqual([{ v: 1, action: "status" }]);
  });

  test("nothing listening: not-running, or unavailable when there is no helper to start", async () => {
    expect(await sendHud({ v: 1, action: "status" }, { env: env() })).toEqual({ status: "not-running" });
    expect(await sendHud({ v: 1, action: "status" }, { env: env(), spawn: true })).toEqual({
      status: "unavailable",
      error: "dockctl-hud is not installed",
    });
  });

  test("a stale socket file counts as not running", async () => {
    writeFileSync(join(dir, "hud.sock"), "");
    expect((await sendHud({ v: 1, action: "status" }, { env: env() })).status).toBe("not-running");
  });

  test("starts the helper detached with the show request, without waiting", async () => {
    const fake = join(dir, "fake-hud");
    const log = join(dir, "args");
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > "${log}"\n`);
    chmodSync(fake, 0o755);
    const request = showRequest(slots[2]!, slots, resolveHudOptions({}, {}));
    const result = await sendHud(request, { env: env({ DOCKCTL_HUD_BIN: fake }), spawn: true });
    expect(result).toEqual({ status: "spawned" });
    for (let i = 0; i < 50 && !existsSync(log); i++) await Bun.sleep(20);
    const [flag, payload] = readFileSync(log, "utf8").trim().split("\n");
    expect(flag).toBe("--request");
    expect(JSON.parse(Buffer.from(payload!, "base64").toString())).toEqual(request);
  });

  test("never throws: no reply, garbage and early close all come back as unavailable", async () => {
    await listen(null);
    const silent = await sendHud({ v: 1, action: "status" }, { env: env(), timeoutMs: 150 });
    expect(silent).toEqual({ status: "unavailable", error: "timed out" });
    server!.close();
    await listen(() => "not json\n");
    expect((await sendHud({ v: 1, action: "status" }, { env: env() })).status).toBe("unavailable");
    server!.close();
    await listen(() => "");
    expect((await sendHud({ v: 1, action: "status" }, { env: env() })).status).toBe("unavailable");
  });

  describe("CLI", () => {
    let plist: string;
    beforeEach(() => void (plist = fixturePlist(dir)));
    /** Async, so the stand-in server in this process can answer while the CLI runs. */
    const cli = async (args: string[], extra: Record<string, string> = {}) => {
      const child = Bun.spawn(["bun", CLI, ...args], {
        env: { PATH: process.env.PATH!, HOME: dir, DOCKCTL_PLIST: plist, ...env(extra) },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { code, out: out.trim(), err: err.trim() };
    };

    test("hud preview sends a show request built from flags and environment", async () => {
      await listen();
      const r = await cli(["hud", "preview", "slack", "--theme", "slot-strip", "--duration", "800"], { DOCKCTL_HUD_THEME: "custom" });
      expect(r).toEqual({ code: 0, out: "", err: "" });
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({ action: "show", slot: 4, name: "Slack", theme: "slot-strip", durationMs: 800 });
    });

    test("hud preview --dry-run prints the request and contacts nothing", async () => {
      await listen();
      const r = await cli(["hud", "preview", "3", "--dry-run", "--theme", "neo-brutalist"]);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out)).toMatchObject({ action: "show", slot: 3, name: "Mail", theme: "neo-brutalist" });
      const finder = JSON.parse((await cli(["hud", "preview", "1", "--dry-run"])).out);
      expect(finder).toMatchObject({ action: "show", slot: 1, name: "Finder", theme: "glass-pill" });
      expect(finder.slots[0]).toMatchObject({ slot: 1, name: "Finder" });
      expect(received).toHaveLength(0);
    });

    test("switch with --dry-run skips the HUD", async () => {
      await listen();
      const r = await cli(["switch", "3", "--dry-run", "--theme", "slot-strip"]);
      expect(r).toEqual({ code: 0, out: "/usr/bin/open /Applications/Mail.app", err: "" });
      expect(received).toHaveLength(0);
    });

    test("bad HUD flags are usage errors; bad HUD environment is ignored", async () => {
      expect((await cli(["switch", "2", "--dry-run", "--theme", "sparkles"])).code).toBe(2);
      expect((await cli(["switch", "2", "--dry-run", "--duration", "x"])).code).toBe(2);
      expect((await cli(["switch", "2", "--dry-run"], { DOCKCTL_HUD_THEME: "sparkles", DOCKCTL_HUD_DURATION_MS: "x" })).code).toBe(0);
    });

    test("hud stop and status when nothing runs", async () => {
      expect((await cli(["hud", "stop"])).out).toBe("The HUD helper is not running");
      const status = await cli(["hud", "status"]);
      expect(status.code).toBe(0);
      expect(status.out).toContain("running        no (dockctl-hud is not installed)");
      expect((await cli(["hud", "frob"])).code).toBe(2);
    });

    test("hud status reports what the helper says", async () => {
      await listen(() => JSON.stringify({ ok: true, axTrusted: true, dockFound: true, matchedCount: 10, visibleCount: 10, orientation: "bottom", pid: 42, version: "9" }) + "\n");
      const fake = join(dir, "fake-hud");
      writeFileSync(fake, "#!/bin/sh\n");
      chmodSync(fake, 0o755);
      const r = await cli(["hud", "status"], { DOCKCTL_HUD_BIN: fake });
      expect(r.out).toContain("running        yes (pid 42, version 9)");
      expect(r.out).toContain("accessibility  granted");
      expect(r.out).toContain("dock icons     10/10 slots matched, 10 on screen");
      expect(received[0]!.slots).toHaveLength(10);
    });
  });
});

describe("page", () => {
  const html = assembleHtml();
  test("inlines the themes and the renderer, and blocks remote loads", () => {
    expect(html).not.toContain("/*__");
    expect(html).toContain(`content="default-src 'none'`);
    for (const theme of ["glass-pill", "slot-strip", "neo-brutalist"]) expect(html).toContain(`[data-theme="${theme}"]`);
    expect(html).toContain('<style id="custom-theme"></style>');
    expect(html).toContain("window.dockHud");
  });
  test("renders through textContent only", () => {
    const js = readFileSync(join(root, "hud/hud.js"), "utf8");
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/);
  });
});

// The real helper: needs a macOS GUI session and dist/dockctl-hud (bun run build).
const helper = join(root, "dist/dockctl-hud");
describe.skipIf(!existsSync(helper) || !!process.env.CI)("dockctl-hud", () => {
  const dir = shortDir();
  const children: ReturnType<typeof Bun.spawn>[] = [];
  const start = (...args: string[]) => {
    const child = Bun.spawn([helper, ...args], { env: { ...process.env, DOCKCTL_HUD_DIR: dir }, stdio: ["ignore", "ignore", "ignore"] });
    children.push(child);
    return child;
  };
  const send = (line: string) =>
    new Promise<string>((done, fail) => {
      const socket = require("node:net").connect({ path: join(dir, "hud.sock") });
      let out = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write(line));
      socket.on("data", (c: string) => (out += c));
      socket.on("end", () => done(out.trim()));
      socket.on("error", fail);
    });
  const waitForSocket = async () => {
    for (let i = 0; i < 100 && !existsSync(join(dir, "hud.sock")); i++) await Bun.sleep(30);
  };
  afterAll(() => {
    for (const child of children) child.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test("one instance serves, with private permissions; a second start exits", async () => {
    const first = start();
    await waitForSocket();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "hud.sock")).mode & 0o777).toBe(0o600);
    const second = start();
    expect(await second.exited).toBe(0);
    const status = JSON.parse(await send('{"v":1,"action":"status"}\n'));
    expect(status).toMatchObject({ ok: true, pid: first.pid });
    expect(typeof status.axTrusted).toBe("boolean");
  });

  test("rejects malformed, unknown and oversized requests", async () => {
    expect(JSON.parse(await send("nope\n"))).toEqual({ ok: false, error: "invalid request JSON" });
    expect(JSON.parse(await send('{"v":2,"action":"status"}\n')).error).toBe("unsupported protocol version 2");
    expect(JSON.parse(await send('{"v":1,"action":"dance"}\n')).error).toBe("unknown action dance");
    expect(JSON.parse(await send('{"v":1,"action":"show","slot":1,"name":"x","theme":"sparkles"}\n')).error).toBe("unknown theme sparkles");
    expect(JSON.parse(await send('{"v":1,"action":"show"}\n')).error).toBe("show needs slot and name");
    expect(JSON.parse(await send(`{"v":1,"action":"status","name":"${"x".repeat(70_000)}"}\n`)).ok).toBe(false);
  });

  test("takes a request file, and leaves none behind", async () => {
    const file = join(dir, "hud.request.json");
    const put = async (text: string) => {
      writeFileSync(`${file}.new`, text);
      renameSync(`${file}.new`, file);
      for (let i = 0; i < 100 && existsSync(file); i++) await Bun.sleep(10);
      return existsSync(file);
    };
    const show = JSON.stringify({ v: 1, action: "show", slot: 1, name: "Finder", durationMs: 50 });
    expect(await put(show)).toBe(false);
    expect(await put("nope")).toBe(false);
    expect(await put("x".repeat(70_000))).toBe(false);
    expect(await put(show)).toBe(false);
    expect(JSON.parse(await send('{"v":1,"action":"status"}\n')).ok).toBe(true);
  });

  test("stop exits and removes the socket", async () => {
    expect(JSON.parse(await send('{"v":1,"action":"stop"}\n'))).toEqual({ ok: true, stopping: true });
    expect(await children[0]!.exited).toBe(0);
    expect(existsSync(join(dir, "hud.sock"))).toBe(false);
  });
});
