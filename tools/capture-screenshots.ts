import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { ProjectService } from "../desktop/service";
import { encode, decode } from "../src/core/wire";

const root = path.resolve(import.meta.dirname, "..");
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-screen-"));
await fs.cp(path.join(root, "samples/Adventure"), tmp, { recursive: true });

// Start preview server
const preview = spawn(
  "npx",
  ["vite", "preview", "--host", "127.0.0.1", "--port", "5174", "--strictPort"],
  { cwd: root, stdio: "inherit" },
);

// Wait for preview server to be ready
await new Promise((resolve) => setTimeout(resolve, 2500));

try {
  const service = new ProjectService();
  const dialogPath = path.join(tmp, "masterdata.toml");

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });

  const page = await context.newPage();

  await page.exposeFunction("__native", async (method: string, payload: string) => {
    let args = decode<any[]>(payload);
    if (method === "initial") args = [dialogPath];
    if (method === "open") args = [dialogPath];
    if (method === "create") args = [args[0], tmp];
    if (method === "sample") args = [path.join(root, "samples/Adventure"), path.join(tmp, ".user-data")];
    return encode(await service.request(method, args));
  });

  await page.addInitScript(`(() => {
    const encode = (value) => {
      const integers = [];
      const walk = (v, path) => {
        if (typeof v === "bigint") { integers.push([path, String(v)]); return null; }
        if (v === undefined) { integers.push([path, "", "undefined"]); return null; }
        if (typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0))) {
          integers.push([path, Object.is(v, -0) ? "-0" : String(v), "number"]);
          return null;
        }
        if (Array.isArray(v)) return v.map((x, i) => walk(x, [...path, i]));
        if (v && typeof v === "object")
          return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, [...path, k])]));
        return v;
      };
      return JSON.stringify([walk(value, []) ?? null, integers]);
    };
    const decode = (text) => {
      let [data, integers] = JSON.parse(text);
      for (const [path, value, kind] of integers) {
        const restored = kind === "undefined" ? undefined : kind === "number" ? Number(value) : BigInt(value);
        if (!path.length) data = restored;
        else {
          let parent = data;
          for (const key of path.slice(0, -1)) parent = parent[key];
          parent[path.at(-1)] = restored;
        }
      }
      return data;
    };
    const request = async (method, args = []) => decode(await window.__native(method, encode(args)));
    window.desktop = {
      initial: () => request("initial"),
      open: () => request("open"),
      create: name => request("create", [name]),
      sample: () => request("sample"),
      save: value => request("save", [value]),
      build: (...args) => request("build", args),
      publish: (...args) => request("publish", args),
      reveal: async () => {},
      dirty: () => {},
      close: async () => {},
      onCommand: callback => { window.__command = callback; return () => {}; },
    };
  })()`);

  const openSampleTable = async (theme: "light" | "dark") => {
    await page.addInitScript((t) => {
      localStorage.setItem(
        "editor-preferences",
        JSON.stringify({ theme: t, tabLayout: "scroll", explorer: true, explorerWidth: 236, motion: "on" }),
      );
    }, theme);
    await page.goto("http://127.0.0.1:5174");
    await page.waitForSelector("text=冒険の道具箱");
    // Match DIST-002: capture the Item table (items/common.yaml) showing rich types
    const itemsFolder = page.locator('.tree-name[title="items"]');
    if (await itemsFolder.isVisible()) {
      await itemsFolder.click();
      await page.waitForTimeout(200);
    }
    const itemFile = page.locator('.tree-name[title="items/common.yaml"]');
    if (await itemFile.isVisible()) {
      await itemFile.click();
      await page.waitForTimeout(600);
    }
    await page.waitForSelector('input[value="銅の剣"]', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(400);
  };

  // 1. Light theme
  await openSampleTable("light");
  const lightPath = path.join(root, "docs/images/screenshot-light.png");
  await page.screenshot({ path: lightPath });
  console.log(`Saved: ${lightPath}`);

  // 2. Dark theme
  await openSampleTable("dark");
  const darkPath = path.join(root, "docs/images/screenshot-dark.png");
  await page.screenshot({ path: darkPath });
  console.log(`Saved: ${darkPath}`);

  await browser.close();
} finally {
  preview.kill("SIGTERM");
  await fs.rm(tmp, { recursive: true, force: true });
}
