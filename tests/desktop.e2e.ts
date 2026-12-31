import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse, stringify } from "yaml";
import { readConfig } from "../desktop/config";
import { ProjectService } from "../desktop/service";
import { encode, decode } from "../src/core/wire";
let service: ProjectService;
let calls: string[];
let selectedFolder: string | null;
let page: Page;
let root: string;
let saveGate: Promise<void> | undefined;
test.beforeEach(async ({ browser }, info) => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-e2e-"));
  await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });
  if (info.title.startsWith("display functions")) {
    for (const [name, target] of [["drop.yaml", "000-drop.yaml"], ["drop.yaml.view", "000-drop.yaml.view"], ["others.yaml", "001-others.yaml"]])
      await fs.copyFile(path.resolve("tests/fixtures/display", name), path.join(root, "sources", target));
  }
  if (info.title.startsWith("display functions retain")) {
    await fs.writeFile(path.join(root, "sources/000-drop.yaml.view"), stringify({
      functionColumns: [{ name: "weightText", script: "return {text: String(row.weight)};" }],
      formatRules: [{ name: "even", script: 'return table.rows.indexOf(row) % 2 === 1 && row.weight > 0n ? {backgroundColor:"#EAF3F8"} : null;' }],
    }));
  }
  if (info.title.startsWith("display functions virtual")) {
    await fs.writeFile(path.join(root, "sources/000-drop.yaml.view"), `functionColumns:
  - name: rate
    script: 'return {text: String(row.weight * 1000000n / table.sumBy("poolId", row.poolId, "weight")) + "ppm"};'
`);
    const rows = Array.from({ length: 9999 }, (_, i) =>
      `  - {id: ${i + 1}, poolId: A, itemId: item-${i + 1}, weight: 20}`);
    await fs.writeFile(path.join(root, "sources/001-others.yaml"), [ "kind: data", "table: dropPool", "records:", ...rows, "" ].join("\n"));
  }
  if (info.title.startsWith("large")) {
    const file = path.join(root, "sources/announcements/announcement.yaml");
    const data = parse(await fs.readFile(file, "utf8"));
    for (let i = 0; i < 60; i++)
      data.fields.push({ key: i + 2, name: `field${i}`, type: "string" });
    data.records = Array.from({ length: 400 }, (_, i) => ({
      id: i + 1,
      message: `レコード${i + 1}`,
      ...Object.fromEntries(
        Array.from({ length: 60 }, (_, n) => [`field${n}`, `value-${i}-${n}`]),
      ),
    }));
    await fs.writeFile(file, stringify(data));
    await fs.mkdir(path.join(root, "sources/many"));
    for (let i = 0; i < 600; i++)
      await fs.writeFile(
        path.join(root, `sources/many/type-${i}.yaml`),
        `kind: type\nname: Extra${i}\ncustom:\n  fields: []\n`,
      );
  }
  if (info.title.startsWith("folder namespaces"))
    await fs.mkdir(path.join(root, "sources/Battle/Tutorial/Enemy"), {recursive: true});
  if (info.title.startsWith("hierarchy")) {
    await fs.mkdir(
      path.join(
        root,
        "sources/types/outer/inner/deep-folder-with-a-very-long-name",
      ),
      { recursive: true },
    );
  }
  if (info.title.startsWith("hierarchy guides")) {
    await fs.writeFile(
      path.join(root, "sources/types/outer/inner/deep-folder-with-a-very-long-name/leaf.yaml"),
      "kind: type\nname: Leaf\ncustom:\n  fields: []\n",
    );
    await fs.writeFile(
      path.join(root, "sources/types/outer/inner/z-last.yaml"),
      "kind: type\nname: Last\ncustom:\n  fields: []\n",
    );
    for (let i = 0; i < 65; i++)
      await fs.writeFile(
        path.join(root, `sources/types/z-virtual-${String(i).padStart(2, "0")}.yaml`),
        `kind: type\nname: Virtual${i}\ncustom:\n  fields: []\n`,
      );
  }
  if (info.title.startsWith("hierarchy drop reasons")) {
    for (const folder of ["incoming/clash-folder", "target/clash-folder"])
      await fs.mkdir(path.join(root, "sources/types", folder), { recursive: true });
    for (const [file, name] of [
      ["sources/types/target/rarity.yaml", "TargetRarity"],
      ["sources/types/target/other.yaml", "OtherType"],
      ["sources/rarity.yaml", "RootRarity"],
    ]) await fs.writeFile(path.join(root, file), `kind: type\nname: ${name}\ncustom:\n  fields: []\n`);
  }
  if (info.title.startsWith("diagnostic")) {
    const file = path.join(root, "sources/announcements/announcement.yaml");
    const data = parse(await fs.readFile(file, "utf8"));
    data.records[0].id = "broken";
    await fs.writeFile(file, stringify(data));
  }
  if (info.title.startsWith("マスター値の一覧")) {
    const fields = Array.from({length:36}, (_, i) => ({
      key:i+1, valueKey:i+1, name:"Limit"+(i+1), type:i === 0 ? "string" : "int"
    }));
    const record = Object.fromEntries(fields.map(f => [f.name, f.type === "string" ? "長いお知らせ".repeat(24) : f.key]));
    await fs.writeFile(path.join(root, "sources/Limits.yaml"), stringify({
      kind:"masterValue", table:"Limits", keyMode:"number", fields, records:[record]
    }));
    const file = path.join(root, "sources/announcements/announcement.yaml");
    const data = parse(await fs.readFile(file, "utf8"));
    data.records[0].message = {$masterValue:{definition:"Limits",key:1}};
    await fs.writeFile(file,stringify(data));
  }
  saveGate = undefined;
  service = new ProjectService();
  calls = [];
  selectedFolder = root;
  page = await browser.newPage({ viewport: { width: 1480, height: 960 } });
  await page.exposeFunction(
    "__native",
    async (method: string, payload: string) => {
      calls.push(method);
      if (method === "save") await saveGate;
      let args = decode<any[]>(payload);
      if (method === "initial")
        args = info.title.startsWith("welcome") ? [] : [path.join(root, "masterdata.toml")];
      if (method === "open") {
        if (selectedFolder === null) return encode(null);
        args = [path.join(selectedFolder, "masterdata.toml")];
      }
      if (method === "create") args = [args[0], root];
      if (method === "sample")
        args = [
          path.resolve("samples/Adventure"),
          path.join(root, ".user-data"),
        ];
      return encode(await service.request(method, args));
    },
  );
  await page.addInitScript(`(() => {
    const encode = ${encode.toString()};
    const decode = ${decode.toString()};
    const request = async (method, args = []) => decode(await window.__native(method, encode(args)));
    window.desktop = {
      initial: () => request("initial"), open: () => request("open"),
      create: name => request("create", [name]), sample: () => request("sample"),
      save: value => request("save", [value]), build: (...args) => request("build", args),
      publish: (...args) => request("publish", args), reveal: async () => {},
      dirty: () => {}, close: async () => {}, onCommand: callback => { window.__command = callback; return () => {}; },
    };
  })()`);
  if (info.title.startsWith("display functions virtual")) {
    await page.addInitScript(() => {
      const stats = { started: 0, firstResultMs: 0, requested: 0, inits: 0 };
      (window as any).__displayStats = stats;
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest: any[]) {
        if (message.type === "init" && message.input?.programs) {
          stats.inits++;
          stats.started = performance.now();
          this.addEventListener("message", e => {
            if (e.data.type === "rows" && !stats.firstResultMs) stats.firstResultMs = performance.now() - stats.started;
          });
        } else if (message.type === "rows" && Array.isArray(message.indices)) stats.requested += message.indices.length;
        return original.call(this, message, ...rest);
      };
    });
  }
  await page.goto("http://127.0.0.1:5173");
  if (info.title.startsWith("welcome")) {
    await expect(
      page.getByRole("button", { name: /プロジェクトを開く/ }),
    ).toBeVisible();
    return;
  }
  await expect(
    page.getByText("冒険の道具箱", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: info.title.startsWith("diagnostic") ? /1 件の問題/ : /0 件の問題/,
    }),
  ).toBeVisible();
});
test.afterEach(async () => {
  await page?.context().close();
  await fs.rm(root, { recursive: true, force: true });
});
async function saveAll() {
  await page.getByRole("button", { name: "保存方法", exact: true }).click();
  await page.getByRole("menuitem", { name: "すべて保存", exact: true }).click();
}
async function waitForDropdown() {
  await expect(page.locator(".ant-dropdown.ant-slide-up-leave")).toHaveCount(0);
  const menu = page.locator(".ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up-leave)");
  await expect(menu).toBeVisible();
  // rc-motion can start the popup's transform after Playwright's stability
  // check. Wait for its lifecycle before clicking a moving menu item.
  await expect(menu).not.toHaveClass(/ant-slide-up-(?:appear|enter)(?:-|\s|$)/);
}
async function expectScrollbarAtFooter() {
  await expect.poll(() => page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    // AntD uses a native scrolling body instead of the virtual list when empty.
    const bar = box(".ant-table-tbody-virtual-scrollbar-horizontal, .ant-table-body");
    const viewport = box(".grid-viewport");
    const footer = box(".grid-footer");
    if (!bar || !viewport || !footer) return Infinity;
    return Math.max(Math.abs(bar.bottom - viewport.bottom), Math.abs(viewport.bottom - footer.top));
  })).toBeLessThanOrEqual(2);
}
async function openNested(name: string) {
  await page.getByRole("button", { name, exact: true }).click();
  const panel = page.locator(".ant-drawer-content-wrapper");
  await expect(panel).toBeVisible();
  // rc-motion prepares the opening before a Web Animation exists. A finished-
  // animation promise alone returned early on Linux WebKit (CI trace 39083065919).
  await expect(panel).not.toHaveClass(
    /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
  );
}
async function selectSource(name: string) {
  const search = page.getByLabel("ファイルを検索");
  await search.fill(name);
  const target = page
    .locator(".tree-name")
    .filter({ hasText: new RegExp(`^${name}$`) });
  await expect(target).toBeVisible();
  await target.click();
  await search.fill("");
}
test("modern workbench visual comparison preserves editing across themes and panels", async () => {
  const capture = async (name: string) => {
    await page.mouse.move(500, 75);
    await page.screenshot({
      path: process.env.WORKBENCH_CAPTURE
        ? path.join(process.env.WORKBENCH_CAPTURE, `${name}.png`)
        : test.info().outputPath(`${name}.png`),
      animations: "disabled",
    });
  };
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const explorer = (await page.locator(".explorer").boundingBox())!;
    const editor = (await page.locator(".editor-surface").boundingBox())!;
    expect(editor.x - (explorer.x + explorer.width)).toBeGreaterThanOrEqual(6);
    expect(editor.x - (explorer.x + explorer.width)).toBeLessThanOrEqual(8);
    const firstRow = await page.locator(".data-grid .ant-table-row").first().boundingBox();
    expect(firstRow!.y).toBeLessThan(300);
    await capture(`normal-${theme}`);
    await page.getByRole("button", { name: /0 件の問題/ }).click();
    await expect(page.locator(".problems-clear")).toBeVisible();
    const panel = (await page.locator(".problems-panel").boundingBox())!;
    const content = (await page.locator(".editor-surface").boundingBox())!;
    expect(panel.y - (content.y + content.height)).toBeGreaterThanOrEqual(6);
    await capture(`problems-${theme}`);
    await page.getByRole("button", { name: "問題を閉じる" }).click();
    await expect(page.locator(".problems-panel")).toHaveCount(0);
  }
  await page.getByLabel("message 行1", { exact: true }).fill("表示を変えても保持するdraft");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  for (const name of [
    "announcement", "schema", "common", "quest", "rarity",
    "combat-stats", "effect", "item-code", "item-flags",
  ]) {
    await selectSource(name);
    await page.locator('.file-tab[aria-selected="true"]').dblclick();
  }
  await page.setViewportSize({ width: 1000, height: 680 });
  await page.getByRole("tab", { name: "announcement", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue("表示を変えても保持するdraft");
  await capture("narrow-many-tabs");
  await page.getByRole("button", { name: "エクスプローラーの表示切替" }).click();
  await expect(page.locator(".explorer-container")).toHaveCSS("width", "0px");
  await capture("narrow-hidden-explorer");
  await page.getByRole("button", { name: "エクスプローラーの表示切替" }).click();
  await page.setViewportSize({ width: 1480, height: 960 });
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const name of ["エディター設定", "プロジェクト設定"]) {
      await page.getByRole("button", { name, exact: true }).click();
      const drawer = page.getByRole("dialog", { name, exact: true });
      await expect(drawer).toBeVisible();
      await expect(drawer.locator("..")).not.toHaveClass(
        /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
      );
      await capture(`${name === "エディター設定" ? "editor" : "project"}-settings-${theme}`);
      await drawer.locator(".ant-drawer-close").click();
      await expect(drawer).toBeHidden();
    }
    await selectSource("common");
    await page.getByRole("button", { name: "stats 行1を開く", exact: true }).click();
    const nested = page.locator(".editor-content .ant-drawer-content-wrapper");
    await expect(nested).not.toHaveClass(
      /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
    );
    await capture(`nested-${theme}`);
    await nested.locator(".ant-drawer-close").click();
    await expect(nested).toBeHidden();
  }
  expect(calls.filter((c) => c === "save")).toHaveLength(0);
});
test("tab selection motion stays inside the active tab, keeps drafts and respects reduced motion", async () => {
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  await selectSource("rarity");
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  const announcement = page.getByRole("tab", { name: "announcement", exact: true });
  const animations = await announcement.evaluate(async (element) => {
    (element as HTMLElement).focus();
    (element as HTMLElement).click();
    await new Promise(requestAnimationFrame);
    const effects = element.getAnimations({ subtree: true }).filter(
      (animation) => (animation as CSSAnimation).animationName === "file-tab-activate",
    );
    (window as any).__selectionMotion = effects[0];
    return effects.map(animation => ({
      state: animation.playState,
      duration: animation.effect!.getTiming().duration,
    }));
  });
  expect(animations).toHaveLength(1);
  expect(animations[0].state).toBe("running");
  expect(Number(animations[0].duration)).toBeGreaterThanOrEqual(240);
  expect(Number(animations[0].duration)).toBeLessThanOrEqual(300);
  const intermediate = await announcement.evaluate(element => {
    const animation = (window as any).__selectionMotion as Animation;
    animation.pause();
    animation.currentTime = 120;
    const style = getComputedStyle(element, "::before");
    const result = { scale: new DOMMatrixReadOnly(style.transform).a, opacity: Number(style.opacity) };
    animation.play();
    return result;
  });
  expect(intermediate.scale).toBeGreaterThan(.25);
  expect(intermediate.scale).toBeLessThan(.95);
  expect(intermediate.opacity).toBeGreaterThan(.35);
  expect(intermediate.opacity).toBeLessThan(.95);
  const message = page.getByLabel("message 行1", { exact: true });
  await expect(message).toBeVisible();
  await message.fill("tab切替でも保持するdraft");
  await message.press("Tab");
  await announcement.click();
  expect(await announcement.evaluate(element => element.getAnimations({ subtree: true })
    .filter(animation => (animation as CSSAnimation).animationName === "file-tab-activate")
    .every(animation => animation === (window as any).__selectionMotion),
  )).toBe(true);
  await announcement.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await expect(announcement).toHaveAttribute("aria-selected", "true");
  await expect(message).toHaveValue("tab切替でも保持するdraft");
  const expectNoMotion = async () => {
    await announcement.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    expect(await announcement.evaluate(element => element.getAnimations({ subtree: true })
      .filter(animation => (animation as CSSAnimation).animationName === "file-tab-activate").length,
    )).toBe(0);
    await expect(message).toHaveValue("tab切替でも保持するdraft");
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expectNoMotion();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => (window as any).__command("editor-settings"));
  const settings = page.getByRole("dialog", { name: "エディター設定", exact: true });
  await settings.getByText("OFF", { exact: true }).click();
  await settings.locator(".ant-drawer-close").click();
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "true");
  await expectNoMotion();
  expect(calls.filter(call => call === "save")).toHaveLength(0);
});
test("Enum adds inline with focused name; Save keeps Undo and values persist", async () => {
  await selectSource("rarity");
  await page.getByRole("tab", { name: /ソース/ }).click();
  await expect(page.getByLabel("YAMLソース")).toHaveValue(
    await fs.readFile(path.join(root, "sources/types/rarity.yaml"), "utf8"),
  );
  await page.getByRole("tab", { name: "型の定義", exact: true }).click();
  await page.getByRole("button", { name: "候補を追加" }).click();
  const name = page.getByLabel("候補4の名前");
  await expect(name).toBeFocused();
  await name.fill("Legendary");
  await name.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  const saved = await fs.readFile(
    path.join(root, "sources/types/rarity.yaml"),
    "utf8",
  );
  expect(saved).toContain("Legendary");
  expect(saved).not.toContain("{");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(name).toHaveValue("Member1");
  await expect(
    page.getByRole("status", { name: "未保存の変更", exact: true }),
  ).toBeVisible();
});
test("Custom Type adds fields inline and uses the same modifiers", async () => {
  await selectSource("combat-stats");
  await page.getByRole("button", { name: "フィールドを追加" }).click();
  const name = page.getByLabel("項目5の名前");
  await expect(name).toBeFocused();
  await name.fill("luck");
  await name.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "配列", exact: true }),
  ).toHaveCount(5);
  await saveAll();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    await fs.readFile(path.join(root, "sources/items/common.yaml"), "utf8"),
  ).toContain("luck");
  await page.getByRole("button", { name: "項目1の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /複製/ }).click();
  await expect(page.getByLabel("項目2の名前", { exact: true })).toBeFocused();
  await expect(page.getByLabel("項目2の名前", { exact: true })).toHaveValue(
    "attackCopy1",
  );
  await saveAll();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  const copied = parse(
    await fs.readFile(path.join(root, "sources/items/common.yaml"), "utf8"),
  );
  expect(
    copied.records.every((r: any) => r.stats.attackCopy1 === r.stats.attack),
  ).toBe(true);
});
test("top-level and nested bool share controls; nested nullable can be cleared", async () => {
  await selectSource("common");
  const top = page.getByRole("switch", { name: "enabled 行1", exact: true });
  await expect(top).toBeChecked();
  await openNested("stats 行1を開く");
  const nested = page.getByRole("switch", { name: "enabled", exact: true });
  await expect(nested).toBeChecked();
  expect(await top.getAttribute("class")).toBe(
    await nested.getAttribute("class"),
  );
  await page
    .getByRole("button", { name: "criticalに値を作成", exact: true })
    .click();
  await expect(
    page.getByRole("switch", { name: "critical", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "criticalをnullにする", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "criticalに値を作成", exact: true }),
  ).toBeVisible();
});
test("nullable input bounds stay aligned across renderers, Undo and nested editing", async () => {
  await selectSource("common");
  async function bounds(frame: ReturnType<Page["locator"]>) {
    return frame.evaluate((element) => {
      const outer = element.getBoundingClientRect();
      const input = element
        .querySelector(".value-input > *")!
        .getBoundingClientRect();
      const action = element
        .querySelector(".nullable-slot")!
        .getBoundingClientRect();
      return {
        left: input.left - outer.left,
        width: input.width,
        action: action.left - outer.left,
      };
    });
  }
  function aligned(
    before: Awaited<ReturnType<typeof bounds>>,
    after: Awaited<ReturnType<typeof bounds>>,
  ) {
    for (const key of ["left", "width", "action"] as const)
      expect(Math.abs(before[key] - after[key]), key).toBeLessThan(1);
  }
  // All existing renderers go through the same frame. Compare the visible
  // renderer with its null button, rather than checking a particular CSS rule.
  for (const [name, column, row] of [
    ["code", 1, 1],
    ["rarity", 3, 1],
    ["price", 5, 1],
    ["stats", 6, 1],
    ["materials", 8, 1],
    ["note", 9, 2],
    ["tradable", 10, 1],
    ["tags", 11, 1],
    ["maxPower", 12, 2],
  ] as const) {
    const header = page.locator(".column-heading").filter({
      has: page.getByLabel(`列${column + 1}の名前`, { exact: true }),
    });
    const modifier = header.getByRole("button", {
      name: "nullを許可",
      exact: true,
    });
    if ((await modifier.getAttribute("aria-pressed")) !== "true")
      await modifier.click();
    const frame = page
      .locator(`[data-column-index="${column}"] .value-control`)
      .nth(row - 1);
    await frame.locator(".value-input > *").scrollIntoViewIfNeeded();
    const before = await bounds(frame);
    await page
      .getByRole("button", {
        name: `${name} 行${row}をnullにする`,
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("button", {
        name: `${name} 行${row}に値を作成`,
        exact: true,
      }),
    ).toBeVisible();
    aligned(before, await bounds(frame));
    if (name === "maxPower")
      await page.screenshot({
        path: test.info().outputPath("table-null-width.png"),
      });
    await page.getByRole("button", { name: "元に戻す", exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: `${name} 行${row}をnullにする`,
        exact: true,
      }),
    ).toBeVisible();
    aligned(before, await bounds(frame));
  }
  const switchWidth = (await page
    .getByRole("switch", {
      name: "tradable 行1",
      exact: true,
    })
    .boundingBox())!.width;
  await page.locator(".ant-table-tbody-virtual-holder").evaluate((element) => {
    element.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 900 - document.querySelector(".ant-table-header")!.scrollLeft,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect
    .poll(() =>
      page
        .locator(".ant-table-header")
        .evaluate((element) => element.scrollLeft),
    )
    .toBe(900);
  await openNested("stats 行1を開く");
  const nested = page
    .locator(".nested-field")
    .filter({
      has: page
        .locator(".nested-label strong")
        .filter({ hasText: /^critical$/ }),
    })
    .locator(".value-control");
  const before = await bounds(nested);
  expect(before.width).toBeGreaterThan(300);
  await page.screenshot({
    path: test.info().outputPath("nested-null-width.png"),
  });
  await page
    .getByRole("button", { name: "criticalに値を作成", exact: true })
    .click();
  aligned(before, await bounds(nested));
  expect(
    (await page
      .getByRole("switch", {
        name: "critical",
        exact: true,
      })
      .boundingBox())!.width,
  ).toBe(switchWidth);
  await page.screenshot({
    path: test.info().outputPath("nested-bool-width.png"),
  });
  await page
    .getByRole("button", { name: "criticalをnullにする", exact: true })
    .click();
  aligned(before, await bounds(nested));
});

test("type mismatch retains original value, does not block edits or Save, and can Undo", async () => {
  await selectSource("common");
  const select = page.locator(".column-type").nth(4).getByRole("combobox");
  await select.fill("int");
  await select.press("Enter");
  await expect(page.getByLabel("enabled 行1", { exact: true })).toHaveValue(
    "true",
  );
  await page.getByLabel("name 行1", { exact: true }).fill("不整合中も編集可能");
  await page.getByLabel("name 行1", { exact: true }).press("Enter");
  await saveAll();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    await fs.readFile(path.join(root, "sources/items/common.yaml"), "utf8"),
  ).toContain("enabled: true");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(
    page.getByRole("switch", { name: "enabled 行1", exact: true }),
  ).toBeChecked();
});
test("deep array navigation retains the whole breadcrumb and allows value repair", async () => {
  await selectSource("common");
  await openNested("effects 行1を開く");
  await page.getByRole("button", { name: "要素1を開く", exact: true }).click();
  await page.getByRole("button", { name: "statsを開く", exact: true }).click();
  await expect(page.locator(".nested-page:not([inert]) .breadcrumb-scroll")).toContainText("effects");
  await expect(page.locator(".nested-page:not([inert]) .breadcrumb-scroll")).toContainText("[0]");
  await expect(page.locator(".nested-page:not([inert]) .breadcrumb-scroll")).toContainText("stats");
  await expect(
    page.getByRole("switch", { name: "enabled", exact: true }),
  ).toBeVisible();
});
test("folder creation, rename and deletion are inline, reversible, and saved", async () => {
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいフォルダ/ }).click();
  const name = page.getByLabel("項目の名前");
  await name.fill("sandbox");
  await name.press("Enter");
  const folder = page.locator(".tree-name").filter({ hasText: /^sandbox$/ });
  await expect(folder).toBeVisible();
  await folder.click({ button: "right" });
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(folder).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(folder).toBeVisible();
  await saveAll();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    (
      await fs.stat(path.join(root, "sources/announcements/sandbox"))
    ).isDirectory(),
  ).toBe(true);
});
test("hierarchy inline folder creation keeps focus through expansion and commits on outside click", async () => {
  const name = page.getByRole("textbox", { name: "項目の名前", exact: true });
  const node = (path: string) => page.locator(`.tree-name[data-path="${path}"]`);
  const settleTree = () => expect.poll(() => page.locator(".tree-scroll").evaluate(
    node => node.getAnimations({ subtree: true }).filter(a => a.playState === "running").length,
  )).toBe(0);
  const createIn = async (folder: string, value: string) => {
    await expect(page.locator(".ant-tree-treenode-motion")).toHaveCount(0);
    await settleTree();
    await node(folder).click({ button: "right" });
    await page.getByRole("menuitem", { name: /新しいフォルダ/ }).click();
    await expect(name).toBeFocused();
    await page.keyboard.type(value);
    // A transient expansion row is replaced by the final virtual row. Focus
    // must belong to the editor after that replacement as well as before it.
    await expect(page.locator(".ant-tree-treenode-motion")).toHaveCount(0);
    await settleTree();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue(value);
    await page.getByLabel("ファイルを検索").click();
    await expect(name).toHaveCount(0);
    await expect(node(`${folder}/${value}`)).toBeVisible();
    await expect(page.getByLabel("ファイルを検索")).toBeFocused();
  };
  await node("types").click();
  await createIn("types/outer", "created-child");
  await createIn("types/outer/created-child", "created-grandchild");
  const grandchildPath = "types/outer/created-child/created-grandchild";
  const grandchild = node(grandchildPath);
  await grandchild.click({ button: "right" });
  await page.getByRole("menuitem", { name: /名前を変更/ }).click();
  await expect(name).toBeFocused();
  await name.fill("cancelled");
  await name.press("Escape");
  await expect(name).toHaveCount(0);
  await expect(grandchild).toBeVisible();
  await grandchild.click({ button: "right" });
  await page.getByRole("menuitem", { name: /新しいEnum/ }).click();
  await expect(name).toBeFocused();
  await page.keyboard.type("inside-enum");
  await settleTree();
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("inside-enum");
  // A non-focusable outside surface must commit too, not just another input.
  await page.locator(".explorer-heading > span").click();
  await expect(name).toHaveCount(0);
  const created = node(`${grandchildPath}/inside-enum.yaml`);
  await expect(created).toBeVisible();
  await created.click({ button: "right" });
  await page.getByRole("menuitem", { name: /名前を変更/ }).click();
  await expect(name).toBeFocused();
  await name.fill("renamed-enum");
  await page.getByLabel("ファイルを検索").click();
  await expect(name).toHaveCount(0);
  await expect(node(`${grandchildPath}/renamed-enum.yaml`)).toBeVisible();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(created).toBeVisible();
  await grandchild.click();
  await expect(created).toBeHidden();
  await grandchild.click();
  await expect(created).toBeVisible();
  await saveAll();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  expect((await fs.stat(path.join(root, "sources", grandchildPath))).isDirectory()).toBe(true);
  expect(await fs.readFile(path.join(root, "sources", grandchildPath, "inside-enum.yaml"), "utf8"))
    .toContain("kind: type");
  await page.screenshot({ path: test.info().outputPath("nested-folder-outside-commit.png") });
});
for (const kind of ["テーブル", "Enum", "Flags", "Custom Type", "Value Object", "フォルダ"]) {
  test(`explorer creation Escape cancels ${kind} before and after typing without saving a node`, async () => {
    const tabs = page.getByRole("tablist", { name: "開いているファイル" }).getByRole("tab");
    const tabCount = await tabs.count();
    const selected = page.locator(".ant-tree-treenode-selected .tree-name");
    const previousPath = await selected.getAttribute("data-path");
    for (const value of [undefined, "cancelled-creation"]) {
      await page.getByRole("button", { name: "新しい項目", exact: true }).click();
      await page.getByRole("menuitem", { name: new RegExp(`新しい${kind}$`) }).click();
      const name = page.getByLabel("項目の名前", { exact: true });
      await expect(name).toBeFocused();
      const provisionalPath = (await name.getAttribute("data-path"))!;
      if (value) await name.fill(value);
      await expect(tabs).toHaveCount(tabCount);
      for (const key of ["Enter", "Escape"]) {
        await name.dispatchEvent("keydown", { key, isComposing: true });
        await expect(name).toBeVisible();
      }
      if (kind === "フォルダ" && value)
        await page.screenshot({ path: test.info().outputPath("before-create-cancel.png") });
      await name.press("Escape");
      await expect(name).toHaveCount(0);
      if (kind === "フォルダ" && value)
        await page.screenshot({ path: test.info().outputPath("after-create-cancel.png") });
      // A later outside click must not commit the canceled editor via blur.
      await page.getByLabel("ファイルを検索").click();
      await expect(page.locator(`.tree-name[data-path="${provisionalPath}"]`)).toHaveCount(0);
      await expect(page.locator('.tree-name').filter({ hasText: "cancelled-creation" })).toHaveCount(0);
      await expect(tabs).toHaveCount(tabCount);
      await expect(selected).toHaveAttribute("data-path", previousPath!);
      await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();
      await saveAll();
      await expect(fs.stat(path.join(root, "sources", provisionalPath))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(fs.stat(path.join(root, "sources/announcements", `cancelled-creation${kind === "フォルダ" ? "" : ".yaml"}`))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });
}

test("explorer canceled creation preserves existing dirty edits and redo history", async () => {
  const message = page.getByLabel("message 行1", { exact: true });
  const original = await message.inputValue();
  await message.fill("keep-existing-draft");
  await message.press("Tab");
  const cancelFolder = async () => {
    await page.getByRole("button", { name: "新しい項目", exact: true }).click();
    await page.getByRole("menuitem", { name: /新しいフォルダ$/ }).click();
    await page.getByLabel("項目の名前", { exact: true }).press("Escape");
  };
  await cancelFolder();
  await expect(message).toHaveValue("keep-existing-draft");
  await expect(page.getByRole("status", { name: "未保存の変更", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(message).toHaveValue(original);
  await cancelFolder();
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expect(message).toHaveValue("keep-existing-draft");
  await expect(page.locator('.tree-name').filter({ hasText: /新しいフォルダ/ })).toHaveCount(0);
});

for (const kind of ["テーブル", "フォルダ"]) {
  test(`explorer provisional ${kind} recovers from invalid names and commits as one Undo`, async () => {
    const name = page.getByLabel("項目の名前", { exact: true });
    const begin = async () => {
      await page.getByRole("button", { name: "新しい項目", exact: true }).click();
      await page.getByRole("menuitem", { name: new RegExp(`新しい${kind}$`) }).click();
    };
    await begin();
    await name.fill("");
    await name.press("Enter");
    await expect(page.getByText("名前を入力してください。", { exact: true })).toBeVisible();
    await expect(name).toBeVisible();
    await name.fill(kind === "テーブル" ? "announcement" : "..");
    await name.press("Enter");
    await expect(page.getByText(kind === "テーブル" ? "同名の項目が存在します。" : "名前に使用できない文字があります。", { exact: true })).toBeVisible();
    await name.press("Escape");
    await expect(name).toHaveCount(0);
    await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();
    await begin();
    const initialPath = (await name.getAttribute("data-path"))!;
    await name.fill("confirmed-creation");
    await name.press("Enter");
    const finalPath = `announcements/confirmed-creation${kind === "フォルダ" ? "" : ".yaml"}`;
    const created = page.locator(`.tree-name[data-path="${finalPath}"]`);
    await expect(created).toBeVisible();
    await page.getByRole("button", { name: "元に戻す", exact: true }).click();
    await expect(created).toHaveCount(0);
    await expect(page.locator(`.tree-name[data-path="${initialPath}"]`)).toHaveCount(0);
    await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "やり直す", exact: true }).click();
    await expect(created).toBeVisible();
    await saveAll();
    await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
    expect((await fs.stat(path.join(root, "sources", finalPath))).isDirectory()).toBe(kind === "フォルダ");
    await created.click({ button: "right" });
    await page.getByRole("menuitem", { name: /名前を変更/ }).click();
    await name.fill("cancelled-rename");
    await name.press("Escape");
    await page.getByLabel("ファイルを検索").click();
    await expect(created).toBeVisible();
    await expect(page.locator('.tree-name').filter({ hasText: "cancelled-rename" })).toHaveCount(0);
  });
}

test("drag reorder retains visible rows and TSV paste is a single Undo", async () => {
  const handles = page.getByLabel("レコードを移動", { exact: true });
  await handles.first().dragTo(page.locator("[data-row-key]").nth(2));
  await expect(page.getByLabel("id 行3", { exact: true })).toHaveValue("1");
  await expect(page.locator("[data-row-key]")).toHaveCount(3);
  await page.getByLabel("id 行1", { exact: true }).click();
  await page.getByLabel("id 行1", { exact: true }).evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "42\t貼り付けた値");
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("42");
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "貼り付けた値",
  );
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("2");
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "開発環境のお知らせ",
  );
});
test("large folder toggles perform no discovery I/O; large table remains virtual with Problems open", async () => {
  const folder = page
    .locator(".tree-name")
    .filter({ hasText: /^many$/ })
    .locator('xpath=ancestor::*[@role="treeitem"]');
  calls.length = 0;
  await folder.locator(".ant-tree-switcher").click();
  await expect(
    page.locator(".tree-name").filter({ hasText: /^type-0$/ }),
  ).toBeVisible();
  await folder.locator(".ant-tree-switcher").click();
  await folder.locator(".ant-tree-switcher").click();
  expect(calls).toEqual([]);
  expect(await page.locator("[data-row-key]").count()).toBeLessThan(100);
  await page.getByRole("button", { name: /件の問題/ }).click();
  await expect(page.locator(".problems-panel")).toBeVisible();
  const viewport = page.locator(".grid-viewport");
  const panel = page.locator(".problems-panel");
  const vp = await viewport.boundingBox();
  const pp = await panel.boundingBox();
  expect(vp!.y + vp!.height).toBeLessThanOrEqual(pp!.y + 1);
  const scroller = page.locator(".ant-table-tbody-virtual-holder");
  const start = (await page
    .getByLabel("レコードを移動", { exact: true })
    .first()
    .boundingBox())!;
  const bounds = (await scroller.boundingBox())!;
  const originalRow = await page
    .getByLabel("レコードを移動", { exact: true })
    .first()
    .locator("xpath=ancestor::*[@data-row-key]")
    .getAttribute("data-row-key");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    start.x + start.width / 2,
    bounds.y + bounds.height - 5,
    { steps: 10 },
  );
  // Prove continued scrolling beyond the original viewport, not a fixed
  // pixels/second benchmark on a traced, software-rendered CI browser.
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop), {
      timeout: 15000,
    })
    .toBeGreaterThan(bounds.height + 100);
  await expect(page.locator(`[data-row-key="${originalRow}"]`)).toHaveCount(0);
  await expect(page.locator(".sort-ghost")).toBeVisible();
  await page.mouse.up();
  await expect(page.locator(".sort-ghost")).toHaveCount(0);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  const reordered = parse(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  );
  expect(
    reordered.records.findIndex((record: any) => record.id === 1),
  ).toBeGreaterThan(5);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.getByLabel("id 行1", { exact: true }).click();
  await page.getByLabel("id 行1", { exact: true }).press("Escape");
  await page.locator(".grid-editor").focus();
  await page.locator(".grid-editor").press("Control+End");
  await expect(page.getByLabel("id 行400", { exact: true })).toBeAttached();
});
test("paste extends records, preserves quoted TSV, and does not alter data from the search box", async () => {
  await page.getByLabel("id 行3", { exact: true }).click();
  await page.getByLabel("id 行3", { exact: true }).evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      '40\t"ひとつ\tの値"\n41\t次の行\n42\t最後の行',
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page.getByLabel("id 行5", { exact: true })).toHaveValue("42");
  await expect(page.getByLabel("message 行3", { exact: true })).toHaveValue(
    "ひとつ\tの値",
  );
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("id 行5", { exact: true })).toHaveCount(0);
  await page.getByLabel("表を検索", { exact: true }).evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "99\t検索への貼り付け");
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("1");
});

test("welcome opens the first project without a phantom unsaved-change prompt", async () => {
  await page.getByRole("button", { name: /プロジェクトを開く/ }).click();
  await expect(
    page.getByText("冒険の道具箱", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
});

test("welcome creates a project, adds a table, edits and saves default records", async () => {
  const created = path.join(root, "新規作業");
  await page.getByRole("button", { name: /新しく作る/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("新しいプロジェクト名").fill("新規作業");
  await page.getByRole("button", { name: "保存先を選択", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("新規作業", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: /テーブルを作成/ }).click();
  await page.getByRole("button", { name: /レコードを追加/ }).click();
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("0");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    await fs.readFile(path.join(created, "sources/new-table1.yaml"), "utf8"),
  ).toContain("id: 0");
});

test("column selection and duplication preserve values; search matches values rather than field names", async () => {
  const search = page.getByLabel("表を検索", { exact: true });
  await search.fill("message");
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveCount(0);
  await search.fill("");
  await page
    .getByRole("button", { name: "messageの操作", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /列を選択/ }).click();
  await expect(page.locator(".selected-cell")).toHaveCount(3);
  await page.locator(".grid-editor").press("Delete");
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "冒険へようこそ",
  );
  await page
    .getByRole("button", { name: "messageの操作", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /列を複製/ }).click();
  await expect(page.getByLabel("列3の名前", { exact: true })).toBeFocused();
  await expect(
    page.getByLabel("messageCopy1 行1", { exact: true }),
  ).toHaveValue("冒険へようこそ");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  const saved = parse(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  );
  expect(saved.records.every((r: any) => r.messageCopy1 === r.message)).toBe(
    true,
  );
  expect(new Set(saved.fields.map((f: any) => f.key)).size).toBe(3);
});

test("nested navigation mounts each target independently and returns to its array", async () => {
  await selectSource("common");
  await openNested("effects 行1を開く");
  await page.getByRole("button", { name: "要素1を開く", exact: true }).click();
  const parent = await page
    .getByRole("switch", { name: "enabled", exact: true })
    .elementHandle();
  await expect(
    page.getByRole("switch", { name: "enabled", exact: true }),
  ).toBeChecked();
  await page.getByRole("button", { name: "statsを開く", exact: true }).click();
  await expect(
    page.getByRole("switch", { name: "enabled", exact: true }),
  ).not.toBeChecked();
  expect(await parent!.evaluate((element) => !element.isConnected || !!element.closest<HTMLElement>(".nested-page")?.inert)).toBe(true);
  await expect.poll(() => parent!.evaluate((element) => element.isConnected)).toBe(false);
  expect(
    await page
      .getByRole("switch", { name: "enabled", exact: true })
      .evaluate((element) =>
        element
          .getAnimations({ subtree: true })
          .some((a) => a instanceof CSSTransition),
      ),
  ).toBe(false);
  await page
    .getByRole("button", { name: "一つ上の値へ戻る", exact: true })
    .click();
  await expect(
    page.getByRole("switch", { name: "enabled", exact: true }),
  ).toBeChecked();
  await page
    .locator(".nested-page:not([inert]) .breadcrumb-scroll")
    .getByRole("button", { name: "effects", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "要素1を開く", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "一つ上の値へ戻る", exact: true }),
  ).toBeDisabled();
});

test("diagnostic navigation is consumed once and does not erase subsequent search input", async () => {
  await page.getByRole("button", { name: /1 件の問題/ }).click();
  await page.locator(".problem-item").first().click();
  const search = page.getByLabel("表を検索", { exact: true });
  await search.fill("収穫祭");
  await expect(page.getByLabel("message 行3", { exact: true })).toBeVisible();
  await expect(search).toHaveValue("収穫祭");
  await page.getByRole("button", { name: "問題を閉じる", exact: true }).click();
  await expect(search).toHaveValue("収穫祭");
  await search.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await search.pressSequentially("test");
  await expect(search).toHaveValue("収穫祭test");
});

test("explorer menus match objects and folder titles toggle without disturbing the editor", async () => {
  const folder = page.locator(".tree-name").filter({ hasText: /^types$/ });
  await folder.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: /新しいEnum/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await folder.click();
  await expect(
    page.locator(".tree-name").filter({ hasText: /^rarity$/ }),
  ).toBeVisible();
  await folder.click();
  await expect(
    page.locator(".tree-name").filter({ hasText: /^rarity$/ }),
  ).toHaveCount(0);
  const file = page.locator(".tree-name").filter({ hasText: /^announcement$/ });
  await file.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: /名前を変更/ }),
  ).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /新しい/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("message 行1", { exact: true })).toBeVisible();
  await expect(page.getByText(/ファイル · メモリ上/)).toHaveCount(0);
  await page.getByRole("button", { name: /レコードを追加/ }).click();
  await expect(
    page.getByRole("status", { name: "未保存の変更", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".save-state")).toHaveText("");
  await page
    .getByRole("button", { name: "モーション: ON", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "モーション: OFF", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "モーション: OFF", exact: true })
    .click();
  await folder.click();
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいEnum/ }).click();
  await page.getByLabel("項目の名前", { exact: true }).press("Enter");
  await saveAll();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    await fs.readFile(path.join(root, "sources/types/NewType1.yaml"), "utf8"),
  ).toContain("kind: type");
});

test("horizontal viewport and column positions stay fixed through switch and nullable edits", async () => {
  await selectSource("common");
  const header = page.locator(".ant-table-header");
  await page.locator(".ant-table-tbody-virtual-holder").evaluate((element) => {
    element.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 650,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await header.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect
    .poll(() => header.evaluate((element) => element.scrollLeft))
    .toBe(650);
  const control = page.getByRole("switch", {
    name: "enabled 行1",
    exact: true,
  });
  await expect(control).toBeVisible();
  const anchor = page.getByLabel("列5の名前", { exact: true });
  await anchor.evaluate((element) => {
    const win = window as any;
    win.columnPositions = [];
    const sample = () => {
      win.columnPositions.push({
        left: element.getBoundingClientRect().left,
        scroll: document.querySelector(".ant-table-header")!.scrollLeft,
      });
      if (win.columnPositions.length < 30) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await control.click();
  await expect
    .poll(() => page.evaluate(() => (window as any).columnPositions.length))
    .toBe(30);
  const points = await page.evaluate(
    () => (window as any).columnPositions as { left: number; scroll: number }[],
  );
  expect(
    Math.max(...points.map((p) => p.left)) -
      Math.min(...points.map((p) => p.left)),
  ).toBeLessThan(2);
  expect(points.every((p) => Math.abs(p.scroll - 650) < 2)).toBe(true);
  await page.locator(".ant-table-tbody-virtual-holder").evaluate((element) => {
    element.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 1750 - document.querySelector(".ant-table-header")!.scrollLeft,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect
    .poll(() => header.evaluate((element) => element.scrollLeft))
    .toBe(1750);
  const clear = page.getByRole("button", {
    name: "note 行2をnullにする",
    exact: true,
  });
  await expect(clear).toBeVisible();
  await clear.click();
  await expect(
    page.getByRole("button", { name: "note 行2に値を作成", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => header.evaluate((element) => element.scrollLeft))
    .toBe(1750);
  await page
    .getByRole("button", { name: "note 行2に値を作成", exact: true })
    .click();
  await expect
    .poll(() => header.evaluate((element) => element.scrollLeft))
    .toBe(1750);
});

test("offscreen nested buttons and header focus keep body cells aligned with their columns", async () => {
  await selectSource("common");
  const aligned = async (column: number) => {
    await expect
      .poll(() =>
        page.evaluate((column) => {
          const header = document
            .querySelector(`[aria-label="列${column + 1}の名前"]`)!
            .closest("th")!;
          const cell = document.querySelector(
            `.data-cell[data-column-index="${column}"]`,
          )!;
          return Math.abs(
            header.getBoundingClientRect().left -
              cell.getBoundingClientRect().left,
          );
        }, column),
      )
      .toBeLessThan(2);
  };
  await openNested("effects 行1を開く");
  await aligned(7);
  await page.locator(".ant-drawer-close").click();
  await page.getByLabel("列13の名前", { exact: true }).focus();
  await aligned(12);
  await page.getByLabel("maxPower 行1", { exact: true }).focus();
  await aligned(12);
});

test("native pointer drag reorders nested array elements without losing their editors", async () => {
  await selectSource("common");
  await openNested("effects 行1を開く");
  await page.getByRole("button", { name: "要素を複製", exact: true }).click();
  await page.getByRole("button", { name: "要素1を開く", exact: true }).click();
  await page.getByLabel("name", { exact: true }).fill("FirstEffect");
  await page.getByLabel("name", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "一つ上の値へ戻る" }).click();
  await page
    .getByLabel("要素1を移動", { exact: true })
    .dragTo(page.getByLabel("要素2を移動", { exact: true }));
  await page.getByRole("button", { name: "要素2を開く", exact: true }).click();
  await expect(page.getByLabel("name", { exact: true })).toHaveValue(
    "FirstEffect",
  );
});

test("save scopes clear Explorer badges immediately and Escape deselects without closing the editor", async () => {
  await page.getByLabel("message 行1", { exact: true }).fill("保存する案内");
  await page.getByLabel("message 行1", { exact: true }).press("Enter");
  const announcement = page
    .locator(".tree-name")
    .filter({ hasText: /^announcement$/ });
  await expect(announcement.locator(".dirty-dot")).toHaveCount(1);
  await selectSource("rarity");
  await page.getByRole("button", { name: "候補を追加" }).click();
  const rarity = page.locator(".tree-name").filter({ hasText: /^rarity$/ });
  await expect(rarity.locator(".dirty-dot")).toHaveCount(1);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(rarity.locator(".dirty-dot")).toHaveCount(0);
  await expect(announcement.locator(".dirty-dot")).toHaveCount(1);
  expect(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  ).not.toContain("保存する案内");
  await rarity.click();
  await page.keyboard.press("Escape");
  await expect(
    page.locator(".tree-scroll .ant-tree-node-selected"),
  ).toHaveCount(0);
  await expect(page.getByLabel("候補4の名前", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).__command("save-all"));
  await expect(page.locator(".tree-scroll .dirty-dot")).toHaveCount(0);
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  ).toContain("保存する案内");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(rarity.locator(".dirty-dot")).toHaveCount(1);
});

test("Explorer truncates labels while preserving hierarchy and Flags None is fixed", async () => {
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいフォルダ/ }).click();
  const name = page.getByLabel("項目の名前", { exact: true });
  const long = "非常に長いフォルダ名を表示して階層と省略を確認する";
  await name.fill(long);
  await name.press("Enter");
  const node = page.locator(".tree-name").filter({ hasText: long });
  expect(await node.getAttribute("title")).toContain(long);
  expect(
    await node.locator(".tree-label").evaluate((element) => {
      const style = getComputedStyle(element);
      return (
        style.textOverflow === "ellipsis" &&
        element.scrollWidth > element.clientWidth
      );
    }),
  ).toBe(true);
  const row = node.locator(
    "xpath=ancestor::*[contains(@class,'ant-tree-treenode')][1]",
  );
  const arrow = (await row.locator(".ant-tree-switcher").boundingBox())!;
  const icon = (await row.locator(".ant-tree-iconEle").boundingBox())!;
  expect(icon.x - arrow.x - arrow.width).toBeLessThan(8);
  expect((await row.boundingBox())!.height).toBeLessThanOrEqual(29);
  await expect(page.getByRole("menu")).toBeHidden();
  await page.screenshot({
    path: test.info().outputPath("explorer-density.png"),
  });
  await selectSource("item-flags");
  await expect(page.getByLabel("候補1の名前", { exact: true })).toBeDisabled();
  await expect(page.getByLabel("候補1の値", { exact: true })).toBeDisabled();
  await expect(page.getByLabel("候補1の値", { exact: true })).toHaveValue("0");
  await page.getByRole("button", { name: "候補1の操作", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /削除/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

async function pointerPreview(
  from: ReturnType<Page["locator"]>,
  to: ReturnType<Page["locator"]>,
) {
  const a = (await from.boundingBox())!,
    b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await expect(
    page.locator(".sort-dragging, .sort-ghost").first(),
  ).toBeVisible();
}

test("structural motion previews pointer reorder, cancels safely and commits one Undo", async () => {
  await page.evaluate(() => {
    (window as any).__motions = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (
        (this as HTMLElement).dataset.rowKey ||
        (this as HTMLElement).dataset.motionKey
      )
        (window as any).__motions.push({
          key:
            (this as HTMLElement).dataset.rowKey ||
            (this as HTMLElement).dataset.motionKey,
          frames,
          options,
        });
      return animate.call(this, frames, options);
    };
  });
  await page.getByRole("button", { name: /レコードを追加/ }).click();
  expect(
    await page.evaluate(() =>
      (window as any).__motions.some((m: any) => m.frames[0].opacity === 0),
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() =>
      (window as any).__motions
        .filter((m: any) => m.frames[0].opacity === 0)
        .every((m: any) => m.options.duration === 280),
    ),
  ).toBe(true);
  await expect(page.getByLabel("id 行4", { exact: true })).toBeFocused();
  await pointerPreview(
    page.getByLabel("レコードを移動", { exact: true }).first(),
    page.getByLabel("レコードを移動", { exact: true }).nth(2),
  );
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("1");
  await expect
    .poll(() =>
      page
        .locator('[data-sort-group="rows"]')
        .nth(1)
        .evaluate((e) =>
          parseFloat(getComputedStyle(e).translate.split(" ")[1]),
        ),
    )
    .toBeLessThan(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("1");
  await pointerPreview(
    page.getByLabel("レコードを移動", { exact: true }).first(),
    page.getByLabel("レコードを移動", { exact: true }).nth(2),
  );
  await page.screenshot({ path: test.info().outputPath("drag-preview.png") });
  await page.mouse.up();
  await expect(page.getByLabel("id 行3", { exact: true })).toHaveValue("1");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("1");
  await pointerPreview(
    page.getByLabel("列を移動", { exact: true }).first(),
    page.getByLabel("列を移動", { exact: true }).nth(1),
  );
  await expect(page.getByLabel("列1の名前", { exact: true })).toHaveValue("id");
  await page.mouse.up();
  await expect(page.getByLabel("列1の名前", { exact: true })).toHaveValue(
    "message",
  );
  await selectSource("rarity");
  await page.getByRole("button", { name: "候補を追加" }).click();
  await pointerPreview(
    page.getByLabel("候補を移動", { exact: true }).first(),
    page.getByLabel("候補を移動", { exact: true }).nth(2),
  );
  await page.mouse.up();
  await expect(page.getByLabel("候補3の名前", { exact: true })).toHaveValue(
    "Common",
  );
  await page.getByRole("button", { name: "候補3の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /上へ/ }).click();
  await expect(page.getByLabel("候補2の名前", { exact: true })).toHaveValue(
    "Common",
  );
  await selectSource("combat-stats");
  await page.getByRole("button", { name: "フィールドを追加" }).click();
  await page.getByLabel("項目1の名前", { exact: true }).fill("AttackEdited");
  await pointerPreview(
    page.getByLabel("項目を移動", { exact: true }).first(),
    page.getByLabel("項目を移動", { exact: true }).nth(2),
  );
  await page.mouse.up();
  await expect(page.getByLabel("項目3の名前", { exact: true })).toHaveValue(
    "AttackEdited",
  );
  const motions = await page.evaluate(() => (window as any).__motions.length);
  await page
    .getByRole("button", { name: "モーション: ON", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "モーション: OFF", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "フィールドを追加" }).click();
  expect(await page.evaluate(() => (window as any).__motions.length)).toBe(
    motions,
  );
});

test("generation results reopen without repeating Build or Publish", async () => {
  await page.getByRole("button", { name: "Build" }).click();
  await expect(
    page.getByText("成果物を生成しました", { exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Publishする" }).click();
  await page.getByRole("button", { name: "配置する", exact: true }).click();
  await expect(
    page.getByText("Publish完了 · rev.0 · プロファイル未選択", { exact: true }),
  ).toBeVisible();
  const count = calls.filter((c) => c === "build" || c === "publish").length;
  const drawer = page
    .locator(".ant-drawer")
    .filter({ hasText: "Build / Publish" });
  await drawer.locator(".ant-drawer-close").click();
  await page.getByRole("button", { name: "ビルドの操作", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "実行結果を表示", exact: true })
    .click();
  await expect(
    page.getByText("成果物を生成しました", { exact: true }),
  ).toBeVisible();
  await drawer.locator(".ant-drawer-close").click();
  await page.evaluate(() => (window as any).__command("build-results"));
  await expect(
    page.getByText("成果物を生成しました", { exact: true }),
  ).toBeVisible();
  expect(calls.filter((c) => c === "build" || c === "publish").length).toBe(
    count,
  );
});

test("save-and-continue waits for an in-flight file save, then saves newer drafts too", async () => {
  let release!: () => void;
  saveGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.getByLabel("message 行1", { exact: true }).fill("最初の保存");
  await page.getByLabel("message 行1", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await selectSource("rarity");
  await page.getByRole("button", { name: "候補を追加" }).click();
  await page.evaluate(() => {
    (window as any).__closed = false;
    window.desktop.close = async () => {
      (window as any).__closed = true;
    };
    (window as any).__command("close");
  });
  // Like Drawer preparation, Modal's paused scale(.2) can look stable for two
  // frames before its entry starts. A click there can miss the moving button.
  await expect(
    page.getByRole("dialog", { name: "変更内容を保存しますか？", exact: true }),
  ).not.toHaveClass(/ant-zoom-(?:appear|enter)(?:-|\s|$)/);
  await page.getByRole("dialog", { name: "変更内容を保存しますか？" })
    .getByRole("button", { name: "保存", exact: true })
    .click();
  expect(await page.evaluate(() => (window as any).__closed)).toBe(false);
  release();
  await expect
    .poll(() => page.evaluate(() => (window as any).__closed))
    .toBe(true);
  expect(
    await fs.readFile(path.join(root, "sources/types/rarity.yaml"), "utf8"),
  ).toContain("Member1");
  expect(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  ).toContain("最初の保存");
  expect(calls.filter((c) => c === "save")).toHaveLength(2);
});

test("current-file shortcut does nothing after the displayed file is deleted; Save All persists deletion", async () => {
  const file = page.locator(".tree-name").filter({ hasText: /^announcement$/ });
  await expect(file).toBeVisible();
  await expect(
    page.locator(".tree-scroll .ant-tree-treenode-motion"),
  ).toHaveCount(0);
  await file.click({ button: "right" });
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  const count = await page.evaluate(() => {
    (window as any).__saveCalls = 0;
    const save = window.desktop.save;
    window.desktop.save = (request) => {
      (window as any).__saveCalls++;
      return save(request);
    };
    (window as any).__command("save");
    return (window as any).__saveCalls;
  });
  expect(count).toBe(0);
  expect(
    await fs.stat(path.join(root, "sources/announcements/announcement.yaml")),
  ).toBeTruthy();
  await page.evaluate(() => (window as any).__command("save-all"));
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  await expect(
    fs.stat(path.join(root, "sources/announcements/announcement.yaml")),
  ).rejects.toThrow();
});

async function closeFile() {
  await page.evaluate(() => (window as any).__command("close-file"));
}
async function closePrompt() {
  const dialog = page.getByRole("dialog", {
    name: "ファイルの変更を保存しますか？",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toHaveClass(/ant-zoom-(?:appear|enter)(?:-|\s|$)/);
  return dialog;
}
test("preview tabs replace clean previews, double click pins and editing before navigation auto-pins", async () => {
  const tabs = page.getByRole("tablist", { name: "開いているファイル" });
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await expect(page.locator(".preview-tab .file-tab-name")).toHaveCSS(
    "font-style",
    "italic",
  );
  await selectSource("rarity");
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await tabs.getByRole("tab").dblclick();
  await expect(page.locator(".preview-tab")).toHaveCount(0);
  await selectSource("combat-stats");
  await selectSource("announcement");
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  await page.getByLabel("message 行1", { exact: true }).fill("入力途中も保持");
  await selectSource("combat-stats");
  await expect(tabs.getByRole("tab")).toHaveCount(3);
  await tabs.getByRole("tab", { name: /^announcement/ }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "入力途中も保持",
  );
  const search = page.getByLabel("ファイルを検索");
  await search.fill("rarity");
  await page
    .locator(".tree-name")
    .filter({ hasText: /^rarity$/ })
    .dblclick();
  await search.fill("");
  await expect(tabs.getByRole("tab", { name: /^rarity/ })).not.toHaveClass(
    /preview-tab/,
  );
});

test("file close cancels, saves only that file, discards with Undo and keeps the last window open", async () => {
  await page.getByLabel("message 行1", { exact: true }).fill("保存対象");
  await selectSource("rarity");
  await page.getByRole("button", { name: "候補を追加" }).click();
  await closeFile();
  let dialog = await closePrompt();
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(page.getByLabel("候補4の名前")).toBeVisible();
  await closeFile();
  dialog = await closePrompt();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("tab", { name: /^rarity/ })).toHaveCount(0);
  expect(
    await fs.readFile(path.join(root, "sources/types/rarity.yaml"), "utf8"),
  ).toContain("Member1");
  expect(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  ).not.toContain("保存対象");
  await closeFile();
  dialog = await closePrompt();
  await dialog.getByRole("button", { name: "保存しない", exact: true }).click();
  await expect(page.locator(".file-tab")).toHaveCount(0);
  await expect(page.locator(".workspace")).toBeVisible();
  await page.evaluate(() => (window as any).__command("undo"));
  await selectSource("announcement");
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "保存対象",
  );
});

test("file close save conflict retains the tab and drafts", async () => {
  await page.getByLabel("message 行1", { exact: true }).fill("失わない入力");
  const file = path.join(root, "sources/announcements/announcement.yaml");
  await fs.appendFile(file, "\n# external edit\n");
  await closeFile();
  const dialog = await closePrompt();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/外部/).first()).toBeVisible();
  await expect(page.locator(".file-tab")).toHaveCount(1);
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "失わない入力",
  );
  expect(await fs.readFile(file, "utf8")).toContain("# external edit");
});

test("editor preferences preserve drafts, follow system theme and restore Explorer state", async () => {
  await page.getByLabel("message 行1", { exact: true }).fill("設定中のdraft");
  await page
    .getByRole("button", { name: "エクスプローラーの表示切替" })
    .click();
  await expect(page.locator(".explorer-container")).toHaveClass(
    /explorer-collapsed/,
  );
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "設定中のdraft",
  );
  await page.evaluate(() => (window as any).__command("explorer"));
  await expect(page.getByLabel("ファイルを検索")).toBeVisible();
  await page
    .getByRole("button", { name: "エディター設定", exact: true })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "エディター設定",
    exact: true,
  });
  await expect(page.locator(".ant-drawer-content-wrapper")).not.toHaveClass(
    /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
  );
  await drawer.getByText("ダーク", { exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await drawer.getByText("複数行に折り返す", { exact: true }).click();
  await drawer.getByText("システム", { exact: true }).click();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "設定中のdraft",
  );
  expect(calls.filter((c) => c === "initial")).toHaveLength(1);
  expect(calls.filter((c) => c === "save")).toHaveLength(0);
  await page.reload();
  await expect(page.locator(".file-tabs")).toHaveClass(/wrap-tabs/);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("compact layout keeps commands and wrapped tabs reachable at minimum width in both themes", async () => {
  await page.setViewportSize({ width: 1000, height: 680 });
  const firstRow = await page
    .locator(".data-grid .ant-table-row")
    .first()
    .boundingBox();
  expect(firstRow!.y).toBeLessThan(300);
  for (const name of [
    "announcement",
    "schema",
    "common",
    "quest",
    "rarity",
    "combat-stats",
    "effect",
    "item-code",
    "item-flags",
  ]) {
    await selectSource(name);
    await page.locator('.file-tab[aria-selected="true"]').dblclick();
  }
  await expect(page.locator(".file-tab")).toHaveCount(9);
  const rowHeight = (await page.locator(".file-tabs").boundingBox())!.height;
  await page.evaluate(() => (window as any).__command("editor-settings"));
  const drawer = page.getByRole("dialog", {
    name: "エディター設定",
    exact: true,
  });
  await expect(page.locator(".ant-drawer-content-wrapper")).not.toHaveClass(
    /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
  );
  await drawer.getByText("複数行に折り返す", { exact: true }).click();
  await drawer.getByText("ダーク", { exact: true }).click();
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-content-wrapper:visible")).toHaveCount(
    0,
  );
  const wrapped = (await page.locator(".file-tabs").boundingBox())!.height;
  expect(wrapped).toBeGreaterThan(rowHeight + 20);
  const tabBoxes = await page.locator(".file-tab").evaluateAll((tabs) =>
    tabs.map((tab) => {
      const box = tab.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top };
    }),
  );
  expect(tabBoxes.every((box) => box.right <= 1001)).toBe(true);
  await page.locator('.file-tab[aria-selected="true"]').focus();
  await page.keyboard.press("Home");
  await expect(
    page.getByRole("tab", { name: "announcement", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const commands = await page
    .locator(".app-toolbar button, .app-toolbar .ant-select")
    .evaluateAll((items) =>
      items.map((item) => {
        const box = item.getBoundingClientRect();
        return { left: box.left, right: box.right };
      }),
    );
  expect(commands.every((box) => box.left >= 0 && box.right <= 1000)).toBe(
    true,
  );
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  await expect(page.locator(".ant-drawer-content-wrapper:visible")).toHaveCount(
    0,
  );
  await page.screenshot({ path: test.info().outputPath("compact-dark.png") });
  await page.evaluate(() => (window as any).__command("editor-settings"));
  await expect(page.locator(".ant-drawer-content-wrapper")).not.toHaveClass(
    /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
  );
  await drawer.getByText("ライト", { exact: true }).click();
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-content-wrapper:visible")).toHaveCount(
    0,
  );
  await page.screenshot({ path: test.info().outputPath("compact-light.png") });
});

test("new file close discards only the new draft and Undo can recover it", async () => {
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいEnum/ }).click();
  const nameInput = page.getByLabel("項目の名前", { exact: true });
  const name = await nameInput.inputValue();
  await nameInput.press("Enter");
  await expect(page.getByRole("tab", { name, exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await closeFile();
  const dialog = await closePrompt();
  await dialog.getByRole("button", { name: "保存しない", exact: true }).click();
  await expect(page.getByRole("tab", { name, exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).__command("undo"));
  await selectSource(name);
  await expect(page.getByRole("tab", { name, exact: true })).toBeVisible();
  expect(calls.filter((c) => c === "save")).toHaveLength(0);
});

test("file save-and-close keeps newer edits made during save and waits for earlier saves", async () => {
  let release!: () => void;
  saveGate = new Promise((resolve) => {
    release = resolve;
  });
  await page.getByLabel("message 行1", { exact: true }).fill("保存開始時点");
  await closeFile();
  const dialog = await closePrompt();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c === "save").length).toBe(1);
  // Native Undo is still available while the save request is pending.
  await page.evaluate(() => (window as any).__command("undo"));
  release();
  await expect(
    page.getByText(
      "保存中に変更が追加されました。変更を確認して再度保存してください。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.locator(".file-tab")).toHaveCount(1);
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "冒険へようこそ",
  );
  expect(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  ).toContain("保存開始時点");
  saveGate = new Promise((resolve) => {
    release = resolve;
  });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c === "save").length).toBe(2);
  await closeFile();
  await expect(page.locator(".file-tab")).toHaveCount(1);
  await selectSource("rarity");
  release();
  await expect(
    page.getByRole("tab", { name: "announcement", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "rarity", exact: true }),
  ).toBeVisible();
});

test("discard restores a saved file even if Undo removed it while close confirmation was open", async () => {
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいEnum/ }).click();
  const nameInput = page.getByLabel("項目の名前", { exact: true });
  const name = await nameInput.inputValue();
  await nameInput.press("Enter");
  await expect(page.getByRole("tab", { name, exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "候補を追加" }).click();
  await closeFile();
  const dialog = await closePrompt();
  await page.evaluate(() => {
    (window as any).__command("undo");
    (window as any).__command("undo");
  });
  await expect(page.locator(".file-tab")).toHaveCount(0);
  await expect(dialog.getByText(new RegExp(name))).toBeVisible();
  await dialog.getByRole("button", { name: "保存しない", exact: true }).click();
  await selectSource(name);
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
});

test("hierarchy aligns each child arrow with its parent icon and source kinds have coherent icons", async () => {
  await page.getByLabel("ファイルを検索").fill("deep-folder");
  const node = (title: string) =>
    page
      .locator(`.tree-name[title="${title}"]`)
      .locator("xpath=ancestor::*[contains(@class,'ant-tree-treenode')][1]");
  for (const [parent, child] of [
    ["types", "types/outer"],
    ["types/outer", "types/outer/inner"],
    [
      "types/outer/inner",
      "types/outer/inner/deep-folder-with-a-very-long-name",
    ],
  ]) {
    const icon = (await node(parent)
      .locator(".ant-tree-iconEle")
      .boundingBox())!;
    const arrow = (await node(child)
      .locator(".ant-tree-switcher")
      .boundingBox())!;
    expect(
      Math.abs(icon.x + icon.width / 2 - arrow.x - arrow.width / 2),
    ).toBeLessThan(1);
  }
  // A shifted guide must shrink within its row: even 4px of overflow can
  // make focus scroll the holder and dismiss an open context menu.
  expect(await page.locator(".ant-tree-list-holder").evaluate(element =>
    element.scrollWidth - element.clientWidth,
  )).toBe(0);
  await page.screenshot({
    path: test.info().outputPath("hierarchy-centers.png"),
  });
  const kindColors = new Set<string>();
  for (const [name, kind, label] of [
    ["announcement", "table", "テーブル"],
    ["common", "data", "データ"],
    ["rarity", "enum", "Enum（単一選択）"],
    ["item-flags", "flags", "Flags（複数選択）"],
    ["combat-stats", "custom", "Custom Type（構造）"],
    ["item-code", "valueObject", "Value Object（値の包み）"],
  ]) {
    await selectSource(name);
    const icon = page.locator('.file-tab[aria-selected="true"] .source-icon');
    await expect(icon).toHaveAttribute("data-source-kind", kind);
    kindColors.add(await icon.evaluate((el) => getComputedStyle(el).color));
    await expect(icon).toHaveAccessibleName(label);
    await expect(
      page
        .locator(`.tree-name[title$="/${name}.yaml"]`)
        .locator("xpath=ancestor::*[contains(@class,'ant-tree-treenode')][1]")
        .locator(".source-icon"),
    ).toHaveAttribute("data-source-kind", kind);
  }
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  expect(kindColors.size).toBe(6);
  for (const kind of ["table", "enum", "flags", "custom", "valueObject"])
    await expect(
      page.getByRole("menu").locator(`[data-source-kind="${kind}"]`),
    ).toBeVisible();
  await expect(page.locator(".ant-dropdown:visible")).not.toHaveClass(
    /ant-slide-up-(?:appear|enter)(?:-|\s|$)/,
  );
  for (const kind of ["table", "enum", "flags", "custom", "valueObject"]) {
    const gap = await page
      .getByRole("menu")
      .locator(`[data-source-kind="${kind}"]`)
      .evaluate((icon) => {
        const item = icon.closest('[role="menuitem"]')!;
        const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode()))
          if (node.textContent?.includes("新しい")) {
            const range = document.createRange();
            range.selectNodeContents(node);
            return (
              range.getBoundingClientRect().left -
              icon.getBoundingClientRect().right
            );
          }
        return 0;
      });
    expect(gap).toBeGreaterThanOrEqual(7);
  }
  await page.screenshot({
    path: test.info().outputPath("source-kind-icons.png"),
  });
});

test("closing a pinned tab exits only that tab while edits and folder reveals do not replay additions", async () => {
  await page.evaluate(() => {
    (window as any).__motions = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const element = this as HTMLElement;
      if (element.dataset.motionKey || element.dataset.rowKey)
        (window as any).__motions.push({
          key: element.dataset.motionKey || element.dataset.rowKey,
          frames,
          options,
        });
      return animate.call(this, frames, options);
    };
  });
  for (const name of ["announcement", "rarity", "combat-stats"]) {
    await selectSource(name);
    await page.locator('.file-tab[aria-selected="true"]').dblclick();
  }
  await page.evaluate(() => ((window as any).__motions = []));
  await page
    .locator(".file-tab")
    .nth(1)
    .getByRole("button", { name: /閉じる/ })
    .click();
  await expect(page.locator(".file-tab-slot:not([inert])")).toHaveCount(2);
  await expect(page.locator(".file-tab-slot[inert]")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as any).__motions.filter(
        (m: any) => m.key.startsWith("tab-") && m.frames[0].translate,
      ),
    ),
  ).toHaveLength(0);
  await page.getByRole("button", { name: /フィールドを追加/ }).click();
  await expect(page.getByLabel("項目5の名前", { exact: true })).toBeFocused();
  await page.getByLabel("項目5の名前", { exact: true }).fill("newFieldEdited");
  await page.getByLabel("項目5の名前", { exact: true }).press("Enter");
  await page.evaluate(() => ((window as any).__motions = []));
  await page.getByLabel("項目1の名前", { exact: true }).fill("AttackEdited");
  await page.getByLabel("項目1の名前", { exact: true }).press("Enter");
  expect(
    await page.evaluate(() =>
      (window as any).__motions.filter((m: any) => m.frames[0].opacity === 0),
    ),
  ).toHaveLength(0);
  await selectSource("rarity");
  await page.getByRole("button", { name: /候補を追加/ }).click();
  await expect(page.getByLabel("候補4の名前", { exact: true })).toBeFocused();
  await page.getByLabel("候補4の名前", { exact: true }).fill("NewRarity");
  await page.getByLabel("候補4の名前", { exact: true }).press("Enter");
  await selectSource("item-flags");
  await page.getByRole("button", { name: /候補を追加/ }).click();
  await expect(page.getByLabel("候補5の名前", { exact: true })).toBeFocused();
  await page.getByLabel("候補5の名前", { exact: true }).fill("NewFlag");
  await page.getByLabel("候補5の名前", { exact: true }).press("Enter");
  await page.evaluate(() => ((window as any).__motions = []));
  await page.getByLabel("ファイルを検索").fill("types");
  await page.getByLabel("ファイルを検索").fill("");
  expect(
    await page.evaluate(() =>
      (window as any).__motions.filter(
        (m: any) => m.key.startsWith("node-") && m.frames[0].opacity === 0,
      ),
    ),
  ).toHaveLength(0);
});

test("large additions reveal a virtual new record and a new column without delaying input", async () => {
  await page.evaluate(() => {
    (window as any).__motions = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const element = this as HTMLElement;
      if (element.dataset.motionKey || element.dataset.rowKey)
        (window as any).__motions.push({
          key: element.dataset.motionKey || element.dataset.rowKey,
          frames,
          options,
        });
      return animate.call(this, frames, options);
    };
  });
  // Hold animation-frame delivery after Add, as if a busy main thread delayed
  // the virtual row's first paint. Feedback must survive; later user input ends it.
  await page.evaluate(() => {
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const queued = new Map<
      number,
      { frame: number; timer?: ReturnType<typeof setTimeout> }
    >();
    let resumeAt = 0;
    const arm = (event: Event) => {
      if (
        !(event.target as HTMLElement)
          .closest("button")
          ?.textContent?.includes("レコードを追加")
      )
        return;
      resumeAt = performance.now() + 1800;
      document.removeEventListener("click", arm, true);
    };
    document.addEventListener("click", arm, true);
    window.requestAnimationFrame = (callback) => {
      let id = 0;
      id = request((time) => {
        const remaining = resumeAt - performance.now();
        if (remaining > 0) {
          const entry = {
            frame: id,
            timer: setTimeout(() => {
              entry.frame = request((next) => {
                queued.delete(id);
                callback(next);
              });
            }, remaining),
          };
          queued.set(id, entry);
        } else {
          queued.delete(id);
          callback(time);
        }
      });
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      const entry = queued.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        cancel(entry.frame);
        queued.delete(id);
      } else cancel(id);
    };
  });
  await page
    .locator(".ant-table-header")
    .evaluate((element) => (element.scrollLeft = 800));
  await page
    .getByRole("textbox", { name: "表を検索", exact: true })
    .fill("レコード1");
  await page.getByRole("button", { name: /レコードを追加/ }).click();
  const added = page.getByLabel("id 行401", { exact: true });
  await expect(added).toBeFocused();
  await expect(
    page.getByRole("textbox", { name: "表を検索", exact: true }),
  ).toHaveValue("");
  await expect(added).toHaveValue("0");
  const rowKey = await added
    .locator("xpath=ancestor::*[@data-row-key][1]")
    .getAttribute("data-row-key");
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          (window as any).__motions.some(
            (m: any) =>
              m.key === key &&
              m.frames[0].opacity === 0 &&
              m.options.duration === 280,
          ),
        rowKey,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page
        .locator(".ant-table-header")
        .evaluate((element) => element.scrollLeft),
    )
    .toBe(0);
  await added.fill("9001");
  await added.press("Enter");
  await expect(added).toHaveValue("9001");
  await page.getByRole("button", { name: /列を追加/ }).click();
  const column = page.getByLabel("列63の名前", { exact: true });
  await expect(column).toBeFocused();
  await column.fill("lastField");
  await column.press("Enter");
  await expect(column).toHaveValue("lastField");
  const columnKey = await column
    .locator("xpath=ancestor::*[@data-motion-key][1]")
    .getAttribute("data-motion-key");
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          (window as any).__motions.some(
            (m: any) =>
              m.key === key &&
              m.frames[0].opacity === 0 &&
              m.options.duration === 280,
          ),
        columnKey,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: test.info().outputPath("virtual-additions.png"),
  });
});

test("Build profile starts unselected, can be cleared, and Publish menu only opens the review panel", async () => {
  const profile = page.getByRole("combobox", {
    name: "出力プロファイル",
    exact: true,
  });
  await expect(page.locator(".profile-select")).toContainText(
    "プロファイルを選択",
  );
  await profile.click();
  await expect(
    page.getByRole("option", { name: "すべてのデータ", exact: true }),
  ).toHaveCount(0);
  await page.locator('.ant-select-item-option[title="production"]').click();
  await page.getByRole("button", { name: "ビルドの操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "Publish…", exact: true }).click();
  const drawer = page
    .locator(".ant-drawer")
    .filter({ hasText: "Build / Publish" });
  await expect(drawer.getByText("production", { exact: true })).toBeVisible();
  expect(calls.filter((c) => c === "build" || c === "publish")).toHaveLength(0);
  await drawer.locator(".ant-drawer-close").click();
  await page.locator(".profile-select .ant-select-clear").click();
  await expect(page.locator(".profile-select")).toContainText(
    "プロファイルを選択",
  );
  await page.getByRole("button", { name: "ビルドの操作", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "実行結果を表示", exact: true })
    .click();
  await expect(
    drawer.getByText("プロファイル未選択", { exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByText("タグの絞り込みなし", { exact: true }),
  ).toBeVisible();
  expect(calls.filter((c) => c === "build" || c === "publish")).toHaveLength(0);
  await expect(drawer.locator(".ant-drawer-content-wrapper")).not.toHaveClass(
    /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
  );
  await expect(page.locator(".ant-dropdown:visible")).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath("build-panel-unselected.png"),
  });
  await drawer.locator(".ant-drawer-close").click();
  await profile.click();
  await page.locator('.ant-select-item-option[title="production"]').click();
  await page
    .getByRole("button", { name: "プロジェクト設定", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "プロジェクト設定",
    exact: true,
  });
  await page
    .getByRole("button", { name: "productionを削除", exact: true })
    .click();
  await settings.locator(".ant-drawer-close").click();
  await expect(page.locator(".profile-select")).toContainText(
    "プロファイルを選択",
  );
});

test("Build commands coalesce while busy, preserve editing, and release the guard after failure", async () => {
  await page.evaluate(() => {
    const state = window as any;
    state.__outputCalls = [];
    const gate = new Promise<void>(
      (resolve) => (state.__releaseBuild = resolve),
    );
    window.desktop.build = async (_token, _snapshot, profile, revision) => {
      state.__outputCalls.push({ profile, revision });
      if (state.__rejectBuild) throw new Error("試験用のBuild失敗");
      await gate;
      return {
        directory: "test",
        revision,
        profile,
        tables: 3,
        records: 7,
        log: "",
        files: [],
        hashes: {},
      };
    };
    state.__command("build");
    state.__command("build");
  });
  expect(await page.evaluate(() => (window as any).__outputCalls)).toEqual([
    { profile: "", revision: 0 },
  ]);
  const drawer = page
    .locator(".ant-drawer")
    .filter({ hasText: "Build / Publish" });
  await drawer.locator(".ant-drawer-close").click();
  await page.getByLabel("message 行1", { exact: true }).fill("Build中も編集");
  await page.getByLabel("message 行1", { exact: true }).press("Enter");
  await page.evaluate(() => (window as any).__releaseBuild());
  await expect(
    page.locator(".build-controls").getByRole("button", { name: /Build/ }),
  ).not.toHaveClass(/ant-btn-loading/);
  await page.getByRole("button", { name: "ビルドの操作", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "実行結果を表示", exact: true })
    .click();
  await expect(
    drawer.getByText("Build後に編集内容または出力条件が変わっています", {
      exact: true,
    }),
  ).toBeVisible();
  await page.evaluate(() => ((window as any).__rejectBuild = true));
  await page.getByRole("button", { name: "Buildする" }).click();
  await expect(
    drawer.getByText("試験用のBuild失敗", { exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByText("成果物を生成しました", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => ((window as any).__rejectBuild = false));
  await page.getByRole("button", { name: "Buildする" }).click();
  await expect(
    drawer.getByText("試験用のBuild失敗", { exact: true }),
  ).toHaveCount(0);
  await expect(
    drawer.getByText("Build後に編集内容または出力条件が変わっています", {
      exact: true,
    }),
  ).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__outputCalls.length)).toBe(
    3,
  );
});

test("Explorer resize persists, supports keyboard, and creation reveals inside a closed filtered folder", async () => {
  const resize = page.getByRole("separator", { name: "エクスプローラーの幅" });
  const box = (await resize.boundingBox())!;
  await page.mouse.move(box.x, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 80, { steps: 8 });
  await page.mouse.up();
  await expect(resize).toHaveAttribute("aria-valuenow", "336");
  await resize.focus();
  await page.keyboard.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "180");
  await page.keyboard.press("ArrowRight");
  await expect(resize).toHaveAttribute("aria-valuenow", "196");
  await page.reload();
  await expect(resize).toHaveAttribute("aria-valuenow", "196");
  const search = page.getByLabel("ファイルを検索");
  await search.fill("types");
  const folder = page.locator('.tree-name[data-path="types"]');
  await folder.click({ button: "right" });
  await page.getByRole("menuitem", { name: /新しいフォルダ/ }).click();
  const name = page.getByLabel("項目の名前");
  await expect(search).toHaveValue("");
  await expect(name).toBeFocused();
  await expect(name).toBeInViewport();
  await name.fill("created-here");
  await name.press("Enter");
  await page.locator('.tree-name[data-path="types"]').click(); // collapse the parent
  await folder.click({ button: "right" });
  await page.getByRole("menuitem", { name: /新しいテーブル/ }).click();
  await expect(name).toBeFocused();
  await expect(name).toBeInViewport();
  await name.fill("new-inside");
  await name.press("Enter");
  await expect(
    page.locator('.tree-name[data-path="types/new-inside.yaml"]'),
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("explorer-created-and-resized.png"),
  });
});

test("folder body drop highlights and moves into the folder; Undo restores the original path", async () => {
  await selectSource("rarity");
  const from = page.locator('.tree-name[data-path="types/rarity.yaml"]');
  const target = page.locator('.tree-name[data-path="announcements"]');
  const data = await page.evaluateHandle(() => new DataTransfer());
  await from.dispatchEvent("dragstart", { dataTransfer: data });
  const box = (await target.boundingBox())!;
  await target.dispatchEvent("dragenter", {
    dataTransfer: data,
    clientX: box.x + 12,
    clientY: box.y + box.height / 2,
  });
  await target.dispatchEvent("dragover", {
    dataTransfer: data,
    clientX: box.x + 12,
    clientY: box.y + box.height / 2,
  });
  await expect(
    target.locator(
      'xpath=ancestor::*[contains(@class,"ant-tree-treenode")][1]',
    ),
  ).toHaveClass(/folder-drop-target/);
  await target.dispatchEvent("drop", {
    dataTransfer: data,
    clientX: box.x + 12,
    clientY: box.y + box.height / 2,
  });
  await expect(
    page.locator('.tree-name[data-path="announcements/rarity.yaml"]'),
  ).toBeVisible();
  await expect(page.locator(".folder-drop-target")).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(from).toBeVisible();
});

test("deleting collections removes editors immediately, shows inert exits, and Undo restores values", async () => {
  await page.evaluate(() => {
    (window as any).__exits = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if ((this as HTMLElement).classList.contains("edit-exit")) {
        (window as any).__exits.push({
          inert: (this as HTMLElement).inert,
          hidden: this.getAttribute("aria-hidden"),
          frames,
          options,
        });
      }
      return animate.call(this, frames, options);
    };
  });
  await selectSource("rarity");
  await page.getByRole("button", { name: "候補3の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(page.getByLabel("候補3の名前", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__exits)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        inert: true,
        hidden: "true",
        options: expect.objectContaining({ duration: 300 }),
      }),
    ]),
  );
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("候補3の名前", { exact: true })).toHaveValue(
    "Epic",
  );
  await expect(page.locator(".edit-exit")).toHaveCount(0);
  await selectSource("combat-stats");
  await page.getByRole("button", { name: "項目4の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(page.getByLabel("項目4の名前", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("項目4の名前", { exact: true })).toHaveValue(
    "critical",
  );
  await selectSource("announcement");
  await page.getByRole("button", { name: "行3の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(page.getByLabel("id 行3", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("id 行3", { exact: true })).toHaveValue("3");
  await expect(page.locator(".edit-exit")).toHaveCount(0);
});

test("deletion visibly collapses its space while the last-item Add control follows, without delaying Undo", async () => {
  await selectSource("rarity");
  const add = page.locator(".definition-add button");
  const before = (await add.boundingBox())!;
  const frame = page.locator('[data-motion-layout="definition-frame"]');
  await page.evaluate(() => {
    (window as any).__deletionAnimations = [];
    const animate = Element.prototype.animate;
    (window as any).__originalAnimate = animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (
        typeof options === "object" &&
        options.duration === 300 &&
        this.matches(
          ".edit-exit, [data-row-key], [data-motion-key], [data-motion-layout], .ant-tree-treenode",
        )
      ) {
        animation.pause();
        animation.currentTime = 0;
        (window as any).__deletionAnimations.push(animation);
      }
      return animation;
    };
  });
  await page.getByRole("button", { name: "候補3の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /削除/ }).click();
  const ghost = page.locator(".edit-exit");
  await expect(ghost).toHaveCount(1);
  await expect(page.getByLabel("候補3の名前", { exact: true })).toHaveCount(0);
  expect(Math.abs((await add.boundingBox())!.y - before.y)).toBeLessThan(2);
  expect(
    (await frame.boundingBox())!.y + (await frame.boundingBox())!.height,
  ).toBeGreaterThanOrEqual(before.y + before.height);
  const at = async (time: number) => {
    await page.evaluate((time) => {
      (window as any).__deletionAnimations.forEach((a: Animation) => {
        a.currentTime = time;
      });
    }, time);
    return {
      y: (await add.boundingBox())!.y,
      ...(await ghost.evaluate((el) => ({
        opacity: Number(getComputedStyle(el).opacity),
        clip: getComputedStyle(el).clipPath,
      }))),
    };
  };
  const early = await at(80);
  expect(early.opacity).toBeGreaterThan(0.65);
  expect(early.opacity).toBeLessThan(1);
  expect(early.clip).not.toBe("none");
  await page.screenshot({ path: test.info().outputPath("deletion-early.png") });
  const middle = await at(150);
  const late = await at(299);
  expect(before.y - middle.y).toBeGreaterThan(5);
  expect(middle.y - late.y).toBeGreaterThan(5);
  expect(early.y).toBeGreaterThan(middle.y);
  await at(150);
  await page.screenshot({
    path: test.info().outputPath("deletion-midpoint.png"),
  });
  // The visual exit is still held halfway; Undo never waits for it.
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("候補3の名前", { exact: true })).toHaveValue(
    "Epic",
  );
  await expect(ghost).toHaveCount(0);
});

test("deletion moves following fields, rows, columns, arrays and Explorer nodes; reduced motion is immediate", async () => {
  await page.evaluate(() => {
    (window as any).__deletionAnimations = [];
    const animate = Element.prototype.animate;
    (window as any).__originalAnimate = animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (
        typeof options === "object" &&
        options.duration === 300 &&
        this.matches(
          ".edit-exit, [data-row-key], [data-motion-key], [data-motion-layout], .ant-tree-treenode",
        )
      ) {
        animation.pause();
        animation.currentTime = 0;
        (window as any).__deletionAnimations.push(animation);
      }
      return animation;
    };
  });
  const seek = (time: number) =>
    page.evaluate((time) => {
      (window as any).__deletionAnimations.forEach((a: Animation) => {
        if (a.playState !== "idle") a.currentTime = time;
      });
    }, time);
  const check = async (
    selector: string,
    remove: () => Promise<void>,
    axis: "x" | "y" = "y",
  ) => {
    const following = page.locator(selector);
    const before = (await following.boundingBox())![axis];
    await page.evaluate(() => {
      (window as any).__deletionAnimations = [];
    });
    await remove();
    await expect(page.locator(".edit-exit").first()).toBeAttached();
    const start = (await following.boundingBox())![axis];
    expect(Math.abs(start - before)).toBeLessThan(2);
    await seek(80);
    expect(
      await page
        .locator(".edit-exit")
        .first()
        .evaluate((el) => Number(getComputedStyle(el).opacity)),
    ).toBeGreaterThan(0.65);
    await seek(150);
    const middle = (await following.boundingBox())![axis];
    await seek(299);
    const end = (await following.boundingBox())![axis];
    expect(before - middle).toBeGreaterThan(2);
    expect(middle - end).toBeGreaterThan(2);
    await page.getByRole("button", { name: "元に戻す", exact: true }).click();
    await expect(page.locator(".edit-exit")).toHaveCount(0);
    // Each next geometry assertion starts after Undo's real (unpaused) entry
    // and move feedback; menu/checkbox preparation must not change its baseline.
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter(
            (a) =>
              a.playState === "running" &&
              (a.effect as KeyframeEffect).target?.matches(
                "[data-row-key], [data-motion-key], [data-motion-layout], .ant-tree-treenode",
              ),
          )
          .map((a) => a.finished.catch(() => {})),
      ),
    );
  };
  await selectSource("combat-stats");
  const fieldKey = await page
    .getByLabel("項目3の名前", { exact: true })
    .locator("xpath=ancestor::*[@data-row-key][1]")
    .getAttribute("data-row-key");
  await check(`[data-row-key="${fieldKey}"]`, async () => {
    await page
      .getByRole("button", { name: "項目2の操作", exact: true })
      .click();
    await page.getByRole("menuitem", { name: /削除/ }).click();
  });
  await selectSource("announcement");
  const rowKey = await page
    .getByLabel("id 行2", { exact: true })
    .locator("xpath=ancestor::*[@data-row-key][1]")
    .getAttribute("data-row-key");
  await check(`[data-row-key="${rowKey}"]`, async () => {
    await page.getByRole("button", { name: "行1の操作", exact: true }).click();
    await page.getByRole("menuitem", { name: /削除/ }).click();
  });
  const lastRowKey = await page
    .getByLabel("id 行3", { exact: true })
    .locator("xpath=ancestor::*[@data-row-key][1]")
    .getAttribute("data-row-key");
  await check(`[data-row-key="${lastRowKey}"]`, async () => {
    const selection = page.locator(
      '.grid-editor [data-row-key] input[type="checkbox"]',
    );
    await selection.nth(0).check();
    await selection.nth(1).check();
    await page.locator(".grid-editor").press("Delete");
  });
  const columnKey = await page
    .getByLabel("列2の名前", { exact: true })
    .locator("xpath=ancestor::*[@data-motion-key][1]")
    .getAttribute("data-motion-key");
  await check(
    `[data-motion-key="${columnKey}"]`,
    async () => {
      await page.getByRole("button", { name: "idの操作", exact: true }).click();
      await page.getByRole("menuitem", { name: /列を削除/ }).click();
    },
    "x",
  );
  await selectSource("common");
  await openNested("materials 行1を開く");
  const arrayKey = await page
    .locator(".nested-page:not([inert]) .array-item")
    .nth(1)
    .getAttribute("data-motion-key");
  await check(`[data-motion-key="${arrayKey}"]`, async () => {
    await page
      .locator(".nested-page:not([inert]) .array-item")
      .first()
      .getByRole("button", { name: "要素を削除", exact: true })
      .click();
  });
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await selectSource("combat-stats");
  await check('.tree-name[data-path="types/effect.yaml"]', async () => {
    await page
      .locator('.tree-name[data-path="types/combat-stats.yaml"]')
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: /削除/ }).click();
  });
  await page.evaluate(() => {
    Element.prototype.animate = (window as any).__originalAnimate;
    (window as any).__deletionAnimations.forEach((a: Animation) => {
      if (a.playState !== "idle") {
        a.finish();
        a.cancel();
      }
    });
  });
  await selectSource("rarity");
  await page
    .getByRole("button", { name: "モーション: ON", exact: true })
    .click();
  await page.getByRole("button", { name: "候補3の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(page.getByLabel("候補3の名前", { exact: true })).toHaveCount(0);
  await expect(page.locator(".edit-exit")).toHaveCount(0);
});

test("reduced-motion deletion keeps its commands usable and immediately removes the editor", async () => {
  await selectSource("rarity");
  await page
    .getByRole("button", { name: "モーション: ON", exact: true })
    .click();
  await page.getByRole("button", { name: "候補3の操作", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /削除/ })).toBeAttached();
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(page.getByLabel("候補3の名前", { exact: true })).toHaveCount(0);
  await expect(page.locator(".edit-exit")).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("候補3の名前", { exact: true })).toHaveValue(
    "Epic",
  );
});

test("source heading distinguishes table data, key labels and references communicate actual values first", async () => {
  await selectSource("schema");
  await expect(page.locator(".editor-title > :first-child")).toHaveText(
    "TABLE",
  );
  await expect(page.locator(".column-keys").first()).toHaveText("PKKey 0");
  await expect(page.locator(".column-keys").nth(1)).toHaveText("SK 0Key 1");
  await expect(page.locator(".column-keys").nth(3)).toHaveText("SK 1Key 3");
  await expect(page.getByRole("combobox", { name: "追加先ファイル", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /レコードを追加/ })).toBeDisabled();
  await expect(
    page.getByRole("button", {
      name: "テーブルデータファイルを作成",
      exact: true,
    }),
  ).toBeVisible();
  await selectSource("common");
  await expect(page.locator(".editor-title > :first-child")).toHaveText(
    "TABLE DATA",
  );
  await selectSource("quest");
  const reference = page.locator(".reference-label").first();
  await expect(reference.locator("span").first()).toHaveText("2001");
  await expect(reference.locator(".reference-name")).toHaveText("氷晶の剣");
  const styles = await reference.evaluate((el) => {
    const a = getComputedStyle(el.children[0]),
      b = getComputedStyle(el.children[1]);
    return {
      main: a.color,
      name: b.color,
      smaller: parseFloat(b.fontSize) < parseFloat(a.fontSize),
    };
  });
  expect(styles.main).not.toBe(styles.name);
  expect(styles.smaller).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("source-keys-reference.png"),
  });
  await page
    .getByRole("combobox", { name: "rewardItemId 行1", exact: true })
    .fill("銅");
  await page
    .locator(".ant-select-item-option-content")
    .filter({ hasText: /1001.*銅の剣/ })
    .click();
  await expect(reference.locator("span").first()).toHaveText("1001");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    parse(
      await fs.readFile(path.join(root, "sources/quests/quest.yaml"), "utf8"),
    ).records[0].rewardItemId,
  ).toBe(1001);
});

test("primitive array edits and duplicate reorder retain item identity and a single-step Undo", async () => {
  await selectSource("common");
  await openNested("materials 行1を開く");
  const items = page.locator(".nested-page:not([inert]) .array-item");
  const keys = () =>
    items.evaluateAll((nodes) =>
      nodes.map((n) => (n as HTMLElement).dataset.motionKey),
    );
  const initial = await keys();
  await page.getByLabel("要素1", { exact: true }).fill("樫の木材");
  await page.getByLabel("要素1", { exact: true }).press("Enter");
  expect(await keys()).toEqual(initial);
  await items
    .first()
    .getByRole("button", { name: "要素を複製", exact: true })
    .click();
  await expect(page.getByLabel("要素2", { exact: true })).toBeFocused();
  const duplicated = await keys();
  expect(new Set(duplicated).size).toBe(3);
  expect(duplicated[0]).toBe(initial[0]);
  expect(duplicated[2]).toBe(initial[1]);
  await items
    .nth(1)
    .getByRole("button", { name: "要素を下へ", exact: true })
    .click();
  expect(await keys()).toEqual([initial[0], initial[1], duplicated[1]]);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  expect(await keys()).toEqual(duplicated);
  await items
    .nth(1)
    .getByRole("button", { name: "要素を削除", exact: true })
    .click();
  await expect(items).toHaveCount(2);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  expect(await keys()).toEqual(duplicated);
  await expect(page.locator(".edit-exit")).toHaveCount(0);
});

test("opening and closing a tab keeps the vertical position of every surviving tab fixed", async () => {
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  await page.evaluate(() => {
    const tab = document.querySelector(".file-tab")!;
    (window as any).__tabY = [];
    const until = performance.now() + 2000;
    const sample = () => {
      if (!tab.isConnected) return;
      (window as any).__tabY.push(tab.getBoundingClientRect().y);
      if (performance.now() < until) requestAnimationFrame(sample);
    };
    sample();
  });
  await selectSource("rarity");
  await expect(
    page.getByRole("tab", { name: "rarity", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "rarityを閉じる", exact: true })
    .click();
  await expect(page.locator(".file-tab-slot[inert]")).toHaveCount(0);
  const positions = await page.evaluate(
    () => (window as any).__tabY as number[],
  );
  expect(positions.length).toBeGreaterThan(3);
  expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(1);
});

test("object definitions share bounded headers and whole-item deletion with stable Undo", async () => {
  await page.getByRole("button", { name: "プロジェクト設定", exact: true }).click();
  const first = page.locator(".definition-item").first();
  await expect(page.locator(".ant-drawer-content-wrapper")).not.toHaveClass(/ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/);
  const boundary = (await first.boundingBox())!;
  const remove = first.getByRole("button", { name: "productionを削除", exact: true });
  const button = (await remove.boundingBox())!;
  expect(boundary.x + boundary.width - button.x - button.width).toBeLessThan(20);
  expect(await first.evaluate(el => getComputedStyle(el).borderTopStyle)).toBe("solid");
  await first.getByLabel("プロファイル名").fill("release");
  await first.getByLabel("プロファイル名").press("Enter");
  await expect(first.getByLabel("releaseに含めるタグ")).toBeVisible();
  await first.getByRole("button", { name: "releaseを削除", exact: true }).click();
  await expect(page.getByLabel("releaseに含めるタグ")).toHaveCount(0);
  await expect(page.getByLabel("developmentに含めるタグ")).toBeVisible();
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await page.getByRole("button", { name: "プロジェクト設定", exact: true }).click();
  await expect(page.getByLabel("releaseに含めるタグ")).toBeVisible();
  await expect(page.locator(".ant-drawer-content-wrapper")).toBeInViewport({ ratio: .99 });
  await page.screenshot({ path: test.info().outputPath("profile-object-boundaries.png") });
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await selectSource("quest");
  await page.getByRole("tab", { name: "キーと参照", exact: true }).click();
  const ref = page.locator(".definition-item").filter({ has: page.getByLabel("参照1の名前", { exact: true }) });
  await expect(ref.locator(".definition-item-header").getByRole("button", { name: "参照1を削除" })).toBeVisible();
  await ref.getByRole("button", { name: "参照1を削除" }).click();
  await expect(page.getByLabel("参照1の名前", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("参照1の名前", { exact: true })).toHaveValue("rewardItem");
});

test("searchable single choices toggle closed on a second empty click and still filter", async () => {
  await selectSource("common");
  const choice = page.getByRole("combobox", { name: "rarity 行1", exact: true });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-expanded", "true");
  await choice.click();
  await expect(choice).toHaveAttribute("aria-expanded", "false");
  await choice.click();
  await choice.fill("Epic");
  await expect(page.locator(".ant-select-item-option-content").filter({ hasText: /^Epic$/ })).toBeVisible();
  await choice.click();
  await expect(choice).toHaveAttribute("aria-expanded", "true");
  await choice.press("Escape");
  await expect(choice).toHaveAttribute("aria-expanded", "false");
  const type = page.getByRole("combobox", { name: "型", exact: true }).first();
  await type.click();
  await type.click();
  await expect(type).toHaveAttribute("aria-expanded", "false");
  const profile = page.getByRole("combobox", { name: "出力プロファイル", exact: true });
  await profile.click();
  await profile.click();
  await expect(profile).toHaveAttribute("aria-expanded", "false");
  await selectSource("quest");
  const reference = page.getByRole("combobox", { name: "rewardItemId 行1", exact: true });
  await reference.click();
  await reference.click();
  await expect(reference).toHaveAttribute("aria-expanded", "false");
});

test("tab and Explorer file menus share draft path operations without changing the active file", async () => {
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { (window as any).__copied = value; } } }));
  await selectSource("rarity");
  await page.locator('.tree-name[data-path="types/rarity.yaml"]').dblclick();
  await selectSource("quest");
  const tab = page.locator('.file-tab').filter({ hasText: /^rarity/ });
  await tab.click({ button: "right" });
  const names = await page.getByRole("menuitem").allTextContents();
  expect(names).toEqual(["名前を変更", "パスをコピー", "削除"]);
  await page.getByRole("menuitem", { name: "パスをコピー", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__copied)).toBe(path.join(await fs.realpath(root), "sources/types/rarity.yaml"));
  await expect(page.locator('.file-tab[aria-selected="true"]')).toContainText("quest");
  await page.getByRole("button", { name: "エクスプローラーの表示切替", exact: true }).click();
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "名前を変更", exact: true }).click();
  const rename = page.getByRole("textbox", { name: "項目の名前", exact: true });
  await expect(rename).toBeFocused();
  await rename.fill("rarity-renamed");
  await rename.press("Enter");
  const node = page.locator('.tree-name[data-path="types/rarity-renamed.yaml"]');
  await node.click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(names);
  await page.getByRole("menuitem", { name: "パスをコピー", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__copied)).toBe(path.join(await fs.realpath(root), "sources/types/rarity-renamed.yaml"));
  await tab.click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(names);
  await page.getByRole("menuitem", { name: "削除", exact: true }).click();
  await expect(node).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(node).toBeVisible();
});

test("hierarchy drag accepts ancestors and root, shows file insertion lines and rejects descendants", async () => {
  await selectSource("rarity");
  const node = (value: string) => page.locator(`.tree-name[data-path="${value}"]`);
  const target = node("types/outer");
  const move = async (from: string, to: ReturnType<typeof node>, kind: "folder" | "file" | "root") => {
    const data = await page.evaluateHandle(() => new DataTransfer());
    await node(from).dispatchEvent("dragstart", { dataTransfer: data });
    const box = (await to.boundingBox())!;
    const args = { dataTransfer: data, clientX: box.x + 10, clientY: box.y + box.height / 2 };
    await to.dispatchEvent("dragover", args);
    if (kind === "folder") await expect(page.locator(".folder-drop-target")).toHaveCount(1);
    if (kind === "file") await expect(page.locator(".explorer-drop-line")).toBeVisible();
    if (kind === "root") await expect(page.locator(".explorer")).toHaveClass(/root-drop-target/);
    await to.dispatchEvent("drop", args);
    await expect(page.locator(".folder-drop-target")).toHaveCount(0);
    await expect(page.locator(".explorer-drop-line")).toBeHidden();
  };
  await target.click();
  await node("types/outer/inner").click();
  await move("types/outer/inner/deep-folder-with-a-very-long-name", target, "folder");
  await expect(node("types/outer/deep-folder-with-a-very-long-name")).toBeVisible();
  await move("types/outer/deep-folder-with-a-very-long-name", page.locator(".explorer-heading"), "root");
  await expect(node("deep-folder-with-a-very-long-name")).toBeVisible();
  await move("deep-folder-with-a-very-long-name", node("types/rarity.yaml"), "file");
  await expect(node("types/deep-folder-with-a-very-long-name")).toBeVisible();
  const data = await page.evaluateHandle(() => new DataTransfer());
  await node("types").dispatchEvent("dragstart", { dataTransfer: data });
  const box = (await target.boundingBox())!;
  const args = { dataTransfer: data, clientX: box.x + 10, clientY: box.y + box.height / 2 };
  await target.dispatchEvent("dragover", args);
  await expect(page.locator(".folder-drop-target")).toHaveCount(0);
  await target.dispatchEvent("drop", args);
  await expect(node("types/outer")).toBeVisible();
  const guide = await target.locator('xpath=ancestor::*[contains(@class,"ant-tree-treenode")][1]').evaluate(el => getComputedStyle(el, "::before").backgroundImage);
  expect(guide).toContain("linear-gradient");
  expect(await target.locator('xpath=ancestor::*[contains(@class,"ant-tree-treenode")][1]').evaluate(el => parseFloat(getComputedStyle(el, "::before").height))).toBe(28);
  await page.screenshot({ path: test.info().outputPath("explorer-hierarchy-guides.png") });
});

test("hierarchy drop reasons explain conflicts and descendants without changing drafts, and rename recovers", async () => {
  await page.emulateMedia({ colorScheme: "dark" });
  const node = (value: string) => page.locator(`.tree-name[data-path="${value}"]`);
  const feedback = page.locator(".explorer-drop-feedback");
  const original = await fs.readFile(path.join(root, "sources/types/rarity.yaml"), "utf8");
  const existing = await fs.readFile(path.join(root, "sources/types/target/rarity.yaml"), "utf8");
  const expand = async (path: string) => {
    await node(path).click();
    await expect(node(path).locator('xpath=ancestor::*[@role="treeitem"][1]'))
      .toHaveAttribute("aria-expanded", "true");
    // rc-tree replaces temporary expansion rows at motion end. Wait for the
    // final rows before clicking a child; WebKit can lose a click at reparenting.
    await expect(page.locator(".ant-tree-treenode-motion")).toHaveCount(0);
  };
  await expand("types");
  await expand("types/target");
  await expand("types/incoming");
  await page.getByRole("separator", { name: "エクスプローラーの幅", exact: true }).press("Home");
  await expect.poll(() => page.locator(".tree-scroll").evaluate(el =>
    el.getAnimations({ subtree: true }).filter(a => a.playState === "running").length,
  )).toBe(0);
  const data = await page.evaluateHandle(() => new DataTransfer());
  const start = async (from: string) => node(from).dispatchEvent("dragstart", { dataTransfer: data });
  const over = async (target: ReturnType<typeof node>) => {
    const box = (await target.boundingBox())!;
    const args = { dataTransfer: data, clientX: box.x + 10, clientY: box.y + box.height / 2 };
    await target.dispatchEvent("dragover", args);
    return args;
  };
  await start("types/rarity.yaml");
  const before = (await node("types/target").boundingBox())!.y;
  const args = await over(node("types/target"));
  await expect(feedback).toContainText("移動できません");
  await expect(feedback.getByRole("status")).toHaveCount(1);
  await expect(feedback.getByRole("alert")).toHaveCount(0);
  await expect(feedback).toContainText("移動先「types/target」");
  await expect(feedback).toContainText("「rarity.yaml」");
  await expect(feedback).toContainText("名前を変更するか、別のフォルダ");
  await expect(page.locator(".folder-drop-target")).toHaveCount(0);
  expect((await node("types/target").boundingBox())!.y).toBe(before);
  expect(await feedback.evaluate(el => getComputedStyle(el).pointerEvents)).toBe("none");
  const noticeBox = (await feedback.boundingBox())!;
  const explorerBox = (await page.locator(".explorer").boundingBox())!;
  expect(noticeBox.x).toBeGreaterThanOrEqual(explorerBox.x);
  expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(explorerBox.x + explorerBox.width);
  await page.screenshot({ path: test.info().outputPath("drop-conflict-dark.png") });
  await node("types/target").dispatchEvent("drop", args);
  await expect(feedback).toHaveCount(0);
  await expect(page.locator(".ant-message-notice")).toContainText("「rarity.yaml」");
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();
  expect(await fs.readFile(path.join(root, "sources/types/rarity.yaml"), "utf8")).toBe(original);
  expect(await fs.readFile(path.join(root, "sources/types/target/rarity.yaml"), "utf8")).toBe(existing);

  await start("types/rarity.yaml");
  await over(page.locator(".explorer-heading"));
  await expect(feedback).toContainText("移動先「ルートフォルダ」");
  await over(node("types/target/other.yaml"));
  await expect(feedback).toContainText("移動先「types/target」");
  await over(node("types/incoming"));
  await expect(feedback).toHaveCount(0);
  await expect(page.locator(".folder-drop-target")).toHaveCount(1);
  await over(node("types/target"));
  await page.locator(".explorer").dispatchEvent("dragleave", { relatedTarget: null });
  await expect(feedback).toHaveCount(0);
  await over(node("types/target"));
  await node("types/rarity.yaml").dispatchEvent("dragend", { dataTransfer: data });
  await expect(feedback).toHaveCount(0);

  await start("types/incoming/clash-folder");
  await over(node("types/target"));
  await expect(feedback).toContainText("「clash-folder」");
  await page.emulateMedia({ colorScheme: "light" });
  await page.screenshot({ path: test.info().outputPath("drop-conflict-light.png") });
  await over(node("types/incoming/clash-folder"));
  await expect(feedback).toContainText("自身や、その配下");
  await node("types/incoming/clash-folder").dispatchEvent("dragend", { dataTransfer: data });
  await start("types/incoming");
  await over(node("types/incoming/clash-folder"));
  await expect(feedback).toContainText("自身や、その配下");
  await node("types/incoming").dispatchEvent("dragend", { dataTransfer: data });
  await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();

  await node("types/rarity.yaml").click();
  await page.keyboard.press("F2");
  const rename = page.getByRole("textbox", { name: "項目の名前", exact: true });
  await rename.fill("rarity-moved");
  await rename.press("Enter");
  await node("types/rarity-moved.yaml").dragTo(node("types/target"));
  await expect(node("types/target/rarity-moved.yaml")).toBeVisible();
  await expect(feedback).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(node("types/rarity-moved.yaml")).toBeVisible();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(node("types/rarity.yaml")).toBeVisible();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
});

test("hierarchy drop reasons appear during a native forbidden drag even without a drop event", async () => {
  const node = (value: string) => page.locator(`.tree-name[data-path="${value}"]`);
  await node("types").click();
  await expect.poll(() => page.locator(".tree-scroll").evaluate(el =>
    el.getAnimations({ subtree: true }).filter(a => a.playState === "running").length,
  )).toBe(0);
  // rc-tree can prepare its expansion after an empty getAnimations() result.
  // Let locator actionability track the actual source / target positions;
  // coordinates captured before that prepare phase can grab a different file.
  await node("types/rarity.yaml").hover({ position: { x: 5, y: 10 } });
  await page.mouse.down();
  try {
    // Cross the native drag threshold while still inside the source, rather
    // than jumping straight out of it (WebKit can otherwise omit dragstart).
    await node("types/rarity.yaml").hover({ position: { x: 13, y: 10 } });
    await node("types/target").hover({ position: { x: 8, y: 10 } });
    // WebKit requires a second move for dragover after the initial dragenter.
    await node("types/target").hover({ position: { x: 9, y: 10 } });
    await expect(page.locator(".explorer-drop-feedback")).toContainText("移動先「types/target」");
  } finally {
    await page.mouse.up();
  }
  await expect(node("types/rarity.yaml")).toBeVisible();
  await expect(page.locator(".explorer-drop-feedback")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();
});

test("hierarchy guides end at direct children and follow moves, Undo, filtering and virtual reuse", async () => {
  await page.emulateMedia({ colorScheme: "dark" });
  const node = (value: string) => page.locator(`.tree-name[data-path="${value}"]`);
  const row = (value: string) => node(value).locator('xpath=ancestor::*[@role="treeitem"][1]');
  const expand = async (value: string) => {
    await expect(row(value)).toBeVisible();
    if (await row(value).getAttribute("aria-expanded") === "false") await node(value).click();
  };
  const settled = async () => expect.poll(() => page.locator(".tree-scroll").evaluate(el =>
    el.getAnimations({ subtree: true }).filter(a => a.playState === "running").length,
  )).toBe(0);
  const deep = "types/outer/inner/deep-folder-with-a-very-long-name";
  const segments = (value: string) => row(value).evaluate(el => {
    const style = getComputedStyle(el, "::before");
    if (style.backgroundImage === "none") return [];
    const positions = style.backgroundPosition.split(",");
    return style.backgroundSize.split(",").map((size, i) => {
      const [x, y] = positions[i].trim().split(/\s+/).map(parseFloat);
      const [width, height] = size.trim().split(/\s+/).map(parseFloat);
      return { x, y, width, height };
    });
  });
  const expectLeaf = async (value: string, depth: number, continuing: number[]) => {
    await expect(node(value)).toBeVisible();
    // Expansion copies can be visible before rc-tree replaces them. Measure
    // the final virtual row, not an icon being detached between geometry reads.
    await expect(page.locator(".ant-tree-treenode-motion")).toHaveCount(0);
    await expect.poll(() => segments(value)).toEqual([
      ...continuing.map(x => ({ x, y: 0, width: 1, height: 28 })),
      { x: (depth - 1) * 16 + 8, y: 0, width: 1, height: 14 },
      { x: (depth - 1) * 16 + 8, y: 14, width: 21, height: 1 },
    ]);
    const guides = await segments(value);
    const elbow = guides.at(-1)!;
    const box = (await row(value).boundingBox())!;
    const icon = (await row(value).locator(".ant-tree-iconEle").boundingBox())!;
    expect(box.x + elbow.x + elbow.width).toBeLessThan(icon.x);
  };
  await node("types").click();
  await node("types/outer").click();
  await node("types/outer/inner").click();
  await node(deep).click();
  await expectLeaf(`${deep}/leaf.yaml`, 4, [8, 40]);
  // The sole child folder ends its parent's branch at its own centre. Its
  // descendants must not inherit a line from that finished branch.
  await expect.poll(() => segments("types/outer/inner")).toEqual([
    { x: 8, y: 0, width: 1, height: 28 },
    { x: 24, y: 0, width: 1, height: 14 },
    { x: 24, y: 14, width: 10, height: 1 },
  ]);
  const elbow = (await segments("types/outer/inner")).at(-1)!;
  const innerBox = (await row("types/outer/inner").boundingBox())!;
  const triangle = (await row("types/outer/inner").locator(".ant-tree-switcher .anticon").boundingBox())!;
  expect(innerBox.x + elbow.x + elbow.width).toBeLessThan(triangle.x);
  await settled();
  await page.screenshot({ path: test.info().outputPath("guides-deep.png") });

  await node(deep).dragTo(page.locator(".explorer-heading"));
  const moved = "deep-folder-with-a-very-long-name";
  await expect(node(moved)).toBeVisible();
  expect(await segments(moved)).toEqual([]);
  await expectLeaf(`${moved}/leaf.yaml`, 1, []);
  await settled();
  await page.screenshot({ path: test.info().outputPath("guides-moved.png") });
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expand(deep);
  await expectLeaf(`${deep}/leaf.yaml`, 4, [8, 40]);
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expand(moved);
  await expectLeaf(`${moved}/leaf.yaml`, 1, []);

  await page.getByLabel("ファイルを検索").fill("leaf");
  await expectLeaf(`${moved}/leaf.yaml`, 1, []);
  await page.getByLabel("ファイルを検索").fill("");
  // Row recycling must not leave the root leaf's old geometry on deep nodes
  // or draw past the final child after scrolling back through a large folder.
  const holder = page.locator(".ant-tree-list-holder");
  await holder.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expectLeaf("types/z-virtual-64.yaml", 1, []);
  await holder.evaluate(el => { el.scrollTop = 0; });
  await expectLeaf(`${moved}/leaf.yaml`, 1, []);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expand(deep);
  await expectLeaf(`${deep}/leaf.yaml`, 4, [8, 40]);
  await node("types/outer/inner").click();
  await expect(node(`${deep}/leaf.yaml`)).toHaveCount(0);
  await node("types/outer/inner").click();
  await expectLeaf(`${deep}/leaf.yaml`, 4, [8, 40]);
  await page.emulateMedia({ colorScheme: "light" });
  await settled();
  await page.screenshot({ path: test.info().outputPath("guides-undo-light.png") });
});

test("large frozen row utilities select records and stay accessible at the horizontal end", async () => {
  await selectSource("announcement");
  await expectScrollbarAtFooter();
  await expect(page.getByRole("combobox", { name: "追加先ファイル", exact: true })).toHaveCount(0);
  const action = page.getByRole("button", { name: "行1の操作", exact: true });
  const tags = page.getByRole("combobox", { name: "行1のタグ", exact: true });
  const before = (await action.boundingBox())!.x;
  await page.locator(".grid-editor").hover();
  await page.mouse.wheel(16000, 0);
  await expect.poll(async () => (await action.boundingBox())!.x).toBeCloseTo(before, 0);
  await expect(tags).toBeVisible();
  await page.locator(".row-number").nth(0).click();
  const selections = page.locator('.ant-table-tbody-virtual-holder input[type="checkbox"]');
  await expect(selections.nth(0)).toBeChecked();
  await page.locator(".row-number").nth(2).click({ modifiers: ["Shift"] });
  await expect(selections.nth(1)).toBeChecked();
  await expect(selections.nth(2)).toBeChecked();
  await action.click();
  await expect(page.getByRole("menuitem", { name: /削除/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: /削除/ })).toBeHidden();
  // Escape clears grid selection as well as dismissing the row menu.
  await page.locator(".row-number").nth(0).click();
  await page.locator(".row-number").nth(2).click({ modifiers: ["Shift"] });
  await page.locator(".row-number").nth(1).click({ modifiers: ["ControlOrMeta"] });
  await expect(selections.nth(1)).not.toBeChecked();
  await page.getByRole("button", { name: "行2の操作", exact: true }).click();
  await waitForDropdown();
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(page.getByLabel("id 行2", { exact: true })).toHaveValue("3");
  await page.locator(".row-number").nth(4).click({ modifiers: ["Shift"] });
  await expect(page.locator('.ant-table-tbody-virtual-holder input[type="checkbox"]:checked')).toHaveCount(1);
  const resizer = page.getByRole("separator", { name: "エクスプローラーの幅", exact: true });
  const rect = (await resizer.boundingBox())!;
  expect(await page.evaluate(({x, y}) => document.elementFromPoint(x, y)?.closest('[role="separator"]') !== null, { x: rect.x + rect.width / 2, y: rect.y + 150 })).toBe(true);
});

test("large deletion at virtual scroll ends clips exits below headers and beyond frozen columns", async () => {
  await selectSource("announcement");
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    (window as any).__heldExits = [];
    (window as any).__deleteMoves = [];
    Element.prototype.animate = function(frames, options) {
      const a = animate.call(this, frames, options);
      if (typeof options === "object" && options.duration === 300 && this.matches("[data-row-key],[data-motion-key]")) (window as any).__deleteMoves.push(frames);
      if (this.classList.contains("edit-exit")) { a.pause(); a.currentTime = 0; (window as any).__heldExits.push(a); }
      return a;
    };
    const holder = document.querySelector<HTMLElement>(".ant-table-tbody-virtual-holder")!;
    holder.scrollTop = holder.scrollHeight;
  });
  await expect(page.getByRole("button", { name: "行400の操作", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "行400の操作", exact: true }).click();
  await waitForDropdown();
  await page.getByRole("menuitem", { name: /削除/ }).click();
  await expect(page.getByRole("button", { name: "行400の操作", exact: true })).toHaveCount(0);
  const ghost = page.locator(".edit-exit").first();
  await expect(ghost).toBeAttached();
  const viewport = (await page.locator(".ant-table-tbody-virtual-holder").boundingBox())!;
  const exit = (await ghost.boundingBox())!;
  expect(exit.y).toBeGreaterThanOrEqual(viewport.y - 1);
  expect(exit.y + exit.height).toBeLessThanOrEqual(viewport.y + viewport.height + 1);
  await page.evaluate(() => (window as any).__heldExits.forEach((a: Animation) => a.currentTime = 150));
  expect(await ghost.evaluate(el => Number(getComputedStyle(el).opacity))).toBeGreaterThan(.2);
  await expect.poll(() => page.evaluate(() => (window as any).__deleteMoves.length)).toBeGreaterThan(0);
  await page.screenshot({ path: test.info().outputPath("virtual-row-exit.png") });
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.locator(".edit-exit")).toHaveCount(0);
  await page.locator(".grid-editor").hover();
  await page.mouse.wheel(20000, 0);
  await expect(page.getByRole("button", { name: "field59の操作", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "field59の操作", exact: true }).click();
  await waitForDropdown();
  await page.getByRole("menuitem", { name: /列を削除/ }).click();
  await expect(page.getByRole("button", { name: "field59の操作", exact: true })).toHaveCount(0);
  await expect(ghost).toBeAttached();
  const frozen = (await page.locator(".ant-table-header .ant-table-cell-fix-start-shadow").boundingBox())!;
  for (const layer of await page.locator(".edit-exit").all()) {
    const box = (await layer.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(frozen.x + frozen.width - 1);
  }
  await page.evaluate(() => (window as any).__heldExits.forEach((a: Animation) => { if(a.playState !== "idle") a.currentTime = 150; }));
  await page.screenshot({ path: test.info().outputPath("virtual-column-exit.png") });
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.locator(".edit-exit")).toHaveCount(0);
});

test("hierarchy native pointer drag moves a folder to an ancestor and then the root", async () => {
  await selectSource("rarity");
  const node = (value: string) => page.locator(`.tree-name[data-path="${value}"]`);
  await node("types/outer").click();
  await node("types/outer/inner").click();
  await node("types/outer/inner/deep-folder-with-a-very-long-name").dragTo(node("types/outer"));
  const moved = node("types/outer/deep-folder-with-a-very-long-name");
  await expect(moved).toBeVisible();
  await moved.dragTo(page.locator(".explorer-heading"));
  await expect(node("deep-folder-with-a-very-long-name")).toBeVisible();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(moved).toBeVisible();
});

test("project folder cancel, missing and invalid TOML preserve the current dirty document", async () => {
  const message = page.getByLabel("message 行1", { exact: true });
  await message.fill("切替前のdraft");
  await message.press("Tab");
  selectedFolder = null;
  await page.getByRole("button", { name: /開く$/ }).click();
  await page
    .getByRole("button", { name: "破棄して続ける", exact: true })
    .click();
  await expect(page.locator(".ant-modal-wrap")).toBeHidden();
  await expect(message).toHaveValue("切替前のdraft");
  for (const name of ["empty", "malformed"]) {
    selectedFolder = path.join(root, name);
    await fs.mkdir(selectedFolder);
    const configPath = path.join(selectedFolder, "masterdata.toml");
    if (name === "malformed") await fs.writeFile(configPath, "name = [");
    await page.getByRole("button", { name: /開く$/ }).click();
    await page.getByRole("button", { name: "破棄して続ける", exact: true }).click();
    await expect(page.locator(".ant-modal-wrap")).toBeHidden();
    await expect(page.getByText(configPath, { exact: false })).toBeVisible();
    await expect(message).toHaveValue("切替前のdraft");
    if (name === "empty") expect(await fs.readdir(selectedFolder)).toEqual([]);
  }
  await saveAll();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  ).toContain("切替前のdraft");
});

test("project settings save to TOML and reopening restores profile, output and display name", async () => {
  await page
    .getByRole("button", { name: "プロジェクト設定", exact: true })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "プロジェクト設定",
    exact: true,
  });
  await drawer.getByLabel("プロジェクト名", { exact: true }).fill("TOMLで管理");
  await drawer.getByLabel("プロジェクト名", { exact: true }).press("Tab");
  await drawer
    .getByLabel("C#の出力先", { exact: true })
    .fill("../Unity/Generated");
  await drawer.getByLabel("C#の出力先", { exact: true }).press("Tab");
  await drawer
    .getByLabel("プロファイル名", { exact: true })
    .first()
    .fill("production.v2");
  await drawer
    .getByLabel("プロファイル名", { exact: true })
    .first()
    .press("Tab");
  await drawer.getByRole("button", { name: "閉じる", exact: true }).click();
  await saveAll();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  const config = readConfig(
    await fs.readFile(path.join(root, "masterdata.toml"), "utf8"),
  );
  expect(config.name).toBe("TOMLで管理");
  expect(config.publish.csharp).toBe("../Unity/Generated");
  expect(config.profiles["production.v2"].exclude).toEqual(["debug", "event"]);
  expect(
    await fs.stat(path.join(root, "masterdata.yaml")).catch(() => null),
  ).toBeNull();
  await page.getByRole("button", { name: /開く$/ }).click();
  await expect(page.getByText("TOMLで管理", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "プロジェクト設定", exact: true })
    .click();
  await expect(
    page.getByLabel("プロファイル名", { exact: true }).first(),
  ).toHaveValue("production.v2");
});

test("rightmost tab exit remains visibly present without relying on a following tab", async () => {
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  await selectSource("rarity");
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  for (const name of ["rarity", "announcement"]) {
    const tab = page.getByRole("tab", { name, exact: true });
    await expect(
      tab.locator('xpath=ancestor::*[contains(@class,"file-tab-slot")][1]'),
    ).toHaveCSS("opacity", "1");
    await tab.evaluate((element) => {
      const slot = element.closest<HTMLElement>(".file-tab-slot")!;
      (window as any).__exitInitialWidth = slot.getBoundingClientRect().width;
      (window as any).__exitBackground =
        getComputedStyle(element).backgroundColor;
      (window as any).__exitFrames = new Promise((resolve) => {
        const frames: any[] = [];
        let exitingAt = 0;
        let held = false;
        const start = performance.now();
        const sample = () => {
          if (!slot.isConnected || performance.now() - start > 1500)
            return resolve(frames);
          if (slot.inert) {
            exitingAt ||= performance.now();
            frames.push({
              width: slot.getBoundingClientRect().width,
              opacity: Number(getComputedStyle(slot).opacity),
              hidden: slot.getAttribute("aria-hidden"),
              background: getComputedStyle(element).backgroundColor,
              time: performance.now() - exitingAt,
            });
            if (!held) {
              held = true;
              // Simulate an expensive editor commit after close. Both animated
              // properties must still share the browser's timeline.
              const until = performance.now() + 150;
              while (performance.now() < until) {}
            }
          }
          requestAnimationFrame(sample);
        };
        sample();
      });
    });
    await tab
      .getByRole("button", { name: `${name}を閉じる`, exact: true })
      .click();
    const frames = (await page.evaluate(
      () => (window as any).__exitFrames,
    )) as {
      width: number;
      opacity: number;
      hidden: string;
      time: number;
      background: string;
    }[];
    await fs.writeFile(
      test.info().outputPath(`tab-${name}-exit.json`),
      JSON.stringify(frames),
    );
    const initialWidth = await page.evaluate(
      () => (window as any).__exitInitialWidth as number,
    );
    // Main-thread sampling can skip frames while the compositor keeps fading.
    // Observe a coupled intermediate state and time, not a fixed frame count
    // or pixel / alpha floor: after the intentional stall Linux WebKit can first sample
    // a still-visible 4px frame (run 39691706478), followed by full removal.
    expect(
      frames.some(
        (f) =>
          f.width > 0 &&
          f.width < initialWidth &&
          f.opacity > 0 &&
          f.opacity < 1,
      ),
    ).toBe(true);
    expect(frames.at(-1)!.time).toBeGreaterThan(100);
    expect(frames.every((f) => f.hidden === "true")).toBe(true);
    const background = await page.evaluate(
      () => (window as any).__exitBackground,
    );
    expect(
      frames
        .filter((f) => f.opacity > 0.5)
        .every((f) => f.background === background),
    ).toBe(true);
    await expect(page.locator(".file-tab-slot[inert]")).toHaveCount(0);
  }
});

async function selectTableFile(label: string | RegExp) {
  await page
    .getByRole("combobox", { name: "表示するデータ", exact: true })
    .click();
  await page
    .locator(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
    )
    .filter({ hasText: label })
    .click();
}
async function pasteText(target: ReturnType<Page["locator"]>, text: string) {
  await target.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
}

test("table file scope controls all record creation without an independent destination", async () => {
  await selectSource("schema");
  const add = page.getByRole("button", { name: /レコードを追加/ });
  await expect(add).toBeDisabled();
  await expect(add).toHaveAccessibleDescription(/1つのファイルを選択/);
  await expect(page.getByLabel("追加先ファイル", { exact: true })).toHaveCount(
    0,
  );
  await page.getByLabel("表を検索", { exact: true }).fill("銅の剣");
  await expect(add).toBeDisabled();
  await page.getByLabel("表を検索", { exact: true }).fill("");
  await page.getByRole("button", { name: "行1の操作", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /複製/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  const name = page.getByLabel("name 行1", { exact: true });
  await pasteText(name, "超過1\n超過2\n超過3\n超過4");
  await expect(
    page.getByText(/複数ファイルの表示中はレコードを増やせません/),
  ).toBeVisible();
  await expect(name).toHaveValue("銅の剣");
  await pasteText(name, "既存行の編集\n二番目の編集");
  await expect(name).toHaveValue("既存行の編集");
  await selectTableFile(/^common$/);
  await expect(add).toBeEnabled();
  await add.click();
  await expect(page.getByLabel("id 行4", { exact: true })).toBeFocused();
  await page.getByRole("button", { name: "行4の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /複製/ }).click();
  await expect(page.getByLabel("id 行5", { exact: true })).toBeFocused();
  await pasteText(
    page.getByLabel("name 行5", { exact: true }),
    "貼付け5\n貼付け6",
  );
  await expect(page.getByLabel("name 行6", { exact: true })).toHaveValue(
    "貼付け6",
  );
  await saveAll();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  const common = parse(
    await fs.readFile(path.join(root, "sources/items/common.yaml"), "utf8"),
  );
  const schema = parse(
    await fs.readFile(path.join(root, "sources/items/schema.yaml"), "utf8"),
  );
  expect(common.records).toHaveLength(6);
  expect(schema.records).toHaveLength(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("name 行6", { exact: true })).toHaveCount(0);
});

test("empty table definition and new data file have unambiguous record creation and save targets", async () => {
  await selectSource("schema");
  await selectTableFile(/schema（テーブル定義ファイル内）/);
  const add = page.getByRole("button", { name: /レコードを追加/ });
  await expect(add).toBeEnabled();
  await add.click();
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("0");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await page
    .getByRole("button", { name: "テーブルデータファイルを作成", exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "new-data1", exact: true }),
  ).toBeVisible();
  await expect(add).toBeEnabled();
  await add.click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "保存済み", exact: true }),
  ).toBeVisible();
  expect(
    parse(
      await fs.readFile(
        path.join(root, "sources/items/new-data1.yaml"),
        "utf8",
      ),
    ).records,
  ).toHaveLength(1);
  await selectSource("schema");
  await selectTableFile(/^new-data1$/);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(add).toBeDisabled();
});

test("default context menus are cancelled across editor surfaces while custom menus and editing remain usable", async () => {
  for (const target of [
    page.locator(".titlebar"),
    page.locator(".grid-editor"),
    page.getByLabel("message 行1", { exact: true }),
  ]) {
    expect(
      await target.evaluate(
        (element) =>
          !element.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
          ),
      ),
    ).toBe(true);
  }
  await page
    .getByRole("button", { name: "プロジェクト設定", exact: true })
    .click();
  expect(
    await page
      .locator(".ant-drawer-body")
      .evaluate(
        (element) =>
          !element.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
          ),
      ),
  ).toBe(true);
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  await selectSource("rarity");
  await page
    .getByRole("tab", { name: "rarity", exact: true })
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "パスをコピー", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "パスをコピー", exact: true }),
  ).toBeHidden();
  await page
    .locator('.tree-name[title="types/rarity.yaml"]')
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "名前を変更", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "名前を変更", exact: true }),
  ).toBeHidden();
  const member = page.getByLabel("候補1の名前", { exact: true });
  await member.fill("EditStillWorks");
  await member.press("Enter");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(member).toHaveValue("Common");
});

test("welcome suppresses the default WebView context menu", async () => {
  expect(
    await page
      .locator(".welcome")
      .evaluate(
        (element) =>
          !element.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
          ),
      ),
  ).toBe(true);
  await expect(
    page.getByRole("button", { name: /プロジェクトを開く/ }),
  ).toBeVisible();
});

test("welcome displays business tool copy and titlebar without slogans", async () => {
  await expect(
    page.getByRole("heading", { name: "MasterData", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("テーブルデータと型定義を統合管理するマスターデータエディタです。"),
  ).toBeVisible();
  await expect(
    page.getByText("テーブル編集プレビュー", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("外部キー参照・型定義・値の整合性を管理"),
  ).toBeVisible();
  await expect(page.getByText("データから、世界をつくる。")).toHaveCount(0);
  await expect(page.getByText("YOUR DATA, YOUR WORLD")).toHaveCount(0);
  await expect(page.locator(".brand-divider")).toHaveCount(0);
  await expect(page.locator(".window-project")).toHaveCount(0);
});

test("relationships view shows business explanation for empty references", async () => {
  await selectSource("schema");
  await page.getByRole("tab", { name: "キーと参照", exact: true }).click();
  await expect(
    page.getByText("表同士の外部キー参照を定義して、関連するレコードを連携できます。"),
  ).toBeVisible();
  await expect(
    page.getByText("クエストの報酬アイテムなど、表同士のつながりを定義できます。"),
  ).toHaveCount(0);
});

test("keyboard tab navigation skips outgoing tabs and reopening during exit stays singular", async () => {
  for (const name of ["announcement", "rarity", "combat-stats"]) {
    await selectSource(name);
    await page.locator('.file-tab[aria-selected="true"]').dblclick();
  }
  const first = page.getByRole("tab", { name: "announcement", exact: true });
  await first.click();
  await page
    .getByRole("button", { name: "rarityを閉じる", exact: true })
    .click();
  await first.press("ArrowRight");
  await expect(
    page.getByRole("tab", { name: "combat-stats", exact: true }),
  ).toBeFocused();
  await page
    .getByRole("button", { name: "combat-statsを閉じる", exact: true })
    .click();
  await selectSource("combat-stats");
  await expect(
    page.getByRole("tab", { name: "combat-stats", exact: true }),
  ).toHaveCount(1);
  await expect(page.locator(".file-tab-slot[inert]")).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "combat-stats", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("review fixes: nested editor follows its record through reorder and Undo and closes on deletion", async () => {
  await selectSource("common");
  await openNested("stats 行2を開く");
  const attack = page.getByRole("textbox", { name: "attack", exact: true });
  await expect(attack).toHaveValue("34");
  await page.getByLabel("レコードを移動", { exact: true }).nth(1).dragTo(page.locator("[data-row-key]").first());
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("2001");
  await expect(attack).toHaveValue("34");
  await page.evaluate(() => (window as any).__command("undo"));
  await expect(page.getByLabel("id 行2", { exact: true })).toHaveValue("2001");
  await expect(attack).toHaveValue("34");
  await page.evaluate(() => (window as any).__command("redo"));
  await expect(page.getByLabel("id 行1", { exact: true })).toHaveValue("2001");
  await attack.fill("999");
  await attack.press("Tab");
  await saveAll();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  const data = parse(await fs.readFile(path.join(root, "sources/items/common.yaml"), "utf8"));
  expect(data.records.find((r: any) => r.id === 2001).stats.attack).toBe(999);
  expect(data.records.find((r: any) => r.id === 1001).stats.attack).toBe(12);
  // Deleting the other row must keep this editor; deleting the target closes it.
  await page.getByRole("button", { name: "行2の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /削除$/ }).click();
  await expect(attack).toHaveValue("999");
  await page.getByRole("button", { name: "行1の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /削除$/ }).click();
  await expect(attack).not.toBeVisible();
});

test("review fixes: Save during provisional naming saves the new current file and leaves the previous draft", async () => {
  const message = page.getByLabel("message 行1", { exact: true });
  await message.fill("previous unsaved draft");
  await message.press("Tab");
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいテーブル$/ }).click();
  await page.getByLabel("項目の名前", { exact: true }).fill("save-me");
  await page.evaluate(() => (window as any).__command("save"));
  await expect(page.getByRole("tab", { name: "save-me", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('.file-tab[aria-selected="true"] .dirty-dot')).toHaveCount(0);
  await expect.poll(async () => fs.readFile(path.join(root, "sources/announcements/save-me.yaml"), "utf8").catch(() => "")).toContain("kind: schema");
  expect(await fs.readFile(path.join(root, "sources/announcements/announcement.yaml"), "utf8")).not.toContain("previous unsaved draft");
  await selectSource("announcement");
  await expect(message).toHaveValue("previous unsaved draft");
  await expect(page.getByRole("status", { name: "未保存の変更", exact: true })).toBeVisible();
});

test("review fixes: malformed members produce source-local diagnostics and raw editing recovers", async () => {
  await selectSource("rarity");
  await page.getByRole("tab", { name: /ソース/ }).click();
  const raw = page.getByLabel("YAMLソース", { exact: true });
  const original = await raw.inputValue();
  const data = parse(original);
  data.enum.members.unshift(null);
  await raw.fill(stringify(data));
  await raw.press("Tab");
  await page.getByRole("button", { name: /件の問題/ }).click();
  const problem = page.locator(".problem-item").filter({ hasText: "候補を名前と数値を持つ形式" });
  await expect(problem).toContainText("types/rarity.yaml");
  await expect(problem).toContainText("enum › members › 0");
  await expect(page.locator(".problem-item").filter({ hasText: "TypeError" })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("local-diagnostic.png") });
  await raw.fill(original);
  await raw.press("Tab");
  await expect(page.getByRole("button", { name: /0 件の問題/ })).toBeVisible();
});

test("review fixes: hidden provisional name is rejected and corrected name can be saved", async () => {
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいテーブル$/ }).click();
  const name = page.getByLabel("項目の名前", { exact: true });
  await name.fill(".hidden");
  await name.press("Enter");
  await expect(page.getByText("dotで始まる名前は読込対象外のため使用できません。", { exact: true })).toBeVisible();
  await expect(name).toHaveValue(".hidden");
  await name.fill("visible");
  await page.evaluate(() => (window as any).__command("save"));
  await expect.poll(async () => fs.readFile(path.join(root, "sources/announcements/visible.yaml"), "utf8").catch(() => "")).toContain("kind: schema");
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
});

test("table horizontal scrollbar stays above the footer for short and empty results and resizing", async () => {
  await selectSource("common");
  await expectScrollbarAtFooter();
  const holder = page.locator(".ant-table-tbody-virtual-holder");
  const header = page.locator(".ant-table-header");
  const headCell = page.getByLabel("列6の名前", { exact: true });
  const bodyCell = page.getByLabel("price 行1", { exact: true });
  const before = [(await headCell.boundingBox())!.x, (await bodyCell.boundingBox())!.x];
  await holder.hover();
  const thumb = page.locator(".ant-table-tbody-virtual-scrollbar-horizontal .ant-table-tbody-virtual-scrollbar-thumb");
  await expect(thumb).toBeVisible();
  const rect = (await thumb.boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  try {
    await expect(thumb).toHaveClass(/-thumb-moving/);
    await page.mouse.move(rect.x + rect.width / 2 + 120, rect.y + rect.height / 2, { steps: 8 });
    await expect.poll(() => header.evaluate(el => el.scrollLeft)).toBeGreaterThan(50);
  } finally {
    await page.mouse.up();
  }
  const after = [(await headCell.boundingBox())!.x, (await bodyCell.boundingBox())!.x];
  expect(Math.abs((after[0] - before[0]) - (after[1] - before[1]))).toBeLessThan(2);
  await page.getByLabel("表を検索", { exact: true }).fill("no-record-matches-this-query");
  await expect(page.getByText("一致するデータはありません", { exact: true })).toBeVisible();
  await expectScrollbarAtFooter();
  await header.evaluate(el => { el.scrollLeft = 120; });
  await expect.poll(() => page.locator(".ant-table-body").evaluate(el => el.scrollLeft)).toBe(120);
  await page.getByLabel("表を検索", { exact: true }).fill("");
  await page.setViewportSize({ width: 1000, height: 720 });
  await expectScrollbarAtFooter();
  await page.getByRole("button", { name: /0 件の問題/ }).click();
  await expect(page.getByText("問題は見つかりませんでした", { exact: true })).toBeVisible();
  await expectScrollbarAtFooter();
  await expect(page.getByRole("button", { name: "レコードを追加", exact: true })).toBeVisible();
  expect(calls.filter(call => call === "save")).toHaveLength(0);
});

test("column menu arrows match horizontal moves and Undo restores column order", async () => {
  await page.getByRole("button", { name: "messageの操作", exact: true }).click();
  await waitForDropdown();
  await expect(page.getByRole("menuitem", { name: /左へ/ }).getByRole("img", { name: "left", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /右へ/ }).getByRole("img", { name: "right", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: /左へ/ }).click();
  await expect(page.locator(".ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up-leave)")).toHaveCount(0);
  await expect(page.getByLabel("列1の名前", { exact: true })).toHaveValue("message");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("列1の名前", { exact: true })).toHaveValue("id");
  await page.getByRole("button", { name: "idの操作", exact: true }).click();
  await waitForDropdown();
  await page.getByRole("menuitem", { name: /右へ/ }).click();
  await expect(page.locator(".ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up-leave)")).toHaveCount(0);
  await expect(page.getByLabel("列2の名前", { exact: true })).toHaveValue("id");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("列2の名前", { exact: true })).toHaveValue("message");
});

test("guarded navigation on create-new and open-project preserves draft, Undo history and tabs on cancel, and saves before continuing", async () => {
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  const message = page.getByLabel("message 行1", { exact: true });
  await message.fill("1回目の編集");
  await message.press("Tab");
  await message.fill("2回目の未保存draft");
  await message.press("Tab");
  await selectSource("rarity");
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  await page.getByRole("button", { name: "候補を追加" }).click();
  await selectSource("combat-stats");
  await expect(page.locator(".file-tab")).toHaveCount(3);
  await expect(page.locator(".preview-tab")).toHaveCount(1);
  await page.getByRole("tab", { name: /^announcement/ }).click();

  await page.evaluate(() => (window as any).__command("new"));
  const confirmDialog = page.getByRole("dialog", {
    name: "変更を保存しますか？",
    exact: true,
  });
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog).not.toHaveClass(
    /ant-zoom-(?:appear|enter)(?:-|\s|$)/,
  );
  await expect(
    confirmDialog.getByRole("button", { name: "保存して続ける", exact: true }),
  ).toBeVisible();
  await expect(
    confirmDialog.getByRole("button", { name: "破棄して続ける", exact: true }),
  ).toBeVisible();
  await confirmDialog
    .getByRole("button", { name: "キャンセル", exact: true })
    .click();
  await expect(page.locator(".ant-modal-wrap")).toBeHidden();
  await expect(
    page.getByRole("dialog", { name: "新しいプロジェクト" }),
  ).toHaveCount(0);
  expect(calls.filter((c) => c === "save")).toHaveLength(0);
  await expect(page.locator(".file-tab")).toHaveCount(3);
  await expect(page.locator(".preview-tab")).toHaveCount(1);
  await expect(message).toHaveValue("2回目の未保存draft");

  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(message).toHaveValue("1回目の編集");
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expect(message).toHaveValue("2回目の未保存draft");

  await page.evaluate(() => (window as any).__command("new"));
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog).not.toHaveClass(
    /ant-zoom-(?:appear|enter)(?:-|\s|$)/,
  );
  await confirmDialog
    .getByRole("button", { name: "保存して続ける", exact: true })
    .click();
  const createDialog = page.getByRole("dialog", { name: "新しいプロジェクト" });
  await expect(createDialog).toBeVisible();
  await expect(createDialog).not.toHaveClass(
    /ant-zoom-(?:appear|enter)(?:-|\s|$)/,
  );
  expect(calls.filter((c) => c === "save")).toHaveLength(1);
  expect(
    await fs.readFile(
      path.join(root, "sources/announcements/announcement.yaml"),
      "utf8",
    ),
  ).toContain("2回目の未保存draft");
  expect(
    await fs.readFile(path.join(root, "sources/types/rarity.yaml"), "utf8"),
  ).toContain("Member1");

  const newName = createDialog.getByLabel("新しいプロジェクト名");
  await newName.fill("保存後の新規Project");
  await createDialog
    .getByRole("button", { name: "保存先を選択", exact: true })
    .click();
  await expect(page.locator(".ant-modal-wrap")).toBeHidden();
  await expect(page.locator(".window-project")).toHaveText(
    "保存後の新規Project",
  );
});

test("display functions calculate across files and recover through editing, filtering and Undo", async () => {
  const values = page.locator(".display-text");
  await expect(values).toHaveText(["20%", "30%", "50%", "100%"]);
  await page.getByLabel("表を検索").fill("sword");
  await expect(values).toHaveText(["20%"]);
  await page.getByLabel("weight 行1", { exact: true }).fill("40");
  await page.getByLabel("weight 行1", { exact: true }).press("Enter");
  await expect(values).toHaveText(["33.33%"]);
  await page.getByLabel("表を検索").fill("");
  await expect(values).toHaveText(["33.33%", "25%", "41.67%", "100%"]);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(values).toHaveText(["20%", "30%", "50%", "100%"]);
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expect(values.first()).toHaveText("33.33%");

  // Diagnostics for a broken style leave the derived text available. Repair it from the grid.
  await page.getByRole("button", { name: /表示定義を修正.*未完成のルール/ }).first().click();
  await page.getByRole("button", { name: "テーブル書式1を編集" }).click();
  await page.getByLabel("テーブル書式のコード").fill('return row.weight >= 40n && ["dropRate", "weight"].includes(column.name) ? { bold: true, color: "#235678", backgroundColor: "#aabbcc" } : null;');
  await page.getByRole("button", { name: /^適\s*用$/ }).click();
  await page.getByRole("tab", { name: "データ", exact: true }).click();
  await expect(values.first()).toHaveCSS("color", "rgb(35, 86, 120)");
  await expect(values.first()).toHaveCSS("font-weight", "700");
  const weight = page.getByLabel("weight 行1", { exact: true }).first();
  const weightCell = weight.locator("xpath=ancestor::*[@data-column-index][1]");
  const rateCell = values.first().locator("xpath=ancestor::*[@data-column-index][1]");
  const fill = "rgb(170, 187, 204)";
  await expect(weight).toHaveCSS("color", "rgb(35, 86, 120)");
  await expect(weightCell).toHaveCSS("background-color", fill);
  await expect(rateCell).toHaveCSS("background-color", fill);
  await expect(page.getByRole("button", { name: /表示定義を修正/ })).toHaveCount(0);

  await values.first().click();
  await expect(rateCell).toHaveClass(/selected-cell/);
  await expect(rateCell).not.toHaveCSS("box-shadow", "none");
  await expect(rateCell).toHaveCSS("background-color", fill);
  await weightCell.screenshot({ path: test.info().outputPath("formatted-weight.png") });
  await rateCell.screenshot({ path: test.info().outputPath("selected-drop-rate.png") });
  const clipboard = await page.locator(".grid-editor").evaluate(el => {
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    data.setData("text/plain","overwrite");
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    return data.getData("application/x-masterdata");
  });
  expect(JSON.parse(clipboard)).toEqual([["33.33%"]]);
  await expect(values.first()).toHaveText("33.33%");
  await saveAll();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  const disk = parse(await fs.readFile(path.join(root, "sources/000-drop.yaml"), "utf8"));
  expect(Object.keys(disk.records[0])).toEqual(["id", "poolId", "itemId", "weight"]);
  expect(disk.functionColumns).toBeUndefined();
  await page.reload();
  await expect(values.first()).toHaveText("33.33%");
  await expect(values.first()).toHaveCSS("color", "rgb(35, 86, 120)");
  await weight.fill("20");
  await weight.press("Enter");
  await expect(values.first()).toHaveText("20%");
  await expect(weightCell).not.toHaveCSS("background-color", fill);
  await expect(rateCell).not.toHaveCSS("background-color", fill);
});

test("display functions retain even-row styles through pending edits and appends", async () => {
  await selectTableFile("001-others");
  const values = page.locator(".display-text");
  const styled = page.locator(".data-cell .display-cell[data-fill]");
  await expect(values).toHaveText(["30", "50", "9"]);
  await expect(styled).toHaveCount(10);
  // Hold actual worker requests until the pending DOM has been inspected.
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    const pending: (() => void)[] = [];
    let hold = true;
    Worker.prototype.postMessage = function (msg, ...args) {
      const deliver = () => Reflect.apply(send, this, [msg, ...args]);
      if (hold && msg.type === "rows") pending.push(deliver);
      else deliver();
    };
    (window as any).holdDisplay = () => { hold = true; };
    (window as any).resumeDisplay = () => {
      hold = false;
      pending.splice(0).forEach(f => f());
    };
  });
  const resume = () => page.evaluate(() => (window as any).resumeDisplay());
  await page.getByRole("button", { name: /レコードを追加/ }).click();
  await expect(values).toHaveText(["…", "…", "…", "…"]);
  await expect(styled).toHaveCount(10);
  await expect(values.last().locator("..")).not.toHaveAttribute("data-fill");
  await resume();
  await expect(values.first()).toHaveText("30");
  await page.evaluate(() => (window as any).holdDisplay());
  const weight = page.getByLabel("weight 行1", { exact: true });
  await weight.fill("0");
  await weight.press("Enter");
  await expect(values.first()).toHaveText("…");
  await expect(styled).toHaveCount(10);
  await expect(values.first().locator("..")).toHaveAttribute("data-fill", "#EAF3F8");
  await resume();
  await expect(values.first()).toHaveText("0");
  await expect(styled).toHaveCount(5);
  await expect(values.first().locator("..")).not.toHaveAttribute("data-fill");
});

test("display functions virtual grid aggregates ten thousand records while evaluating mounted rows", async () => {
  const values = page.locator(".display-text");
  await expect(values.first()).toHaveText("100ppm", { timeout: 12000 });
  await page.locator(".ant-table-tbody-virtual-holder").evaluate(el => el.scrollTo(0, el.scrollHeight));
  await expect(page.locator('input[value="item-9999"]')).toBeVisible();
  await expect(values.last()).toHaveText("100ppm");
  await page.getByLabel("表を検索").fill("item-9999");
  await expect(values).toHaveText(["100ppm"]);
  const stats = await page.evaluate(() => (window as any).__displayStats as {inits:number, requested:number, firstResultMs:number});
  expect(stats.inits).toBe(1);
  expect(stats.requested).toBeLessThan(200);
  console.log("10,000行の表示計算", stats);
});

test("display functions keep the full group through file scope, insert, delete, reorder and pool changes", async () => {
  await selectTableFile("001-others");
  const values = page.locator(".display-text");
  await expect(values).toHaveText(["30%", "50%", "100%"]);
  await page.getByLabel("行1の操作", {exact:true}).click();
  const moveDown = page.getByRole("menuitem", {name:/下へ/});
  await moveDown.click();
  await expect(values).toHaveText(["50%", "30%", "100%"]);
  await expect(moveDown).toBeHidden();
  await page.getByLabel("行1の操作", {exact:true}).click();
  await page.getByRole("menuitem", {name:/削除/}).click();
  await expect(values).toHaveText(["60%", "100%"]);
  await page.getByRole("button", {name:"元に戻す",exact:true}).click();
  await expect(values).toHaveText(["50%", "30%", "100%"]);
  await page.getByRole("button", {name:/レコードを追加/}).click();
  await expect(values).toHaveText(["50%", "30%", "100%", "—"]);
  const group = page.getByLabel("poolId 行4", {exact:true});
  const weight = page.getByLabel("weight 行4", {exact:true});
  await group.fill("A");
  await group.press("Enter");
  await weight.fill("100");
  await weight.press("Enter");
  await expect(values).toHaveText(["25%", "15%", "100%", "50%"]);
  await group.fill("B");
  await group.press("Enter");
  await expect(values).toHaveText(["50%", "30%", "8.26%", "91.74%"]);
  await page.getByRole("button", {name:"元に戻す",exact:true}).click();
  await expect(values).toHaveText(["25%", "15%", "100%", "50%"]);
});

test("welcome sample demonstrates display functions and alternating rows", async () => {
  await page.getByRole("button", { name: /サンプルで試す/ }).click();
  await expect(page.getByText("冒険の道具箱", { exact: true }).first()).toBeVisible();
  await page.getByLabel("ファイルを検索").fill("drop");
  await page.getByRole("treeitem", { name: "テーブル drop" }).click();
  const values = page.locator(".display-text");
  await expect(values).toHaveText(["20%", "30%", "50%", "100%"]);
  const cell = values.nth(1).locator("xpath=ancestor::*[@data-column-index][1]");
  await expect(cell).toHaveCSS("background-color", "rgb(234, 243, 248)");
});


test("window close preserves or saves drafts according to the confirmation", async () => {
  await page.evaluate(() => {
    (window as any).__closed = false;
    window.desktop.close = async () => { (window as any).__closed = true; };
    (window as any).__command("close");
  });
  await expect.poll(() => page.evaluate(() => (window as any).__closed)).toBe(true);
  await page.evaluate(() => { (window as any).__closed = false; });
  const input = page.getByLabel("message 行1", { exact: true });
  await input.fill("ウィンドウ終了テスト");
  await input.press("Enter");
  await page.evaluate(() => (window as any).__command("close"));
  const dialog = page.getByRole("dialog", { name: "変更内容を保存しますか？" });
  await expect(dialog).toContainText("保存せずに閉じると、変更内容は失われます。");
  await expect(dialog.locator(".ant-modal-confirm-btns button")).toHaveText(["保存しない", "キャンセル", /保\s*存/]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(input).toHaveValue("ウィンドウ終了テスト");
  expect(await page.evaluate(() => (window as any).__closed)).toBe(false);
  await page.evaluate(() => (window as any).__command("close"));
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__closed)).toBe(true);
  expect(await fs.readFile(path.join(root, "sources/announcements/announcement.yaml"), "utf8")).toContain("ウィンドウ終了テスト");
});

test("window close discard and save failure protect data", async () => {
  const input = page.getByLabel("message 行1", { exact: true });
  await input.fill("保存しない変更");
  await input.press("Enter");
  await page.evaluate(() => {
    (window as any).__closed = false;
    window.desktop.close = async () => { (window as any).__closed = true; };
    (window as any).__realSave = window.desktop.save;
    window.desktop.save = async () => { throw new Error("保存エラーのテスト"); };
    (window as any).__command("close");
  });
  const dialog = page.getByRole("dialog", { name: "変更内容を保存しますか？" });
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/保存エラーのテスト/).first()).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(input).toHaveValue("保存しない変更");
  expect(await page.evaluate(() => (window as any).__closed)).toBe(false);
  await dialog.getByRole("button", { name: "保存しない" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__closed)).toBe(true);
  expect(await fs.readFile(path.join(root, "sources/announcements/announcement.yaml"), "utf8")).not.toContain("保存しない変更");
});

test("folder namespaces stop at the parent, confirm reactivation, and survive save and reopen", async () => {
  const settings = page.getByRole("dialog", { name: "プロジェクト設定" });
  const open = () => page.getByRole("button", { name: "プロジェクト設定", exact: true }).click();
  const row = (folder: string) => settings.locator(`[data-namespace-folder="${folder}"]`);
  await open();
  const rootInput = settings.getByRole("textbox", { name: "ルート名前空間" });
  await rootInput.fill("PjName"); await rootInput.press("Enter");
  await settings.getByRole("switch", { name: "フォルダ構成を既定で反映" }).click();
  await settings.getByRole("switch", { name: "Battle/Tutorialを名前空間に含める" }).click();
  await expect(row("Battle/Tutorial/Enemy").locator("code")).toHaveText("PjName.Battle");
  const enemyToggle = settings.getByRole("switch", { name: "Battle/Tutorial/Enemyを名前空間に含める" });
  const confirmModal = page.getByRole("dialog", { name: "親フォルダもONにしますか？" });
  await enemyToggle.click();
  await expect(confirmModal).toBeVisible();
  await confirmModal.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(confirmModal).toBeHidden();
  await expect(enemyToggle).not.toBeChecked();
  await enemyToggle.click();
  await expect(confirmModal).toBeVisible();
  await confirmModal.getByRole("button", { name: "まとめてONにする" }).click();
  await expect(confirmModal).toBeHidden();
  await expect(row("Battle/Tutorial/Enemy").locator("code")).toHaveText("PjName.Battle.Tutorial.Enemy");
  await settings.locator(".ant-drawer-close").click();
  await saveAll();
  await expect.poll(async () => readConfig(await fs.readFile(path.join(root, "masterdata.toml"), "utf8")).namespaces?.root).toBe("PjName");
  await page.reload(); await open();
  await expect(row("Battle/Tutorial/Enemy").locator("code")).toHaveText("PjName.Battle.Tutorial.Enemy");
  await settings.locator(".ant-drawer-close").click();
  await selectSource("schema");
  await page.getByRole("tab", { name: "キーと参照", exact: true }).click();
  await expect(page.locator(".relationships code")).toHaveText("PjName.items");
  await selectSource("rarity");
  await expect(page.locator(".type-editor code")).toHaveText("PjName.types");
});

test("マスター値を作成してセルから参照し、改名・全保存・再読込する", async () => {
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいマスター値$/ }).click();
  const filename = page.getByLabel("項目の名前", { exact: true });
  await filename.fill("Messages");
  await filename.press("Enter");
  await page.getByRole("button", { name: "値を追加", exact: true }).click();
  const key = page.getByLabel("値のキー", { exact: true });
  await key.fill("1001");
  await key.press("Enter");
  const property = page.getByLabel("プロパティ名", { exact: true });
  await property.fill("Welcome");
  await property.press("Enter");
  const value = page.getByLabel("Welcomeの値", { exact: true });
  await value.fill("こんにちは");
  await value.press("Enter");
  await selectSource("announcement");
  await page.getByRole("button", { name: "マスター値を参照", exact: true }).first().click();
  await page.getByRole("combobox", { name: "参照するマスター値" }).click();
  await page.getByText("Messages / 1001 · Welcome", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Messages / 1001（こんにちは）" })).toBeVisible();
  const tableSearch = page.getByRole("textbox", { name: "表を検索" });
  await tableSearch.fill("こんにちは");
  await expect(page.getByRole("button", { name: "Messages / 1001（こんにちは）" })).toBeVisible();
  await tableSearch.fill("");
  await page.getByRole("button", { name: "Messages / 1001（こんにちは）" }).click();
  await page.getByRole("button", { name: "定義を開く", exact: true }).click();
  await expect(key).toHaveValue("1001");
  await page.getByRole("tab", { name: "定義設定" }).click();
  const csharpName = page.getByLabel("C#の型名", { exact: true });
  await csharpName.fill("MessageSettings");
  await csharpName.press("Enter");
  await expect(page.getByRole("button", { name: /0 件の問題/ })).toBeVisible();
  await csharpName.fill("");
  await csharpName.press("Enter");
  await expect(page.getByRole("button", { name: /0 件の問題/ })).toBeVisible();
  await page.getByRole("tab", { name: "値" }).click();
  await key.fill("2002");
  await key.press("Enter");
  await saveAll();
  await expect.poll(async () => fs.readFile(path.join(root, "sources/announcements/announcement.yaml"), "utf8")).toContain("key: 2002");
  await page.reload();
  await selectSource("announcement");
  await page.getByRole("button", { name: "Messages / 2002（こんにちは）" }).click();
  await page.getByRole("button", { name: "直接値にする" }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue("こんにちは");
});

test("マスター値の一覧で追加・移動・検索・診断ジャンプと参照切れの保持を確認する", async () => {
  const grid = page.locator(".master-list");
  const rows = grid.locator("tbody tr");
  await selectSource("Limits");
  await expect(page.locator(".editor-title .source-kind-label")).toHaveText("MASTER VALUE");
  await expect(rows).toHaveCount(36);
  expect((await rows.first().boundingBox())!.height).toBeGreaterThanOrEqual(40);
  if (process.env.WORKBENCH_CAPTURE)
    await page.screenshot({path:path.join(process.env.WORKBENCH_CAPTURE, test.info().project.name + "-master-values.png"), animations:"disabled"});
  await rows.first().getByLabel("値を移動").dragTo(rows.nth(2));
  await expect(rows.nth(2).getByLabel("値のキー")).toHaveValue("1");
  const search = page.getByRole("textbox", {name:"値を検索"});
  await search.fill("Limit36");
  await expect(rows).toHaveCount(1);
  await page.getByRole("button",{name:"値を追加"}).click();
  const key = rows.last().getByLabel("値のキー");
  await expect(key).toBeFocused();
  await expect(key).toBeInViewport();
  await key.fill("2");
  await key.press("Enter");
  await search.fill("Limit20");
  await page.getByRole("button",{name:/1 件の問題/}).click();
  await page.locator(".problem-item").first().click();
  await expect(key).toBeFocused();
  await expect(key).toBeInViewport();
  await expect(rows.last().locator('[aria-invalid="true"]')).toHaveCount(1);
  await key.fill("37");
  await key.press("Enter");
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(35).locator('[data-column="key"]')).toBeFocused();
  await page.getByRole("button",{name:"問題を閉じる"}).click();
  await page.getByRole("tab",{name:"定義設定"}).click();
  await page.getByRole("button",{name:/announcement.yaml · 1 行 · message/}).click();
  const ref = page.getByRole("button",{name:/Limits \/ 1（/});
  await expect(ref).toBeVisible();
  expect(await ref.evaluate(el => el.getBoundingClientRect().right <= el.closest(".data-cell")!.getBoundingClientRect().right)).toBe(true);
  await selectSource("Limits");
  await page.getByRole("button", { name: "Limit1の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await page.getByRole("button",{name:"値を追加"}).click();
  await expect(key).toHaveValue("38");
  await selectSource("announcement");
  await expect(page.getByRole("button",{name:"Limits / 1（参照エラー）"})).toBeVisible();
});

test("検索で隠れた選択行がDelete・Backspaceで削除されない", async () => {
  await selectSource("announcement");
  await page.locator(".row-number", { hasText: /^1$/ }).click();
  await expect(page.getByRole("button", { name: "1件を削除" })).toBeVisible();
  const search = page.getByRole("textbox", { name: "表を検索" });
  await search.fill("収穫祭");
  await expect(page.locator(".data-grid .ant-table-row")).toHaveCount(1);
  // 隠れた行の選択は解除され、見えているセルをクリックして Delete / Backspace しても ID 1 は消えない
  await page.locator(".data-cell").nth(1).click();
  await page.locator(".grid-editor").focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Backspace");
  await search.fill("");
  await saveAll();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  const saved = parse(
    await fs.readFile(path.join(root, "sources/announcements/announcement.yaml"), "utf8"),
  );
  expect(saved.records.map((r: any) => Number(r.id))).toEqual([1, 2, 3]);
});

test("large virtual grid retains uncommitted input across offscreen scroll and follows End horizontally", async () => {
  await selectSource("announcement");
  const firstMessage = page.getByLabel("message 行1", { exact: true });
  await firstMessage.click();
  await firstMessage.fill("スクロール後も残る編集");
  const holder = page.locator(".ant-table-tbody-virtual-holder");
  await holder.evaluate((el) => {
    el.scrollTop = 6000;
  });
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveCount(0);
  await saveAll();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  const saved = parse(
    await fs.readFile(path.join(root, "sources/announcements/announcement.yaml"), "utf8"),
  );
  expect(saved.records[0].message).toBe("スクロール後も残る編集");

  // 水平方向のキーボード移動（End）にヘッダー・本体スクロールが追従する
  await holder.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.locator(".data-cell").first().click();
  await page.locator(".grid-editor").focus();
  await page.keyboard.press("End");
  await expect
    .poll(() =>
      page.locator(".ant-table-header").evaluate((el) => el.scrollLeft),
    )
    .toBeGreaterThan(1000);
});

test("参照中マスター値のキー重複変更は誤統合を防ぎ、参照ジャンプとExplorer複数選択が機能する", async () => {
  // マスター値 Limits を作成し 2 項目を announcement の 2 行から参照
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいマスター値$/ }).click();
  const filename = page.getByLabel("項目の名前", { exact: true });
  await filename.fill("Limits");
  await filename.press("Enter");
  await page.getByRole("button", { name: "値を追加", exact: true }).click();
  await page.getByLabel("値のキー", { exact: true }).first().fill("1");
  await page.getByLabel("値のキー", { exact: true }).first().press("Enter");
  await page.getByLabel("Value1の値", { exact: true }).fill("通常の案内");
  await page.getByLabel("Value1の値", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "値を追加", exact: true }).click();
  await page.getByLabel("値のキー", { exact: true }).nth(1).fill("2");
  await page.getByLabel("値のキー", { exact: true }).nth(1).press("Enter");
  await page.getByLabel("Value2の値", { exact: true }).fill("緊急の案内");
  await page.getByLabel("Value2の値", { exact: true }).press("Enter");

  await selectSource("announcement");
  const refButtons = page.getByRole("button", { name: "マスター値を参照", exact: true });
  await refButtons.nth(0).click();
  await page.getByRole("combobox", { name: "参照するマスター値" }).click();
  await page.getByText("Limits / 1 · Value1", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Limits / 1（通常の案内）" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "参照するマスター値" })).toHaveCount(0);
  await refButtons.first().click();
  await page.getByRole("combobox", { name: "参照するマスター値" }).click();
  await page.getByText("Limits / 2 · Value2", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Limits / 2（緊急の案内）" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "参照するマスター値" })).toHaveCount(0);

  await selectSource("Limits");
  const firstKey = page.getByLabel("値のキー", { exact: true }).first();
  await firstKey.fill("2");
  await firstKey.press("Enter");
  await expect(page.getByText(/重複するため変更できません/)).toBeVisible();
  await expect(firstKey).toHaveValue("1");
  await firstKey.fill("3");
  await firstKey.press("Enter");
  await saveAll();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  const saved = parse(
    await fs.readFile(path.join(root, "sources/announcements/announcement.yaml"), "utf8"),
  );
  expect(saved.records.slice(0, 2).map((r: any) => r.message.$masterValue.key)).toEqual([3, 2]);
  await expect(page.getByRole("button", { name: /0 件の問題/ })).toBeVisible();

  // 参照先ジャンプが対象行（2行目以降）を選択状態にする
  await selectSource("quest");
  await page.getByRole("button", { name: "参照先へ移動" }).first().click();
  await expect(page.locator(".file-tab[aria-selected='true']")).toContainText("common");
  await expect(page.locator(".data-cell.selected-cell")).toHaveCount(1);

  // Explorer で 2 ファイルを Cmd/Ctrl 複数選択しても解除されない
  const tree = page.locator(".explorer");
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await tree.locator('.tree-name[title="types"]').click();
  await tree.locator('.tree-name[title="types/rarity.yaml"]').click();
  await tree.locator('.tree-name[title="types/item-flags.yaml"]').click({ modifiers: [modifier] });
  await expect(tree.locator(".ant-tree-node-selected")).toHaveCount(2);
});

test("モーダル表示中のTauriショートカットは背後セッションを変更しない", async () => {
  await selectSource("announcement");
  const msg = page.getByLabel("message 行1", { exact: true });
  await msg.fill("モーダル前編集");
  await msg.press("Enter");
  await page.getByRole("button", { name: "表示設定", exact: true }).click();
  await page.getByRole("button", { name: "関数列を追加", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.evaluate(() => (window as any).__command("undo"));
  await page.evaluate(() => (window as any).__command("close-file"));
  await page.getByRole("button", { name: /キャンセル|取\s*消/ }).click();
  await page.getByRole("tab", { name: "データ", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue("モーダル前編集");
});

test("OSのprefers-reduced-motion変更に動的追従し、ダークモード動的書式背景で文字コントラストを保つ", async () => {
  // 初期状態（motion: "system"）でOS設定を後からreduceにすると即時追従する
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "false");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "true");

  // OSがreduceでも、ユーザーが明示的に「ON」を選ぶとモーションが有効化される
  await page.evaluate(() => (window as any).__command("editor-settings"));
  const settings = page.getByRole("dialog", { name: "エディター設定", exact: true });
  await settings.getByRole("radiogroup", { name: "モーション" }).getByText("ON", { exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "false");
  await settings.getByRole("radiogroup", { name: "モーション" }).getByText("OS設定", { exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "true");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "false");

  // ダークテーマで drop テーブルを開き、#EAF3F8 偶数行の文字色が濃色で高コントラストであることを検証
  await settings.getByText("ダーク", { exact: true }).click();
  await settings.locator(".ant-drawer-close").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.locator('.tree-name[title="drop"]').click();
  await page.locator('.tree-name[title="drop/drop.yaml"]').click();
  const coloredCell = page.locator('.display-cell[data-fill="#EAF3F8"]').first();
  await expect(coloredCell).toBeVisible();
  const ink = await coloredCell.getAttribute("data-ink");
  expect(ink).toBeTruthy();
  const color = await coloredCell.evaluate((el) => {
    const input = el.querySelector<HTMLElement>("input, .display-text");
    return getComputedStyle(input ?? el).color;
  });
  // Dark ink on #EAF3F8 (rgb components all < 80, not white text!)
  const match = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  expect(match).toBeTruthy();
  expect(Number(match![1])).toBeLessThan(80);
  expect(Number(match![2])).toBeLessThan(80);
  expect(Number(match![3])).toBeLessThan(80);
});

test("マージ前QA回帰: 動的書式Select/Switch/Flagsコントラスト・無変更blur dirty解除・構文エラータブ・Escape後Tab・保存連打コアレス・Build名", async () => {
  // m-6: Buildボタンのアクセシブル名がアイコン混入なしの "Build" であること
  await expect(page.getByRole("button", { name: "Build", exact: true })).toBeVisible();

  // M-2: 入力してBackspaceで元に戻してblurすると dirty が false へ戻ること
  await page.evaluate(() => {
    const log: boolean[] = [];
    (window as any).__dirtyLog = log;
    const orig = window.desktop.dirty;
    window.desktop.dirty = (v: boolean) => {
      log.push(v);
      orig(v);
    };
  });
  const msg = page.getByLabel("message 行1", { exact: true });
  await msg.click();
  await page.keyboard.type("X");
  await page.keyboard.press("Backspace");
  await msg.blur();
  const dirtyLog = await page.evaluate(() => (window as any).__dirtyLog as boolean[]);
  expect(dirtyLog.at(-1)).toBe(false);

  // M-4: Escape後にTabで検索欄ではなく次のセルへ移動すること
  await page.getByLabel("id 行1", { exact: true }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(page.locator(".data-cell.selected-cell")).toHaveAttribute("data-column-index", "1");

  // m-2: 低速保存中の保存連打は不要な重複IPCを実行しない
  let release!: () => void;
  saveGate = new Promise<void>((r) => {
    release = r;
  });
  await msg.fill("コアレス確認");
  await msg.press("Enter");
  await page.evaluate(() => {
    (window as any).__command("save");
    (window as any).__command("save");
    (window as any).__command("save");
  });
  await expect.poll(() => calls.filter((c) => c === "save").length).toBe(1);
  release();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  await page.waitForTimeout(200);
  expect(calls.filter((c) => c === "save")).toHaveLength(1);
  saveGate = undefined;

  // M-3: YAML構文エラー時はソースタブがアクティブ固定され他タブが無効化・エラーバナー表示される
  await page.getByRole("tab", { name: /ソース/ }).click();
  const raw = page.getByLabel("YAMLソース", { exact: true });
  await raw.fill("kind: schema\nfields: [unclosed");
  await raw.blur();
  await expect(page.getByText("YAML構文エラーのためソース表示になっています")).toBeVisible();
  await expect(page.getByRole("tab", { name: "データ", exact: true })).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("tab", { name: /ソース/ })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByRole("tab", { name: "データ", exact: true })).not.toHaveAttribute("aria-disabled", "true");

  // M-1: ダークモードで背景色のみ動的書式(#EAF3F8)のEnum/Flags/Bool(False)セルが濃色文字で読めること
  await page.evaluate(() => (window as any).__command("editor-settings"));
  const settings = page.getByRole("dialog", { name: "エディター設定", exact: true });
  await settings.getByText("ダーク", { exact: true }).click();
  await settings.locator(".ant-drawer-close").click();

  await selectSource("schema");
  await page.getByRole("button", { name: "表示設定", exact: true }).click();
  await page.getByRole("button", { name: "テーブル書式を追加", exact: true }).click();
  const rule = page.getByRole("dialog", { name: "テーブル書式の編集" });
  await rule.getByLabel("テーブル書式の名前").fill("明背景テスト");
  await rule.getByLabel("テーブル書式のコード").fill('return { backgroundColor: "#EAF3F8" };');
  await rule.getByRole("button", { name: /^適\s*用$/ }).click();
  await page.getByRole("tab", { name: "データ", exact: true }).click();
  await expect(page.locator('.display-cell[data-fill="#EAF3F8"]').first()).toBeVisible();

  // Enum(rarity)のテキスト色が濃色（r,g,b < 80）
  const rarityColor = await page
    .locator('[data-column-index="3"] .display-cell[data-fill="#EAF3F8"] .ant-select-content, [data-column-index="3"] .display-cell[data-fill="#EAF3F8"] .ant-select-selection-item')
    .first()
    .evaluate((el) => getComputedStyle(el).color);
  const rm = rarityColor.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  expect(rm).toBeTruthy();
  expect(Math.max(Number(rm![1]), Number(rm![2]), Number(rm![3]))).toBeLessThan(80);

  // Bool(False)のテキスト色が濃色
  const uncheckedColor = await page
    .locator('[data-column-index="4"] .display-cell[data-fill="#EAF3F8"] .ant-switch:not(.ant-switch-checked) .ant-switch-inner-unchecked')
    .first()
    .evaluate((el) => getComputedStyle(el).color);
  const um = uncheckedColor.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  expect(um).toBeTruthy();
  expect(Math.max(Number(um![1]), Number(um![2]), Number(um![3]))).toBeLessThan(80);

  // ビルドドロワーをEscapeで閉じた後にフォーカスが閉じたドロワーへ置き去りにならないこと
  await page.getByRole("button", { name: "ビルドの操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "実行結果を表示" }).click();
  await expect(page.getByRole("dialog", { name: "Build / Publish" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Build / Publish" })).toBeHidden();
  const strandedInClosedDrawer = await page.evaluate(
    () => Boolean(document.activeElement?.closest(".ant-drawer:not(.ant-drawer-open)")),
  );
  expect(strandedInClosedDrawer).toBe(false);

  // モーションOFF時にプレビュータブの置換・タブ終了がinertなゾンビタブを残さず即座に破棄されること
  await page.getByRole("button", { name: "モーション: ON", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "true");
  await selectSource("rarity");
  await selectSource("quest");
  await expect(page.locator(".file-tab-slot[inert]")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "rarity", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "questを閉じる", exact: true }).click();
  await expect(page.locator(".file-tab-slot[inert]")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "quest", exact: true })).toHaveCount(0);
});

test("シリアライズ番号の入力は 65535 までを受け付ける", async () => {
  await selectSource("combat-stats");
  const key = page.getByLabel("項目1の番号", { exact: true });
  await expect(key).toHaveValue("0");
  await key.fill("65536");
  await key.press("Enter");
  await expect(
    page.getByText("シリアライズ番号は0〜65535の整数を入力してください。"),
  ).toBeVisible();
  await expect(key).toHaveValue("0");
  await key.fill("65535");
  await key.press("Enter");
  await expect(key).toHaveValue("65535");
});
