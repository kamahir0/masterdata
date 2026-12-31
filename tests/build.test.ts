import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { digest, loadWorkspace } from "../desktop/files";
import {
  generate,
  buildWorkspace,
  publishBuild,
  dotnetExecutable,
} from "../desktop/build";
test(
  "native MasterMemory compiles and reloads nested, nullable, flags, reference and full ulong; Publish protects user files",
  { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD },
  async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-native-"));
    try {
      await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });
      await fs.writeFile(
        path.join(root, "sources/composite.yaml"),
        `kind: schema
table: translation
fields:
  - {key: 0, name: groupId, type: int}
  - {key: 1, name: locale, type: string}
  - {key: 2, name: parentGroup, type: int, nullable: true}
  - {key: 3, name: parentLocale, type: string, nullable: true}
primaryKey: {fields: [groupId, locale]}
references:
  - name: parent
    fields: [parentGroup, parentLocale]
    target: {table: translation, fields: [groupId, locale]}
records:
  - {groupId: 1, locale: ja, parentGroup: null, parentLocale: null}
  - {groupId: 1, locale: en, parentGroup: 1, parentLocale: ja}
`,
      );
      await fs.copyFile(
        path.resolve("tests/fixtures/display/drop.yaml"),
        path.join(root, "sources/drop.yaml"),
      );
      await fs.copyFile(
        path.resolve("tests/fixtures/display/drop.yaml.view"),
        path.join(root, "sources/drop.yaml.view"),
      );
      const { workspace, project } = await loadWorkspace(
        path.join(root, "masterdata.toml"),
      );
      const result = await buildWorkspace(workspace, project.snapshot, "", 7);
      assert(
        result.log.includes(
          "PASS MasterMemory build / reload / every selected row",
        ),
      );
      assert.equal(result.records, 14);
      assert.equal(
        JSON.parse(
          await fs.readFile(
            path.join(result.directory, "bin/Builder.runtimeconfig.json"),
            "utf8",
          ),
        ).runtimeOptions.rollForward,
        "Major",
      );
      assert.match(
        await fs.readFile(
          path.join(result.directory, "Generated/MasterMemory.Options.g.cs"),
          "utf8",
        ),
        /MasterMemoryGeneratorOptions.*Masterdata\.Generated/,
      );
      for (const binary of [
        "SOURCES/output",
        ".MasterData/sub",
        "MASTERDATA.TOML",
      ]) {
        await assert.rejects(
          publishBuild(result, root, { csharp: "", binary }),
          /編集元/,
        );
      }
      const dropClass = await fs.readFile(
        path.join(result.directory, "Generated/DropPool.g.cs"), "utf8",
      );
      assert.match(dropClass, /public uint Weight/);
      assert.doesNotMatch(dropClass, /dropRate|DropRate|functionColumns|formatRules|sumBy/);
      assert(
        (await fs.stat(path.join(result.directory, "masterdata.bytes"))).size >
          0,
      );
      const generated = path.join(root, "output", "Generated");
      await fs.mkdir(generated, { recursive: true });
      await fs.writeFile(path.join(generated, "User.cs"), "// user");
      await fs.writeFile(
        path.join(generated, "Item.g.cs.meta"),
        "guid: keep-me",
      );
      const targets = project.snapshot.config.publish;
      await publishBuild(result, root, targets);
      assert.equal(
        await fs.readFile(path.join(generated, "User.cs"), "utf8"),
        "// user",
      );
      assert.equal(
        await fs.readFile(path.join(generated, "Item.g.cs.meta"), "utf8"),
        "guid: keep-me",
      );
      await fs.appendFile(
        path.join(generated, "Item.g.cs"),
        "// edited externally",
      );
      await assert.rejects(
        publishBuild(result, root, targets),
        /既存ファイルを保護/,
      );
    } finally {
      await fs.rm(root, { recursive: true });
    }
  },
);

test("packaged SDK resolution supports DOTNET_ROOT without a shell PATH", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-sdk-"));
  try {
    const executable = path.join(
      root,
      process.platform === "win32" ? "dotnet.exe" : "dotnet",
    );
    await fs.writeFile(executable, "");
    assert.equal(
      await dotnetExecutable({ PATH: "", DOTNET_ROOT: root }),
      executable,
    );
  } finally {
    await fs.rm(root, { recursive: true });
  }
});

test("folder namespaces compile and reload references across the cutoff", { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-namespaces-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.cp(path.resolve("samples/Adventure"), root, {recursive: true});
  const file = path.join(root, "masterdata.toml");
  await fs.appendFile(file, '\n[namespaces]\nroot = "PjName"\nuseFolders = true\n[namespaces.folders]\n"Battle/Tutorial" = false\n');
  await fs.mkdir(path.join(root, "sources/Battle/Tutorial"), {recursive: true});
  await fs.rename(path.join(root, "sources/items"), path.join(root, "sources/Battle/Tutorial/Enemy"));
  const {workspace, project} = await loadWorkspace(file);
  const result = await buildWorkspace(workspace, project.snapshot, "", 1);
  await publishBuild(result, root, project.snapshot.config.publish);
  const read = (name: string) => fs.readFile(path.join(root, "output/Generated", name), "utf8");
  assert.match(await read("Item.g.cs"), /namespace PjName\.Battle;/);
  assert.match(await read("Item.g.cs"), /global::PjName\.types\.ItemCode/);
  assert.match(await read("Quest.g.cs"), /global::PjName\.Battle\.Item/);
  assert.match(result.log, /PASS MasterMemory build \/ reload/);
});

test("desktop build stops before generating a project with no tables", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-empty-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "masterdata.toml"), "name='empty'\n");
  const { workspace, project } = await loadWorkspace(
    path.join(root, "masterdata.toml"),
  );
  await assert.rejects(
    buildWorkspace(workspace, project.snapshot, "", 0),
    /テーブル/,
  );
  await assert.rejects(fs.stat(path.join(root, ".masterdata/builds")), {
    code: "ENOENT",
  });
});

test("desktop codegen protects generated file names and string ValueObject defaults", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-generate-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "sources"));
  await fs.writeFile(path.join(root, "masterdata.toml"), "name='test'\n");
  await fs.writeFile(
    path.join(root, "sources/type.yaml"),
    "kind: type\nname: ItemCode\nvalueObject: {underlying: string}\n",
  );
  await fs.writeFile(
    path.join(root, "sources/item.yaml"),
    "kind: schema\ntable: item\nfields: [{name: id, type: int}]\nprimaryKey: {fields: [id]}\n",
  );
  const { project } = await loadWorkspace(path.join(root, "masterdata.toml"));
  const output = generate(project.snapshot);
  assert.match(output.files["ItemCode.g.cs"], /ToString\(\) => Value \?\? ""/);
  assert.doesNotMatch(output.program, /MasterMemoryGeneratorOptions/);
  const table = project.snapshot.sources.find((s) => s.data.kind === "schema")!;
  for (const name of ["ItemCode", "itemcode"]) {
    table.data.csharpName = name;
    assert.throws(() => generate(project.snapshot), /重複/);
  }
});

test("Tauri runs in-process without bundling a debug CLI sidecar", async () => {
  const { bundle } = JSON.parse(
    await fs.readFile("src-tauri/tauri.conf.json", "utf8"),
  );
  assert.deepEqual(bundle.externalBin ?? [], []);
  assert.equal(
    bundle.resources["../.build/node-license.txt"],
    "licenses/Node.txt",
  );
  const script = await fs.readFile("scripts/prepare-host.mjs", "utf8");
  assert.doesNotMatch(script, /target\/debug|masterdata-host-\$/);
});

test("desktop Publish recovers other outputs after a concurrent edit and cleans failed temporary files", async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "masterdata-publish-rollback-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "build");
  const out = path.join(root, "out");
  const files = ["A.g.cs", "B.g.cs", "C.g.cs"];
  await fs.mkdir(path.join(directory, "Generated"), { recursive: true });
  for (const name of files)
    await fs.writeFile(path.join(directory, "Generated", name), name);
  const hashes = Object.fromEntries(
    files.map((name) => [name, digest(Buffer.from(name).toString("base64"))]),
  );
  const result = {
    directory,
    revision: 0,
    profile: "",
    tables: 3,
    records: 0,
    log: "",
    files,
    hashes,
  };
  const rename = fs.rename;
  try {
    fs.rename = (async (from: any, to: any) => {
      if (String(to).endsWith("C.g.cs")) {
        await fs.writeFile(path.join(out, "B.g.cs"), "external");
        throw new Error("injected");
      }
      return rename(from, to);
    }) as typeof fs.rename;
    await assert.rejects(
      publishBuild(result, root, { csharp: "out", binary: "" }),
      /復旧できない/,
    );
  } finally {
    fs.rename = rename;
  }
  assert.deepEqual(await fs.readdir(out), ["B.g.cs"]);
  assert.equal(await fs.readFile(path.join(out, "B.g.cs"), "utf8"), "external");
});

test(
  "テスト用の Build も複合キーへの参照を MasterMemory 4 の形で生成して読み戻す",
  { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD },
  async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-v4-"));
    try {
      await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });
      for (const name of ["translation.yaml", "stage.yaml"])
        await fs.copyFile(
          path.resolve("tests/fixtures/build", name),
          path.join(root, "sources", name),
        );
      const { workspace, project } = await loadWorkspace(
        path.join(root, "masterdata.toml"),
      );
      const result = await buildWorkspace(workspace, project.snapshot, "", 1);
      const read = (file: string) =>
        fs.readFile(path.join(result.directory, file), "utf8");

      const builder = await read("Builder.csproj");
      assert.match(builder, /Include="MasterMemory" Version="4\.0\.0"/);
      assert.match(builder, /Include="MessagePack" Version="4\.1\.2"/);

      // 複合キーは、項目を1つずつ渡す。タプルにまとめない。
      assert.match(
        await read("Generated/Translation.g.cs"),
        /FindByGroupIdAndLocale\(ParentGroup\.Value, ParentLocale\);/,
      );
      const stage = await read("Generated/Stage.g.cs");
      assert.match(stage, /FindByAreaAndKind\(LinkArea\.Value, LinkKind\);/);
      assert.match(stage, /FindByArea\(SameArea\);/);

      const program = await read("Program.cs");
      assert.match(program, /new MemoryDatabase\(bytes\);/);
      assert.match(
        program,
        /FindByGroupIdAndLocale\(expected\.GroupId, expected\.Locale\)/,
      );
      assert.doesNotMatch(program, /Resolver|DefaultOptions/);
      assert.match(
        result.log,
        /PASS MasterMemory build \/ reload \/ every selected row/,
      );
    } finally {
      await fs.rm(root, { recursive: true });
    }
  },
);

test(
  "テスト用の Build も文字列の ID のキーを文字コードの順で並べる",
  { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD },
  async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-v4-"));
    try {
      await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });
      await fs.copyFile(
        path.resolve("tests/fixtures/build/code-order.yaml"),
        path.join(root, "sources/code-order.yaml"),
      );
      const { workspace, project } = await loadWorkspace(
        path.join(root, "masterdata.toml"),
      );
      const result = await buildWorkspace(workspace, project.snapshot, "", 1);
      assert.match(
        result.log,
        /PASS MasterMemory build \/ reload \/ every selected row/,
      );
      assert.match(
        await fs.readFile(
          path.join(result.directory, "Generated/ItemCode.g.cs"),
          "utf8",
        ),
        /CompareTo\(ItemCode other\) => string\.CompareOrdinal\(Value, other\.Value\);/,
      );
    } finally {
      await fs.rm(root, { recursive: true });
    }
  },
);
