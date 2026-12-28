// Runs a built extension command the way Tinycast does, a CommonJS body with the host's `require`,
// and prints every app it opened, every process it started and every error it showed. The apps take
// a while to open; `hudWaited` says whether the HUD was still not asked for by then.
//
//   bun test/press.ts <switch-N.js> '<preferences JSON>'
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

const [, , bundle, preferences] = process.argv;
const seen = { opened: [] as string[], launched: [] as string[], errors: [] as string[], closed: 0 };
let hudWaited = false;
const hudRequested = () => seen.launched.length > 0 || existsSync(`${process.env.DOCKCTL_HUD_DIR}/hud.request.json`);
const launch = (file: string) => {
  seen.launched.push(file);
  return { unref() {} };
};
const childProcess = new Proxy({}, { get: () => launch });
const api = {
  open: async (path: string) => {
    seen.opened.push(path);
    await Bun.sleep(50);
    hudWaited = !hudRequested();
  },
  closeMainWindow: async () => void seen.closed++,
  showHUD: async (text: string) => void seen.errors.push(text),
  getPreferenceValues: () => JSON.parse(preferences ?? "{}"),
};
const real = createRequire(import.meta.url);
const host = (id: string) =>
  id === "@raycast/api" ? api : /^(node:)?child_process$/.test(id) ? childProcess : real(id);

const module = { exports: {} as { default?: () => Promise<void> } };
new Function("exports", "require", "module", readFileSync(bundle!, "utf8"))(module.exports, host, module);
await module.exports.default!();
console.log(JSON.stringify({ ...seen, ...(process.env.PRESS_TIMING ? { hudWaited } : {}) }));
