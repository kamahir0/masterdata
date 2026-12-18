import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";

let seed: { path: string; text: string }[];
test.beforeAll(async () => {
  seed = [];
  async function walk(relative: string) {
    for (const entry of await fs.readdir(
      path.join("samples/Adventure", relative),
      { withFileTypes: true },
    )) {
      const name = [relative, entry.name].filter(Boolean).join("/");
      if (entry.isDirectory()) await walk(name);
      else if (name === "masterdata.toml" || /\.ya?ml$/.test(name))
        seed.push({
          path: name,
          text: await fs.readFile(path.join("samples/Adventure", name), "utf8"),
        });
    }
  }
  await walk("");
});
test.beforeEach(async ({ page, browserName, context }, info) => {
  if (info.title.startsWith("browser unsupported")) {
    await context.addInitScript(() => {
      delete window.showDirectoryPicker;
    });
    await page.goto("http://127.0.0.1:5173");
    return;
  }
  test.skip(
    browserName !== "chromium",
    "Writing requires File System Access; unsupported UI is checked separately.",
  );
  // Only the picker is substituted. IO uses Chromium's real persistent directory,
  // file handles and writable streams; no DesktopAPI / native backend bridge.
  await context.addInitScript(
    ({ files }) => {
      const control = ((window as any).__browserTest = {
        calls: 0,
        denied: false,
        mode: "normal",
        closed: 0,
        crashed: false,
        release: null as null | (() => void),
      });
      for (const name of ["queryPermission", "requestPermission"]) {
        const original = (FileSystemHandle.prototype as any)[name];
        (FileSystemHandle.prototype as any)[name] = function (...args: any[]) {
          if (control.denied) return Promise.resolve("denied");
          if (name === "queryPermission") {
            const override = sessionStorage.getItem(
              "__browserTestQueryPermission",
            );
            if (override) return Promise.resolve(override);
          }
          return original.apply(this, args);
        };
      }
      const record = () => {
        control.calls++;
        if (control.crashed)
          throw new DOMException("permission revoked", "NotAllowedError");
      };
      for (const [prototype, names] of [
        [
          FileSystemDirectoryHandle.prototype,
          ["getDirectoryHandle", "getFileHandle", "removeEntry", "values"],
        ],
        [FileSystemFileHandle.prototype, ["getFile", "createWritable"]],
      ] as const)
        for (const name of names) {
          const original = (prototype as any)[name];
          (prototype as any)[name] = function (...args: any[]) {
            record();
            if (
              name === "removeEntry" &&
              control.mode === "crash-cleanup" &&
              String(args[0]).endsWith(".json")
            ) {
              control.crashed = true;
              throw new DOMException("permission revoked", "NotAllowedError");
            }
            return original.apply(this, args);
          };
        }
      const original = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        const stream = await original.apply(this, args);
        const close = stream.close.bind(stream);
        const filename = this.name;
        stream.close = async () => {
          if (!filename.endsWith(".json")) {
            if (control.mode === "gate")
              await new Promise<void>((resolve) => {
                control.release = resolve;
              });
            if (control.mode === "crash" && control.closed++ >= 1) {
              control.crashed = true;
              throw new DOMException("permission revoked", "NotAllowedError");
            }
          }
          await close();
        };
        return stream;
      };
      (window as any).showDirectoryPicker = async () => {
        if (control.mode === "cancel")
          throw new DOMException("cancel", "AbortError");
        if (control.mode === "deny")
          throw new DOMException("denied", "NotAllowedError");
        const root = await navigator.storage.getDirectory();
        if (control.mode === "other")
          return root.getDirectoryHandle("another-project", { create: true });
        if (control.mode === "other-project") {
          const other = await root.getDirectoryHandle("another-project", {
            create: true,
          });
          const toml = await (
            await other.getFileHandle("masterdata.toml", { create: true })
          ).createWritable();
          await toml.write('name = "別プロジェクト"\n');
          await toml.close();
          const sources = await other.getDirectoryHandle("sources", {
            create: true,
          });
          const yaml = await (
            await sources.getFileHandle("other.yaml", { create: true })
          ).createWritable();
          await yaml.write(
            "kind: schema\ntable: Other\nprimaryKey:\n  fields:\n    - id\nfields:\n  - key: 0\n    name: id\n    type: int\n  - key: 1\n    name: title\n    type: string\nrecords:\n  - id: 1\n    title: 別プロジェクトの行\n",
          );
          await yaml.close();
          return other;
        }
        if (control.mode === "grant") control.denied = false;
        if (control.mode === "empty") {
          for await (const name of (root as any).keys())
            await root.removeEntry(name, { recursive: true });
          return root;
        }
        try {
          await root.getDirectoryHandle("sources");
          return root;
        } catch {}
        for (const file of files) {
          const names = file.path.split("/");
          const name = names.pop()!;
          let dir = root;
          for (const folder of names)
            dir = await dir.getDirectoryHandle(folder, { create: true });
          const stream = await (
            await dir.getFileHandle(name, { create: true })
          ).createWritable();
          await stream.write(file.text);
          await stream.close();
        }
        return root;
      };
    },
    { files: seed },
  );
  await page.goto("http://127.0.0.1:5173");
});
async function open(page: Page) {
  const table = page.getByLabel("message 行1", { exact: true });
  const button = page.getByRole("button", { name: /プロジェクトを開く/ });
  const first = await Promise.race([
    table
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "table" as const),
    button
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "button" as const),
  ]);
  if (first === "button") {
    await button.click();
  }
  await expect(table).toBeVisible();
}
async function read(page: Page, name: string) {
  return page.evaluate(async (path) => {
    const names = path.split("/"),
      name = names.pop()!;
    let dir = await navigator.storage.getDirectory();
    for (const folder of names) dir = await dir.getDirectoryHandle(folder);
    return (await (await dir.getFileHandle(name)).getFile()).text();
  }, name);
}
async function saveAll(page: Page) {
  await page.getByRole("button", { name: "保存方法", exact: true }).click();
  await page.getByRole("menuitem", { name: "すべて保存", exact: true }).click();
}
async function select(page: Page, name: string) {
  await page.getByLabel("ファイルを検索").fill(name);
  await page
    .locator(".tree-name")
    .filter({ hasText: new RegExp(`^${name}$`) })
    .click();
  await page.getByLabel("ファイルを検索").fill("");
}
test("browser static UI opens without native bridge, edits in memory, hides generation and saves compatible text", async ({
  page,
}) => {
  await expect(page.getByRole("button", { name: /新しく作る/ })).toBeEnabled();
  await open(page);
  await expect(
    page.getByRole("button", { name: "Build", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByLabel("出力プロファイル", { exact: true }),
  ).toHaveCount(0);
  const config = await read(page, "masterdata.toml");
  const before = await read(page, "sources/announcements/announcement.yaml");
  const calls = await page.evaluate(() => (window as any).__browserTest.calls);
  await page.getByLabel("message 行1", { exact: true }).fill("Browser保存");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "Browser保存",
  );
  expect(await page.evaluate(() => (window as any).__browserTest.calls)).toBe(
    calls,
  );
  expect(await read(page, "sources/announcements/announcement.yaml")).toBe(
    before,
  );
  await page
    .getByRole("button", { name: "プロジェクト設定", exact: true })
    .click();
  await expect(page.getByText("Publishの出力先", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByText("出力プロファイル", { exact: true })).toHaveCount(
    0,
  );
  await page
    .getByRole("textbox", { name: "プロジェクト名", exact: true })
    .fill("Browser Project");
  await page
    .getByRole("textbox", { name: "プロジェクト名", exact: true })
    .press("Tab");
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.keyboard.press("ControlOrMeta+s");
  await expect
    .poll(() => read(page, "sources/announcements/announcement.yaml"))
    .toContain("Browser保存");
  expect(await read(page, "masterdata.toml")).toBe(config);
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "未保存の変更",
  );
  await saveAll(page);
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(await read(page, "masterdata.toml")).toContain("Browser Project");
  await page.screenshot({ path: ".build/browser-editor.png" });
});
test("browser picker cancellation and rejected opens preserve the existing draft", async ({
  page,
}) => {
  await open(page);
  await page.getByLabel("message 行1", { exact: true }).fill("保持するdraft");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  for (const mode of ["cancel", "deny"]) {
    await page.evaluate((mode) => {
      (window as any).__browserTest.mode = mode;
    }, mode);
    await page.getByRole("button", { name: /開く$/, exact: false }).click();
    await page
      .getByRole("button", { name: "破棄して続ける", exact: true })
      .click();
    await expect(page.locator(".ant-modal-wrap")).toBeHidden();
    await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
      "保持するdraft",
    );
    await expect(page.locator(".save-state")).toHaveAttribute(
      "aria-label",
      "未保存の変更",
    );
  }
});
test("browser edit during Save retains newer dirty input", async ({ page }) => {
  await open(page);
  await page.getByLabel("message 行1", { exact: true }).fill("captured");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  await page.evaluate(() => {
    (window as any).__browserTest.mode = "gate";
  });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => !!(window as any).__browserTest.release))
    .toBe(true);
  await page.getByLabel("message 行1", { exact: true }).fill("newer");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  await page.evaluate(() => {
    (window as any).__browserTest.mode = "normal";
    (window as any).__browserTest.release();
  });
  await expect
    .poll(() => read(page, "sources/announcements/announcement.yaml"))
    .toContain("captured");
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "newer",
  );
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "未保存の変更",
  );
  await saveAll(page);
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
});
test("browser multi-tab conflict does not overwrite a newer saved file", async ({
  page,
  context,
}) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("http://127.0.0.1:5173");
  await open(other);
  await page.getByLabel("message 行1", { exact: true }).fill("tab one");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  await other.getByLabel("message 行1", { exact: true }).fill("tab two");
  await other.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    other.getByText(/内容を確認できません: sources\/announcements/),
  ).toBeVisible();
  await expect(other.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "未保存の変更",
  );
  expect(await read(page, "sources/announcements/announcement.yaml")).toContain(
    "tab one",
  );
});
test("browser interrupted multi-file save survives page reload and restores verified originals through recovery UI", async ({
  page,
}) => {
  await open(page);
  const original = await read(page, "sources/announcements/announcement.yaml");
  await page.getByLabel("message 行1", { exact: true }).fill("partial save");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  await select(page, "rarity");
  await page.getByRole("button", { name: /候補を追加$/, exact: false }).click();
  await page.evaluate(() => {
    (window as any).__browserTest.mode = "crash";
  });
  await saveAll(page);
  await expect(
    page.getByRole("dialog", { name: "中断した保存の復旧", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存前へ復旧", exact: true }),
  ).toBeVisible();
  let warned = false;
  page.once("dialog", async (dialog) => {
    warned = dialog.type() === "beforeunload";
    await dialog.accept();
  });
  await page.reload();
  expect(warned).toBe(true);
  const dialog = page.getByRole("dialog", {
    name: "中断した保存の復旧",
    exact: true,
  });
  const openButton = page.getByRole("button", { name: /プロジェクトを開く/ });
  const first = await Promise.race([
    dialog
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "dialog" as const),
    openButton
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "button" as const),
  ]);
  if (first === "button") {
    await openButton.click();
  }
  await expect(dialog).toBeVisible();
  await expect(
    page.getByText("保存予定", { exact: false }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存済み内容を採用", exact: true }),
  ).toHaveCount(0);
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "復旧JSONをダウンロード", exact: true })
    .click();
  const downloadPath = await (await download).path();
  expect(JSON.parse(await fs.readFile(downloadPath!, "utf8"))).toBeTruthy();
  await page.getByRole("button", { name: "保存前へ復旧", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "中断した保存の復旧", exact: true }),
  ).toHaveCount(0);
  expect(await read(page, "sources/announcements/announcement.yaml")).toBe(
    original,
  );
  await open(page);
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "冒険へようこそ",
  );
});

test("browser live recovery can be dismissed, keeps newer input and Undo, and allows resaving without reopening", async ({
  page,
}) => {
  await open(page);
  await page.getByLabel("message 行1", { exact: true }).fill("captured");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  await select(page, "rarity");
  await page.getByRole("button", { name: /候補を追加$/ }).click();
  await page.evaluate(() => {
    (window as any).__browserTest.mode = "crash";
  });
  await saveAll(page);
  const dialog = page.getByRole("dialog", {
    name: "中断した保存の復旧",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await dialog.locator(".ant-modal-close").click();
  await select(page, "announcement");
  await page
    .getByLabel("message 行1", { exact: true })
    .fill("newer retained draft");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  await page.evaluate(() => {
    (window as any).__browserTest.mode = "normal";
    (window as any).__browserTest.crashed = false;
  });
  await page
    .getByRole("button", { name: "復旧情報を開く", exact: true })
    .click();
  await page.getByRole("button", { name: "保存前へ復旧", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "newer retained draft",
  );
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "未保存の変更",
  );
  await saveAll(page);
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(await read(page, "sources/announcements/announcement.yaml")).toContain(
    "newer retained draft",
  );
  expect(await read(page, "sources/types/rarity.yaml")).toContain("Member1");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "captured",
  );
});

test("browser create initializes the chosen folder, guards existing projects and resumes the session", async ({
  page,
}) => {
  const dialog = page.getByRole("dialog", { name: "新しいプロジェクト" });
  const name = dialog.getByLabel("新しいプロジェクト名");
  const create = page.getByRole("button", { name: /新しく作る/ });
  const choose = dialog.getByRole("button", { name: "保存先を選択" });
  const mode = (value: string) =>
    page.evaluate((value) => {
      (window as any).__browserTest.mode = value;
    }, value);
  await create.click();
  await expect(dialog).toContainText("既存のファイルは変更しません");
  await name.fill("上書き禁止");
  // The fake picker seeds the sample project into the folder on first use.
  await mode("normal");
  await choose.click();
  await expect(page.getByText(/すでにプロジェクト/)).toBeVisible();
  const before = await read(page, "masterdata.toml");
  await expect(dialog).toBeVisible();
  expect(await read(page, "masterdata.toml")).toBe(before);
  // Invalid names never reach the picker.
  await name.fill("a/b");
  await mode("cancel");
  await choose.click();
  await expect(page.getByText(/フォルダ名に使える文字/)).toBeVisible();
  // Cancelling the picker keeps the modal and its input.
  await name.fill("新規Project");
  await choose.click();
  await expect(dialog).toBeVisible();
  await expect(name).toHaveValue("新規Project");
  // An empty folder becomes the project root itself.
  await mode("empty");
  await choose.click();
  await expect(page.getByLabel("プロジェクト設定")).toBeVisible();
  expect(await read(page, "masterdata.toml")).toContain('name = "新規Project"');
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const names: string[] = [];
      for await (const name of (root as any).keys()) names.push(name);
      return names.sort();
    }),
  ).toEqual(["masterdata.toml", "sources"]);
  // The handle is persisted, so a reload reopens the new project.
  await page.reload();
  await expect(
    page.getByRole("button", { name: /プロジェクト設定/ }),
  ).toBeVisible();
});

test("browser unsupported environment shows a clear explanation and no enabled picker", async ({
  page,
}) => {
  await expect(
    page.getByRole("button", { name: /プロジェクトを開く/ }),
  ).toBeDisabled();
  await expect(page.getByText(/この環境では編集できません/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Build|Publish/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: /新しく作る/ })).toBeDisabled();
});

test("browser invalid or missing project config preserves prior edits and identifies the bad file", async ({
  page,
}) => {
  await open(page);
  const config = await read(page, "masterdata.toml");
  await page.getByLabel("message 行1", { exact: true }).fill("retained");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  for (const text of [null, "name = [", 'name = "x"\nprofiles = []']) {
    await page.evaluate(async (text) => {
      const root = await navigator.storage.getDirectory();
      if (text === null) await root.removeEntry("masterdata.toml");
      else {
        const stream = await (
          await root.getFileHandle("masterdata.toml", { create: true })
        ).createWritable();
        await stream.write(text);
        await stream.close();
      }
    }, text);
    await page.getByRole("button", { name: /開く$/ }).click();
    await page
      .getByRole("button", { name: "破棄して続ける", exact: true })
      .click();
    await expect(page.locator(".ant-modal-wrap")).toBeHidden();
    await expect(
      page.getByText(/masterdata.toml.*(?:ありません|Error)/).last(),
    ).toBeVisible();
    await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
      "retained",
    );
  }
  await page.evaluate(async (text) => {
    const root = await navigator.storage.getDirectory();
    const stream = await (
      await root.getFileHandle("masterdata.toml")
    ).createWritable();
    await stream.write(text);
    await stream.close();
  }, config);
});

test("browser raw syntax errors save without a build gate and can be repaired through the shared source editor", async ({
  page,
}) => {
  await open(page);
  const original = await read(page, "sources/announcements/announcement.yaml");
  await page.getByRole("tab", { name: /ソース/ }).click();
  const raw = "kind: schema\ntable: Broken\nfields: [\n";
  await page.getByLabel("YAMLソース", { exact: true }).fill(raw);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(await read(page, "sources/announcements/announcement.yaml")).toBe(raw);
  await page
    .getByLabel("YAMLソース", { exact: true })
    .fill(original + "\n# Browser repair\n");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  await page.getByRole("tab", { name: "データ", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "冒険へようこそ",
  );
  expect(await read(page, "sources/announcements/announcement.yaml")).toContain(
    "# Browser repair",
  );
});

test("browser explicit reauthorization preserves drafts, rejects another folder and does not implicitly save", async ({
  page,
}) => {
  await open(page);
  const original = await read(page, "sources/announcements/announcement.yaml");
  await page
    .getByLabel("message 行1", { exact: true })
    .fill("permission draft");
  await page.getByLabel("message 行1", { exact: true }).press("Tab");
  await page.evaluate(() => {
    (window as any).__browserTest.denied = true;
  });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/読み書きが許可されていません/)).toBeVisible();
  expect(await read(page, "sources/announcements/announcement.yaml")).toBe(
    original,
  );
  for (const mode of ["cancel", "other", "grant"]) {
    await page.evaluate((mode) => {
      (window as any).__browserTest.mode = mode;
    }, mode);
    await page.getByRole("button", { name: "保存方法", exact: true }).click();
    await page
      .getByRole("menuitem", {
        name: "フォルダのアクセスを再許可",
        exact: true,
      })
      .click();
    if (mode === "other")
      await expect(page.getByText(/元と同じフォルダ/)).toBeVisible();
    if (mode === "grant")
      await expect(
        page.getByText(/フォルダへのアクセスを許可しました/),
      ).toBeVisible();
    await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
      "permission draft",
    );
    await expect(page.locator(".save-state")).toHaveAttribute(
      "aria-label",
      "未保存の変更",
    );
    expect(await read(page, "sources/announcements/announcement.yaml")).toBe(
      original,
    );
  }
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(await read(page, "sources/announcements/announcement.yaml")).toContain(
    "permission draft",
  );
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "冒険へようこそ",
  );
});

test("browser reopens recent project automatically on reload when permission is granted", async ({
  page,
}) => {
  await open(page);
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "冒険へようこそ",
  );
  await page.reload();
  await expect(page.getByLabel("message 行1", { exact: true })).toBeVisible();
  await expect(page.getByLabel("message 行1", { exact: true })).toHaveValue(
    "冒険へようこそ",
  );
});

test("browser unsupported welcome identifies the build version and serves its favicon", async ({
  page,
}) => {
  const { version } = JSON.parse(await fs.readFile("package.json", "utf8"));
  const label = page.getByLabel("アプリのバージョン", { exact: true });
  await expect(label).toBeVisible();
  await expect(label).toHaveText(`v${version}`);
  expect(
    await label.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
  ).toBeLessThan(14);
  const icon = await page
    .locator('link[rel="icon"]')
    .evaluate((el) => (el as HTMLLinkElement).href);
  const response = await page.request.get(icon);
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toContain("image/svg+xml");
  expect(await response.text()).toContain("<svg");
});

test("browser guarded navigation confirms unsaved edits, preserves drafts/Undo/tabs on cancel, and saves before switching project", async ({
  page,
}) => {
  await open(page);
  const originalAnnouncement = await read(
    page,
    "sources/announcements/announcement.yaml",
  );
  const originalRarity = await read(page, "sources/types/rarity.yaml");
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  const message = page.getByLabel("message 行1", { exact: true });
  await message.fill("1回目の編集");
  await message.press("Tab");
  await message.fill("2回目の未保存draft");
  await message.press("Tab");
  await select(page, "rarity");
  await page.locator('.file-tab[aria-selected="true"]').dblclick();
  await page.getByRole("button", { name: /候補を追加$/ }).click();
  await select(page, "combat-stats");
  await expect(page.locator(".file-tab")).toHaveCount(3);
  await expect(page.locator(".preview-tab")).toHaveCount(1);
  await page.getByRole("tab", { name: /^announcement/ }).click();

  const callsBeforeCancel = await page.evaluate(
    () => (window as any).__browserTest.calls,
  );
  await page.getByRole("button", { name: /開く$/ }).click();
  const confirmDialog = page.getByRole("dialog", {
    name: "変更を保存しますか？",
    exact: true,
  });
  await expect(confirmDialog).toBeVisible();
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

  expect(await page.evaluate(() => (window as any).__browserTest.calls)).toBe(
    callsBeforeCancel,
  );
  expect(await read(page, "sources/announcements/announcement.yaml")).toBe(
    originalAnnouncement,
  );
  expect(await read(page, "sources/types/rarity.yaml")).toBe(originalRarity);
  await expect(page.locator(".file-tab")).toHaveCount(3);
  await expect(page.locator(".preview-tab")).toHaveCount(1);
  await expect(message).toHaveValue("2回目の未保存draft");

  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(message).toHaveValue("1回目の編集");
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expect(message).toHaveValue("2回目の未保存draft");
  await page.getByRole("tab", { name: /^rarity/ }).click();
  await expect(page.getByLabel("候補4の名前", { exact: true })).toHaveValue(
    "Member1",
  );
  await page.getByRole("tab", { name: /^announcement/ }).click();

  await page.keyboard.press("ControlOrMeta+o");
  await expect(confirmDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-modal-wrap")).toBeHidden();
  await expect(page.locator(".file-tab")).toHaveCount(3);
  await expect(message).toHaveValue("2回目の未保存draft");

  await page.evaluate(() => {
    (window as any).__browserTest.mode = "other-project";
  });
  await page.getByRole("button", { name: /開く$/ }).click();
  await expect(confirmDialog).toBeVisible();
  await confirmDialog
    .getByRole("button", { name: "保存して続ける", exact: true })
    .click();
  await expect(page.locator(".ant-modal-wrap")).toBeHidden();
  await expect(page.locator(".window-project")).toHaveText("別プロジェクト");
  await expect(page.getByLabel("title 行1", { exact: true })).toHaveValue(
    "別プロジェクトの行",
  );
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(
    await read(page, "sources/announcements/announcement.yaml"),
  ).toContain("2回目の未保存draft");
  expect(await read(page, "sources/types/rarity.yaml")).toContain("Member1");
});

test("browser modals, drawers and panels isolate shortcuts, prevent key conflicts and restore focus on Escape", async ({
  page,
}) => {
  const createButton = page.getByRole("button", { name: /新しく作る/ });
  await createButton.click();
  const createDialog = page.getByRole("dialog", { name: "新しいプロジェクト" });
  const newNameInput = createDialog.getByLabel("新しいプロジェクト名");
  await expect(newNameInput).toBeFocused();
  await newNameInput.fill("モーダル内テスト");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(createDialog).toBeVisible();
  await expect(newNameInput).toHaveValue("モーダル内テスト");
  await page.keyboard.press("Escape");
  await expect(createDialog).toBeHidden();
  await expect(page.locator(".ant-modal-wrap")).toBeHidden();

  await open(page);
  const message = page.getByLabel("message 行1", { exact: true });
  await message.fill("ドロワー検証用draft");
  await message.press("Tab");
  const callsAfterEdit = await page.evaluate(
    () => (window as any).__browserTest.calls,
  );

  await page
    .getByRole("button", { name: "プロジェクト設定", exact: true })
    .click();
  const settingsDrawer = page.getByRole("dialog", {
    name: "プロジェクト設定",
    exact: true,
  });
  await expect(settingsDrawer).toBeVisible();
  await expect(settingsDrawer.locator("..")).not.toHaveClass(
    /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
  );
  const projectName = settingsDrawer.getByRole("textbox", {
    name: "プロジェクト名",
    exact: true,
  });
  await projectName.fill("未確定のプロジェクト名");
  await expect(projectName).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(message).toHaveValue("ドロワー検証用draft");
  await projectName.press("Escape");
  await expect(projectName).toHaveValue("冒険の道具箱");
  await expect(settingsDrawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settingsDrawer).toBeHidden();
  await expect(message).toHaveValue("ドロワー検証用draft");

  await page
    .getByRole("button", { name: "エディター設定", exact: true })
    .click();
  const editorDrawer = page.getByRole("dialog", {
    name: "エディター設定",
    exact: true,
  });
  await expect(editorDrawer).toBeVisible();
  await expect(editorDrawer.locator("..")).not.toHaveClass(
    /ant-drawer-panel-motion-.*-(?:appear|enter)(?:-|\s|$)/,
  );
  await editorDrawer.getByText("ダーク", { exact: true }).click();
  await editorDrawer.getByText("複数行に折り返す", { exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(editorDrawer).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".file-tabs")).toHaveClass(/wrap-tabs/);
  await expect(message).toHaveValue("ドロワー検証用draft");
  expect(await page.evaluate(() => (window as any).__browserTest.calls)).toBe(
    callsAfterEdit,
  );

  const idCell = page.getByLabel("id 行1", { exact: true });
  await idCell.fill("broken-id");
  await idCell.press("Tab");
  const problemsButton = page.getByRole("button", { name: /1 件の問題/ });
  await expect(problemsButton).toBeVisible();
  await problemsButton.click();
  const problemsPanel = page.locator(".problems-panel");
  await expect(problemsPanel).toBeVisible();
  const problemItem = problemsPanel.locator(".problem-item").first();
  await expect(problemItem).toBeVisible();
  await problemItem.focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Backspace");
  await expect(idCell).toHaveValue("broken-id");
  await expect(message).toHaveValue("ドロワー検証用draft");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.getByLabel("表を検索", { exact: true })).toBeFocused();
  await page.getByRole("button", { name: "問題を閉じる", exact: true }).click();
  await expect(problemsPanel).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(idCell).toHaveValue("1");
  await expect(message).toHaveValue("ドロワー検証用draft");
});

test("browser focus and commit boundary commits active input on shortcut Save and cancels uncommitted typing on Escape", async ({
  page,
}) => {
  await open(page);
  const message = page.getByLabel("message 行1", { exact: true });
  await message.click();
  await message.fill("Blur前セル保存");
  await expect(message).toBeFocused();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(
    await read(page, "sources/announcements/announcement.yaml"),
  ).toContain("Blur前セル保存");

  await message.click();
  await message.fill("Escで取り消す未確定入力");
  await expect(message).toBeFocused();
  await message.press("Escape");
  await expect(message).toHaveValue("Blur前セル保存");
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );

  await message.fill("コミット済みメモリ値");
  await message.press("Tab");
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "未保存の変更",
  );
  await message.click();
  await message.fill("さらに途中の未確定入力");
  await expect(message).toBeFocused();
  await message.press("Escape");
  await expect(message).toHaveValue("コミット済みメモリ値");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(
    await read(page, "sources/announcements/announcement.yaml"),
  ).toContain("コミット済みメモリ値");

  await page
    .getByRole("button", { name: "プロジェクト設定", exact: true })
    .click();
  const settingsDrawer = page.getByRole("dialog", {
    name: "プロジェクト設定",
    exact: true,
  });
  await expect(settingsDrawer).toBeVisible();
  const projectName = settingsDrawer.getByRole("textbox", {
    name: "プロジェクト名",
    exact: true,
  });
  await projectName.click();
  await projectName.fill("Blur前設定保存");
  await expect(projectName).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+s");
  await expect(page.locator(".save-state")).toHaveAttribute(
    "aria-label",
    "保存済み",
  );
  expect(await read(page, "masterdata.toml")).toContain(
    'name = "Blur前設定保存"',
  );
});

test("browser one-click recent project resume from IndexedDB and recovery adoption with reauthorization", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    sessionStorage.setItem("__browserTestQueryPermission", "prompt");
  });
  await page.reload();
  const resumeButton = page.getByRole("button", {
    name: /前回のプロジェクトを開く/,
  });
  await expect(resumeButton).toBeVisible();
  await expect(resumeButton).toBeEnabled();
  await expect(
    page.getByRole("button", { name: /別のプロジェクトを開く/ }),
  ).toBeVisible();

  await page.evaluate(() => {
    (window as any).__browserTest.denied = true;
  });
  await resumeButton.click();
  await expect(resumeButton).toBeVisible();

  await page.evaluate(() => {
    (window as any).__browserTest.denied = false;
    (window as any).__browserTest.mode = "cancel";
    sessionStorage.removeItem("__browserTestQueryPermission");
  });
  await resumeButton.click();
  const message = page.getByLabel("message 行1", { exact: true });
  await expect(message).toBeVisible();
  await expect(message).toHaveValue("冒険へようこそ");

  await message.fill("ジャーナル採用テスト");
  await message.press("Tab");
  await page.evaluate(() => {
    (window as any).__browserTest.mode = "crash-cleanup";
  });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const recoveryDialog = page.getByRole("dialog", {
    name: "中断した保存の復旧",
    exact: true,
  });
  await expect(recoveryDialog).toBeVisible();

  page.once("dialog", async (dialog) => {
    await dialog.accept();
  });
  await page.reload();
  await expect(recoveryDialog).toBeVisible();
  await expect(
    recoveryDialog.getByText(
      /sources\/announcements\/announcement\.yaml.*保存予定/,
    ),
  ).toBeVisible();
  const adoptButton = recoveryDialog.getByRole("button", {
    name: "保存済み内容を採用",
    exact: true,
  });
  await expect(adoptButton).toBeVisible();
  await expect(
    recoveryDialog.getByRole("button", { name: "保存前へ復旧", exact: true }),
  ).toBeVisible();

  await page.evaluate(() => {
    (window as any).__browserTest.denied = true;
  });
  await adoptButton.click();
  await expect(page.getByText(/読み書きが許可されていません/)).toBeVisible();
  await expect(recoveryDialog).toBeVisible();

  const reauthButton = recoveryDialog.getByRole("button", {
    name: "フォルダのアクセスを再許可",
    exact: true,
  });
  await page.evaluate(() => {
    (window as any).__browserTest.mode = "other";
  });
  await reauthButton.click();
  await expect(page.getByText(/元と同じフォルダ/)).toBeVisible();

  await page.evaluate(() => {
    (window as any).__browserTest.mode = "grant";
  });
  await reauthButton.click();
  await adoptButton.click();
  await expect(recoveryDialog).toHaveCount(0);
  await expect(page.getByText(/復旧を確認しました/)).toBeVisible();
  expect(
    await read(page, "sources/announcements/announcement.yaml"),
  ).toContain("ジャーナル採用テスト");

  await open(page);
  await expect(message).toHaveValue("ジャーナル採用テスト");
});

test("browser authors and reloads view settings while every canonical file stays byte-identical", async ({page}) => {
  await open(page);
  const before = await Promise.all(seed.map(file => read(page, file.path)));
  await page.getByRole("tab", { name: "フィールド", exact: true }).click();
  await page.getByRole("button", { name: "関数列を追加" }).click();
  const edit = page.getByRole("button", { name: "関数列1を編集" });
  const dialog = page.getByRole("dialog", {name: "関数列の編集"});
  await expect(dialog).toBeVisible();
  const body = 'const n = row.id;\nreturn { text: "No." + n, style: { italic: true } };';
  await dialog.getByLabel("関数列の名前").fill("確認番号");
  await dialog.getByLabel("関数列のコード").fill(body);
  await dialog.getByRole("button", { name: /^適\s*用$/ }).click();
  await edit.click();
  await dialog.getByLabel("関数列のコード").fill("discarded");
  await dialog.getByRole("button", { name: /^取\s*消$/ }).click();
  for (const [name, color] of [["基調", "#005566"], ["上書き", "#773355"]]) {
    await page.getByRole("button", {name:"テーブル書式を追加"}).click();
    const rule = page.getByRole("dialog", {name:"テーブル書式の編集"});
    await rule.getByLabel("テーブル書式の名前").fill(name);
    await rule.getByLabel("テーブル書式のコード").fill(`return {color:"${color}"};`);
    await rule.getByRole("button", {name:/^適\s*用$/}).click();
  }
  await page.getByRole("button", {name:"テーブル書式2を上へ"}).click();
  await page.getByRole("button", {name:"元に戻す",exact:true}).click();
  await page.getByRole("button", {name:"やり直す",exact:true}).click();
  await page.getByRole("tab", { name: "データ", exact: true }).click();
  await expect(page.locator(".display-text").first()).toHaveText("No.1");
  await expect(page.locator(".display-text").first()).toHaveCSS("font-style", "italic");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status", { name: "保存済み", exact: true })).toBeVisible();
  const displayed = parse(await read(page, "sources/announcements/announcement.yaml.view"));
  expect(displayed.functionColumns).toEqual([{name:"確認番号",script:body}]);
  expect(displayed.formatRules.map((rule: {name:string}) => rule.name)).toEqual(["上書き","基調"]);
  await expect(page.locator(".display-text").first()).toHaveCSS("color", "rgb(0, 85, 102)");
  expect(await Promise.all(seed.map(file => read(page, file.path)))).toEqual(before);
  await page.reload();
  await open(page);
  await expect(page.locator(".display-text").first()).toHaveText("No.1");
});

test("マスター値の文字列キーをBrowserで保存して再読込できる", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "新しい項目", exact: true }).click();
  await page.getByRole("menuitem", { name: /新しいマスター値$/ }).click();
  const filename = page.getByLabel("項目の名前", { exact: true });
  await filename.fill("ShopSettings");
  await filename.press("Enter");
  await page.getByRole("combobox", { name: "キー方式" }).click();
  await page.getByText("文字列", { exact: true }).click();
  await page.getByRole("button", { name: "値を追加", exact: true }).click();
  const key = page.getByLabel("値のキー", { exact: true });
  await key.fill("001");
  await key.press("Enter");
  await saveAll(page);
  await expect.poll(() => read(page, "sources/announcements/ShopSettings.yaml").catch(() => "")).toContain("001");
  await page.reload();
  await open(page);
  await select(page, "ShopSettings");
  await expect(key).toHaveValue("001");
  await expect(page.getByRole("combobox", { name: "キー方式" })).toBeDisabled();
});
