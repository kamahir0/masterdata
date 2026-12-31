import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseSource, serialize } from "../src/core/yaml";
import { runCli } from "../cli/index";
import { projectFileName } from "../desktop/config";

async function tempDir(t: { after(fn: () => Promise<void>): void }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-cli-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("CLI-001: init, parent project discovery, project file validation and 64-bit ulong precision", async (t) => {
  const root = await tempDir(t);
  const initRes = await runCli(["init", root, "--name", "CLIテスト", "--json"]);
  assert.equal(initRes.exitCode, 0, initRes.stderr);
  const initData = JSON.parse(initRes.stdout);
  assert.equal(initData.ok, true);
  assert.equal(initData.name, "CLIテスト");

  // Re-init on existing project must fail without overwriting
  const duplicateInit = await runCli(["init", root, "--name", "別名"]);
  assert.equal(duplicateInit.exitCode, 1);

  // Reject arbitrary TOML / YAML passed to --project
  const otherToml = path.join(root, "other.toml");
  await fs.writeFile(otherToml, 'name = "wrong"\n');
  const badProj = await runCli(["inspect", "--project", otherToml]);
  assert.equal(badProj.exitCode, 1);
  assert.match(badProj.stderr, /masterdata\.toml/);

  // Create a table with ulong and verify precision > Number.MAX_SAFE_INTEGER from nested cwd
  const nestedCwd = path.join(root, "sources", "sub");
  await fs.mkdir(nestedCwd, { recursive: true });
  const txRes = await runCli(["tx", "--json"], {
    cwd: nestedCwd,
    stdin: JSON.stringify([
      {
        op: "table.create",
        name: "account",
        fields: [
          { key: 0, name: "id", type: "ulong" },
          { key: 1, name: "code", type: "string" },
        ],
        pk: ["id"],
      },
      {
        op: "record.add",
        table: "account",
        records: [{ id: "18446744073709551614", code: "007" }],
      },
    ]),
  });
  assert.equal(txRes.exitCode, 0, txRes.stderr || txRes.stdout);

  // Auto-increment ulong from 18446744073709551614 -> 18446744073709551615
  const addRes = await runCli(
    ["record", "add", "account", "code=008", "--json"],
    { cwd: nestedCwd },
  );
  assert.equal(addRes.exitCode, 0, addRes.stderr || addRes.stdout);
  assert.match(addRes.stdout, /18446744073709551615/);

  const getRes = await runCli(
    ["record", "get", "account", "18446744073709551615", "--json"],
    { cwd: root },
  );
  assert.equal(getRes.exitCode, 0, getRes.stderr || getRes.stdout);
  assert.match(getRes.stdout, /18446744073709551615/);
  assert.match(getRes.stdout, /"code": "008"/);

  const yamlText = await fs.readFile(
    path.join(root, "sources/account.yaml"),
    "utf8",
  );
  assert.match(yamlText, /18446744073709551614/);
  assert.match(yamlText, /18446744073709551615/);
  assert.match(yamlText, /"007"|007/);
});

test("CLI-002: error tolerance on broken/invalid files vs quality gates and --strict", async (t) => {
  const root = await tempDir(t);
  await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });

  // 1. Add an unrelated YAML file with a syntax error
  const brokenPath = path.join(root, "sources/broken.yaml");
  const brokenText = "kind: schema\ntable: broken\nfields: [\n";
  await fs.writeFile(brokenPath, brokenText);

  // inspect succeeds (exitCode 0) and reports syntaxErrorCount: 1
  const inspectRes = await runCli(["inspect", "--json"], { cwd: root });
  assert.equal(inspectRes.exitCode, 0);
  const inspectData = JSON.parse(inspectRes.stdout);
  assert.equal(inspectData.problems.syntaxErrorCount, 1);
  assert.equal(inspectData.problems.syntaxErrors[0].path, "broken.yaml");

  // Editing an unrelated valid table (item) succeeds and leaves broken.yaml untouched
  const editValid = await runCli(
    ["record", "set", "item", "--pk", "1001", "price=999", "--json"],
    { cwd: root },
  );
  assert.equal(editValid.exitCode, 0, editValid.stderr || editValid.stdout);
  assert.equal(await fs.readFile(brokenPath, "utf8"), brokenText);

  // validate fails (exitCode 1) because of broken.yaml
  const valBroken = await runCli(["validate", "--json"], { cwd: root });
  assert.equal(valBroken.exitCode, 1);
  const valBrokenData = JSON.parse(valBroken.stdout);
  assert.ok(valBrokenData.problems.some((p: any) => p.code === "YAML"));

  // Remove broken.yaml and introduce a semantic error (type change bool -> int without converting existing values)
  await fs.unlink(brokenPath);
  const colAdd = await runCli(
    ["table", "column", "add", "item", "sellable", "bool"],
    { cwd: root },
  );
  assert.equal(colAdd.exitCode, 0, colAdd.stderr);
  const colTypeChange = await runCli(
    ["table", "column", "set", "item", "sellable", "--type", "int", "--json"],
    { cwd: root },
  );
  // Changing type succeeds (exitCode 0) and preserves existing bool values, reporting problems > 0
  assert.equal(colTypeChange.exitCode, 0);
  const colTypeData = JSON.parse(colTypeChange.stdout);
  assert.ok(colTypeData.problemCount > 0);

  // --strict rejects further edits while semantic problems remain, without writing to disk
  const strictRes = await runCli(
    ["record", "set", "item", "--pk", "1001", "price=555", "--strict", "--json"],
    { cwd: root },
  );
  assert.equal(strictRes.exitCode, 1);
  const itemAfterStrict = await runCli(
    ["record", "get", "item", "1001", "--json"],
    { cwd: root },
  );
  assert.equal(JSON.parse(itemAfterStrict.stdout).record.price, 999);

  // Broken masterdata.toml rejects all commands except init
  const tomlFile = path.join(root, projectFileName);
  const validToml = await fs.readFile(tomlFile, "utf8");
  await fs.writeFile(tomlFile, 'name = ""\n');
  const badConfigRes = await runCli(["inspect"], { cwd: root });
  assert.equal(badConfigRes.exitCode, 1);
  await fs.writeFile(tomlFile, validToml);
});

test("CLI-003 & CLI-004: preserve array order, YAML comments/CRLF/$tags, cascading rename and fix", async (t) => {
  const root = await tempDir(t);
  await runCli(["init", root, "--name", "OrderAndAst"]);

  // Write a schema file with CRLF, comments, custom key numbers (not 0,1,2 order), and $tags
  const itemFile = path.join(root, "sources/item.yaml");
  const initialYaml = [
    "# アイテム定義コメント",
    "kind: schema",
    "table: item",
    "fields:",
    "  - key: 10",
    "    name: code",
    "    type: string",
    "  - key: 0",
    "    name: id",
    "    type: int",
    "  - key: 5",
    "    name: price",
    "    type: int",
    "primaryKey:",
    "  fields:",
    "    - id",
    "records:",
    "  # 先頭レコードのコメント",
    "  - $tags:",
    "      - event_2026",
    "    code: sword_b",
    "    id: 20",
    "    price: 500",
    "  - code: sword_a",
    "    id: 10",
    "    price: 300",
    "",
  ].join("\r\n");
  await fs.writeFile(itemFile, initialYaml);

  // Update one cell via CLI
  const setRes = await runCli(
    ["record", "set", "item", "--pk", "20", "price=600"],
    { cwd: root },
  );
  assert.equal(setRes.exitCode, 0, setRes.stderr);

  const afterYaml = await fs.readFile(itemFile, "utf8");
  // CRLF preserved
  assert.ok(afterYaml.includes("\r\n"));
  // Comments preserved
  assert.ok(afterYaml.includes("# アイテム定義コメント"));
  assert.ok(afterYaml.includes("# 先頭レコードのコメント"));
  // $tags preserved
  assert.ok(afterYaml.includes("event_2026"));
  // Field order (code -> id -> price) and keys (10, 0, 5) preserved
  const inspectRes = await runCli(["inspect", "item", "--json"], { cwd: root });
  const detail = JSON.parse(inspectRes.stdout).detail;
  assert.deepEqual(
    detail.fields.map((f: any) => [f.name, f.key]),
    [
      ["code", 10],
      ["id", 0],
      ["price", 5],
    ],
  );
  // Record order (id 20 first, id 10 second) preserved
  assert.deepEqual(detail.primaryKeyValues, [20, 10]);

  // Column move changes array order without changing MessagePack keys
  const moveRes = await runCli(
    ["table", "column", "move", "item", "id", "--to", "0"],
    { cwd: root },
  );
  assert.equal(moveRes.exitCode, 0, moveRes.stderr);
  const afterMove = JSON.parse(
    (await runCli(["inspect", "item", "--json"], { cwd: root })).stdout,
  ).detail;
  assert.deepEqual(
    afterMove.fields.map((f: any) => [f.name, f.key]),
    [
      ["id", 0],
      ["code", 10],
      ["price", 5],
    ],
  );

  // Create Enum, Flags, Custom, and referencing Quest table, then test cascading renames
  const setupTx = await runCli(["tx", "--json"], {
    cwd: root,
    stdin: JSON.stringify([
      {
        op: "type.create",
        kind: "enum",
        name: "Rarity",
        members: ["Normal", "Rare"],
      },
      {
        op: "type.create",
        kind: "flags",
        name: "ElementFlags",
        members: ["Fire", "Ice"],
      },
      {
        op: "type.create",
        kind: "custom",
        name: "RewardEntry",
        fields: [
          { key: 0, name: "itemId", type: "int" },
          { key: 1, name: "rarity", type: "Rarity" },
        ],
      },
      {
        op: "table.column.add",
        table: "item",
        name: "elements",
        type: "ElementFlags",
      },
      {
        op: "table.create",
        name: "quest",
        fields: [
          { key: 0, name: "id", type: "int" },
          { key: 1, name: "mainItemId", type: "int" },
          { key: 2, name: "reward", type: "RewardEntry" },
        ],
        pk: ["id"],
      },
      {
        op: "table.ref.add",
        table: "quest",
        name: "mainItem",
        fields: ["mainItemId"],
        targetTable: "item",
        targetFields: ["id"],
      },
      {
        op: "record.add",
        table: "quest",
        records: [
          {
            id: 1,
            mainItemId: 20,
            reward: { itemId: 20, rarity: "Normal" },
          },
        ],
      },
      {
        op: "record.set",
        table: "item",
        pk: 20,
        set: { elements: ["Fire", "Ice"] },
      },
    ]),
  });
  assert.equal(setupTx.exitCode, 0, setupTx.stderr || setupTx.stdout);

  // Flags None=0 protection
  const removeNone = await runCli(
    ["type", "member", "remove", "ElementFlags", "None"],
    { cwd: root },
  );
  assert.equal(removeNone.exitCode, 1);

  // Cascading renames: enum member, flags member, custom field, table column, and table name
  for (const args of [
    ["rename", "member", "Rarity", "Normal", "Common"],
    ["rename", "member", "ElementFlags", "Fire", "Flame"],
    ["rename", "field", "RewardEntry", "itemId", "rewardItemId"],
    ["rename", "field", "item", "id", "itemKey"],
    ["rename", "table", "item", "game_item"],
  ]) {
    const res = await runCli(args, { cwd: root });
    assert.equal(res.exitCode, 0, `${args.join(" ")}: ${res.stderr}`);
  }

  // Validate entire project after cascading renames: 0 errors!
  const valAfterRename = await runCli(["validate", "--json"], { cwd: root });
  assert.equal(valAfterRename.exitCode, 0, valAfterRename.stdout);

  const questRec = JSON.parse(
    (await runCli(["record", "get", "quest", "1", "--json"], { cwd: root }))
      .stdout,
  ).record;
  assert.deepEqual(questRec.reward, {
    rewardItemId: 20,
    rarity: "Common",
  });

  const itemRec = JSON.parse(
    (
      await runCli(["record", "get", "game_item", "20", "--json"], {
        cwd: root,
      })
    ).stdout,
  ).record;
  assert.deepEqual(itemRec.elements, ["Flame", "Ice"]);

  // Test `fix` backfilling missing fields on hand-edited YAML without disturbing order
  await fs.writeFile(
    path.join(root, "sources/quest.yaml"),
    `kind: schema
table: quest
fields:
  - {name: id, type: int}
  - {name: mainItemId, type: int}
  - {name: reward, type: RewardEntry}
primaryKey: {fields: [id]}
records:
  - {id: 1, mainItemId: 20}
`,
  );
  const fixRes = await runCli(["fix", "--table", "quest", "--json"], {
    cwd: root,
  });
  assert.equal(fixRes.exitCode, 0, fixRes.stderr);
  const fixedQuest = JSON.parse(
    (await runCli(["record", "get", "quest", "1", "--json"], { cwd: root }))
      .stdout,
  ).record;
  assert.deepEqual(fixedQuest.reward, {
    rewardItemId: 0,
    rarity: "Common",
  });
});

test("CLI-005: multi-source record add rule, --where filtering, nested path updates and tx atomic rollback", async (t) => {
  const root = await tempDir(t);
  await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });

  // `item` in samples/Adventure has multiple sources (`items.yaml` and `items-extra.yaml` etc. or let's create a split data file if needed)
  const splitRes = await runCli(
    ["table", "data-file", "create", "quest", "quests-event.yaml"],
    { cwd: root },
  );
  assert.equal(splitRes.exitCode, 0, splitRes.stderr);

  // Adding to a multi-source table without --source must be rejected
  const addNoSource = await runCli(
    ["record", "add", "quest", "name=新クエスト", "rewardItemId=1001", "rewardAmount=1"],
    { cwd: root },
  );
  assert.equal(addNoSource.exitCode, 1);
  assert.match(addNoSource.stderr, /--source/);

  // Adding with explicit --source succeeds and puts the record in quests-event.yaml
  const addWithSource = await runCli(
    [
      "record",
      "add",
      "quest",
      "name=イベント討伐",
      "rewardItemId=1001",
      "rewardAmount=2",
      "--source",
      "quests-event.yaml",
      "--tags",
      "event",
      "--json",
    ],
    { cwd: root },
  );
  assert.equal(addWithSource.exitCode, 0, addWithSource.stderr);
  const addedPk = JSON.parse(addWithSource.stdout).result.records[0].id;
  assert.equal(addedPk, 2);

  // Update nested array element on `item` (id=2001 has effects: []) via dot/bracket path
  const appendEffect = await runCli(
    [
      "record",
      "set",
      "item",
      "--pk",
      "2001",
      'effects[+]={"name":"氷結","enabled":true,"values":[5,10],"stats":{"attack":10,"defense":2,"enabled":true,"critical":false}}',
      "--add-tag",
      "limited",
      "--json",
    ],
    { cwd: root },
  );
  assert.equal(appendEffect.exitCode, 0, appendEffect.stderr);

  const updateNested = await runCli(
    [
      "record",
      "set",
      "item",
      "--pk",
      "2001",
      "effects[0].stats.attack=25",
      "--json",
    ],
    { cwd: root },
  );
  assert.equal(updateNested.exitCode, 0, updateNested.stderr);

  // Filter with --where on nested/tags
  const listEvent = await runCli(
    [
      "record",
      "list",
      "item",
      "--where",
      "$tags=limited",
      "--where",
      "effects[0].stats.attack>=25",
      "--json",
    ],
    { cwd: root },
  );
  assert.equal(listEvent.exitCode, 0);
  const listData = JSON.parse(listEvent.stdout);
  assert.equal(listData.totalMatched, 1);
  assert.equal(listData.records[0].record.id, 2001);

  // Atomic rollback on tx failure: if 2nd op fails, 1st op is not written to disk
  const beforeItem = await fs.readFile(
    path.join(root, "sources/items/common.yaml"),
    "utf8",
  );
  const failedTx = await runCli(["tx", "--json"], {
    cwd: root,
    stdin: JSON.stringify([
      { op: "record.set", table: "item", pk: 1001, set: { price: 77777 } },
      { op: "record.set", table: "non_existent_table", pk: 1, set: { a: 1 } },
    ]),
  });
  assert.equal(failedTx.exitCode, 1);
  assert.equal(
    await fs.readFile(path.join(root, "sources/items/common.yaml"), "utf8"),
    beforeItem,
  );
});

test(
  "CLI-006: build and publish enforce freshness and protect unmanaged files",
  { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD },
  async (t) => {
    const root = await tempDir(t);
    await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });

    // Publish before build fails
    const pubBeforeBuild = await runCli(["publish"], { cwd: root });
    assert.equal(pubBeforeBuild.exitCode, 1);
    assert.match(pubBeforeBuild.stderr, /build/);

    // Build succeeds
    const buildRes = await runCli(["build", "--json"], { cwd: root });
    assert.equal(buildRes.exitCode, 0, buildRes.stderr || buildRes.stdout);
    const buildData = JSON.parse(buildRes.stdout);
    assert.equal(buildData.ok, true);
    assert.ok(buildData.result.records > 0);
    // The builder targets net8.0. Without roll-forward it cannot start on a
    // machine that has only a newer .NET runtime (e.g. the .NET 10 SDK alone).
    const runtimeConfig = JSON.parse(
      await fs.readFile(
        path.join(buildData.result.directory, "bin/Builder.runtimeconfig.json"),
        "utf8",
      ),
    );
    assert.equal(runtimeConfig.runtimeOptions.rollForward, "Major");

    // Modify a source after build -> publish without --build must reject stale build
    await runCli(["record", "set", "item", "--pk", "1001", "price=250"], {
      cwd: root,
    });
    const stalePub = await runCli(["publish"], { cwd: root });
    assert.equal(stalePub.exitCode, 1);
    assert.match(stalePub.stderr, /変更されています/);

    // Publish with --build rebuilds and publishes safely while preserving unmanaged files
    const generatedDir = path.join(root, "output", "Generated");
    await fs.mkdir(generatedDir, { recursive: true });
    await fs.writeFile(path.join(generatedDir, "CustomHelper.cs"), "// keep");
    await fs.writeFile(
      path.join(generatedDir, "Item.g.cs.meta"),
      "guid: unity-meta",
    );

    const freshPub = await runCli(["publish", "--build", "--json"], {
      cwd: root,
    });
    assert.equal(freshPub.exitCode, 0, freshPub.stderr || freshPub.stdout);
    assert.equal(
      await fs.readFile(path.join(generatedDir, "CustomHelper.cs"), "utf8"),
      "// keep",
    );
    assert.equal(
      await fs.readFile(path.join(generatedDir, "Item.g.cs.meta"), "utf8"),
      "guid: unity-meta",
    );
  },
);

test("CLI-004 & CLI-005: config, type/table subcommands, dry-run, target syntax error protection and main.ts entrypoint", async (t) => {
  const root = await tempDir(t);
  await runCli(["init", root, "--name", "Subcommands"]);

  // 1. config set and profile management
  assert.equal(
    (
      await runCli(
        [
          "config",
          "set",
          "--name",
          "変更後プロジェクト",
          "--publish-csharp",
          "out/cs",
          "--publish-binary",
          "out/master.bytes",
        ],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(
        [
          "config",
          "profile",
          "set",
          "event_only",
          "--include",
          "event",
          "--exclude",
          "debug",
        ],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  const cfgShow = JSON.parse(
    (await runCli(["config", "show", "--json"], { cwd: root })).stdout,
  );
  assert.equal(cfgShow.config.name, "変更後プロジェクト");
  assert.deepEqual(cfgShow.config.profiles.event_only, {
    include: ["event"],
    exclude: ["debug"],
  });
  assert.equal(
    (
      await runCli(["config", "profile", "remove", "event_only"], {
        cwd: root,
      })
    ).exitCode,
    0,
  );

  // 2. valueObject, flags bit auto-allocation, custom field operations
  assert.equal(
    (
      await runCli(
        ["type", "create", "value-object", "ItemId", "--underlying", "uint"],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(["type", "set-underlying", "ItemId", "int"], { cwd: root })
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(
        ["type", "create", "flags", "BuffFlags", "--members", "AtkUp,DefUp"],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  // Add 3rd flag without --value -> auto assigns 4 (1 << 2)
  const addFlagRes = JSON.parse(
    (
      await runCli(
        ["type", "member", "add", "BuffFlags", "SpdUp", "--json"],
        { cwd: root },
      )
    ).stdout,
  );
  assert.equal(addFlagRes.result.member.value, 4);

  // Cannot move None or move another member to index 0 on Flags
  assert.equal(
    (
      await runCli(
        ["type", "member", "move", "BuffFlags", "SpdUp", "--to", "0"],
        { cwd: root },
      )
    ).exitCode,
    1,
  );
  assert.equal(
    (
      await runCli(
        ["type", "member", "move", "BuffFlags", "SpdUp", "--to", "1"],
        { cwd: root },
      )
    ).exitCode,
    0,
  );

  // Custom type and field subcommands
  assert.equal(
    (
      await runCli(["type", "create", "custom", "Bonus"], { cwd: root })
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(["type", "field", "add", "Bonus", "rate", "float"], {
        cwd: root,
      })
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(
        ["type", "field", "add", "Bonus", "tags", "string", "--array"],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(
        ["type", "field", "move", "Bonus", "tags", "--to", "0"],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(["type", "field", "remove", "Bonus", "rate"], { cwd: root })
    ).exitCode,
    0,
  );

  // 3. Table keys, secondary keys, --dry-run, record delete, source move
  assert.equal(
    (
      await runCli(
        [
          "table",
          "create",
          "shop_item",
          "--fields",
          "shopId:int,itemId:ItemId,price:int",
          "--pk",
          "shopId,itemId",
        ],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(
        [
          "table",
          "key",
          "add-sk",
          "shop_item",
          "price",
          "--non-unique",
        ],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(
        ["record", "add", "shop_item", "shopId=1", "itemId=10", "price=500"],
        { cwd: root },
      )
    ).exitCode,
    0,
  );

  // --dry-run does not modify disk
  const dryRes = await runCli(
    [
      "record",
      "set",
      "shop_item",
      "--pk",
      "shopId=1,itemId=10",
      "price=999",
      "--dry-run",
      "--json",
    ],
    { cwd: root },
  );
  assert.equal(dryRes.exitCode, 0);
  assert.equal(JSON.parse(dryRes.stdout).dryRun, true);
  const recStill500 = JSON.parse(
    (
      await runCli(
        ["record", "get", "shop_item", "shopId=1,itemId=10", "--json"],
        { cwd: root },
      )
    ).stdout,
  ).record;
  assert.equal(recStill500.price, 500);

  // Move source file and delete record
  assert.equal(
    (
      await runCli(
        ["source", "move", "shop_item.yaml", "shops/shop_item.yaml"],
        { cwd: root },
      )
    ).exitCode,
    0,
  );
  assert.equal(
    (
      await runCli(
        ["record", "delete", "shop_item", "--pk", "shopId=1,itemId=10"],
        { cwd: root },
      )
    ).exitCode,
    0,
  );

  // 4. Target syntax error protection: if a split data file of shop_item has a YAML syntax error,
  // table-wide operations on shop_item are refused
  const brokenSplit = path.join(root, "sources/shops/broken_split.yaml");
  await fs.writeFile(
    brokenSplit,
    "kind: data\ntable: shop_item\nrecords: [\n",
  );
  const blockedAddCol = await runCli(
    ["table", "column", "add", "shop_item", "stock", "int"],
    { cwd: root },
  );
  assert.equal(blockedAddCol.exitCode, 1);
  assert.match(blockedAddCol.stderr, /YAML構文エラー/);
});


test("マスター値の参照はプロファイルと型を検証し、直接値と一緒にBuildする", async t => {
  const root = await tempDir(t);
  const cli = (...args: string[]) => runCli([...args, "--json"], { cwd: root });
  assert.equal((await runCli(["init", root])).exitCode, 0);
  await fs.appendFile(path.join(root, "masterdata.toml"), '\n[namespaces]\nroot = "GameData"\nuseFolders = true\n');
  await fs.mkdir(path.join(root, "sources", "Battle"));
  const definition = path.join(root, "sources", "Battle", "battle.yaml");
  const quest = path.join(root, "sources", "quest.yaml");
  const source = `kind: masterValue
table: BattleSettings
keyMode: number
fields:
  - {key: 1, valueKey: 1001, name: maxPartySize, type: int}
records:
  - {maxPartySize: 6}
`;
  const records = `kind: schema
table: Quest
fields: [{key: 0, name: id, type: int}, {key: 1, name: limit, type: int}]
primaryKey: {fields: [id]}
records:
  - {id: 1, limit: {$masterValue: {definition: BattleSettings, key: 1001}}, $tags: [debug]}
  - {id: 2, limit: 3}
`;
  await fs.writeFile(definition, source);
  await fs.writeFile(quest, records);
  const detail = await cli("inspect", "BattleSettings");
  assert.equal(JSON.parse(detail.stdout).detail.keyMode, "number");
  const built = await cli("build");
  assert.equal(built.exitCode, 0, built.stderr || built.stdout);
  const directory = JSON.parse(built.stdout).result.directory;
  const dataset = JSON.parse(await fs.readFile(path.join(directory, "input.json"), "utf8"));
  assert.deepEqual(dataset.Quest.map((row: {limit: unknown}) => Number(row.limit)), [6, 3]);
  const generatedDb = await fs.readFile(path.join(directory, "Generated", "MasterValueDatabase.g.cs"), "utf8");
  assert.match(generatedDb, /^\/\/ <auto-generated\/>\n/);
  assert.match(generatedDb, /public readonly struct MasterValueDatabase/);
  assert.match(generatedDb, /public global::GameData\.Battle\.BattleSettings BattleSettings => database\.BattleSettingsTable\.FindByMasterValueRowId\(0\);/);
  assert.match(generatedDb, /public static MasterValueDatabase MasterValues\(this MemoryDatabase database\)/);
  const generatedModel = await fs.readFile(path.join(directory, "Generated", "BattleSettings.g.cs"), "utf8");
  assert.match(generatedModel, /^\/\/ <auto-generated\/>\n/);
  assert.match(generatedModel, /EditorBrowsableState\.Never/);
  const aliased = source.replace("table: BattleSettings", "table: BattleSettings\ncsharpName: BattleConfig");
  await fs.writeFile(definition, aliased);
  const builtAliased = await cli("build");
  assert.equal(builtAliased.exitCode, 0, builtAliased.stderr || builtAliased.stdout);
  const aliasedDir = JSON.parse(builtAliased.stdout).result.directory;
  assert.match(
    await fs.readFile(path.join(aliasedDir, "Generated", "MasterValueDatabase.g.cs"), "utf8"),
    /public global::GameData\.Battle\.BattleConfig BattleConfig => database\.BattleConfigTable\.FindByMasterValueRowId\(0\);/,
  );
  await fs.writeFile(definition, source);
  await fs.writeFile(quest, records.replace("key: 1001", 'key: "1001"'));
  const broken = await cli("validate");
  assert.equal(broken.exitCode, 1);
  assert.match(broken.stdout, /MASTER_VALUE/);
  assert.equal((await cli("validate", "--profile", "production")).exitCode, 0);
  assert.equal((await cli("build")).exitCode, 1);
  await fs.writeFile(quest, records);
  await fs.writeFile(definition, source.replace("type: int", "type: long"));
  assert.equal((await cli("validate")).exitCode, 1);
  await fs.writeFile(definition, source);
  assert.equal((await cli("validate")).exitCode, 0);
});

async function cliFixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await tempDir(t);
  const cli = (...args: string[]) => runCli([...args, "--json"], { cwd: root });
  const ok = async (...args: string[]) => {
    const result = await cli(...args);
    assert.equal(result.exitCode, 0, result.stdout || result.stderr);
    return JSON.parse(result.stdout);
  };
  const file = (name: string) => path.join(root, "sources", name);
  await ok("init");
  return { root, cli, ok, file };
}

test("GUI → CLI fix → GUI preserves multiline YAML, comments, unicode and integer-looking strings", async (t) => {
  const { ok, file } = await cliFixture(t);
  const values = [
    "Hero's Sword",
    "Don't panic",
    'a"b',
    "0x10",
    "0X10",
    "0o10",
    "0b10",
    "全角　#タグ",
    "　先頭空白",
    "末尾　",
    "a\nb",
    "\n",
    " a\nb\n",
    "a\n\nb\n\n",
    "a\n# tag\n  ['",
    "a\r\nb",
    "😀",
  ];
  const source = parseSource(
    "words.yaml",
    "kind: schema\ntable: words\nfields: [{name: id, type: int}, {name: text, type: string}]\nprimaryKey: {fields: [id]}\nrecords: []\n",
  );
  source.data.records = values.map((text, i) => ({ id: BigInt(i + 1), text }));
  const guiText = serialize(source);
  assert.match(guiText, /text: \|/);
  await fs.writeFile(file(source.path), guiText);
  await ok("validate");
  await ok("fix");
  const written = await fs.readFile(file(source.path), "utf8");
  assert.deepEqual(
    parseSource(source.path, written).data.records,
    source.data.records,
  );
  await ok("validate");
  const list = await ok("record", "list", "words");
  assert.deepEqual(
    list.records.map((r: any) => r.record.text),
    values,
  );
  const edited = parseSource(
    source.path,
    "kind: schema\ntable: words\nfields: [{name: id, type: int}, {name: text, type: string}]\nprimaryKey: {fields: [id]}\nrecords:\n  - id: 1\n    text: old # note\n  - id: 2\n    text: 'old'\n  - id: 3\n    text: >-\n      old\n",
  );
  const lines = ["first\n'second", "one\n\ntwo\n", "one\ntwo\n\nend"];
  edited.data.records.forEach((row: any, i: number) => {
    row.text = lines[i];
  });
  await fs.writeFile(file(source.path), serialize(edited));
  const after = await ok("record", "list", "words");
  assert.deepEqual(
    after.records.map((r: any) => r.record.text),
    lines,
  );
});

test("CLI-001 rejects unknown, misplaced and missing-value flags without starting writes", async (t) => {
  const { root, cli, ok, file } = await cliFixture(t);
  for (const args of [
    ["build", "--profil", "production"],
    ["validate", "--build"],
    ["publish", "--profile"],
    ["fix", "--tabl=foo"],
    ["record", "delete", "x", "--all", "--wher", "id=1"],
    ["inspect", "-x"],
    ["tx", "--ops", "[]", "--typo"],
  ]) {
    const result = await cli(...args);
    assert.equal(result.exitCode, 1);
    assert.match(JSON.parse(result.stdout).error, /オプション|値を指定/);
  }
  assert.deepEqual(await fs.readdir(file("")), []);
  assert(
    !(await fs.stat(path.join(root, ".masterdata/builds")).catch(() => null)),
  );
  await ok(
    "table",
    "create",
    "--name",
    "shop",
    "--fields",
    "id:int",
    "--pk",
    "id",
  );
  await ok(
    "table",
    "column",
    "add",
    "shop",
    "memo",
    "string",
    "--no-array",
    "--nullable",
    "false",
    "--key",
    "2",
  );
  await ok("record", "add", "shop", "--record", '{"id":1,"memo":"x"}');
  await ok("record", "set", "shop", "--pk=1", "--data", '{"memo":"y"}');
  await ok(
    "record",
    "list",
    "--table",
    "shop",
    "--limit",
    "1",
    "--offset",
    "0",
    "--where",
    "id=1",
  );
});

test("CLI fix reserves existing field numbers and never expands a Custom master reference", async (t) => {
  const { ok, file } = await cliFixture(t);
  await fs.writeFile(
    file("pos.yaml"),
    "kind: type\nname: Pos\ncustom:\n  fields: [{name: x, type: int}, {key: 0, name: y, type: int}]\n",
  );
  await fs.writeFile(
    file("item.yaml"),
    `kind: schema
table: item
fields: [{name: id, type: int}, {key: 0, name: pos, type: Pos}, {name: price, type: int}, {key: 2, name: code, type: string}]
primaryKey: {fields: [id]}
records:
  - id: 1 # 初級
    pos: {$masterValue: {definition: Settings, key: 1}}
    price: 2
  - id: 2 # 上級
    pos: {x: 1}
    price: 100
`,
  );
  await ok("fix");
  const item = parseSource(
    "item",
    await fs.readFile(file("item.yaml"), "utf8"),
  ).data;
  assert.deepEqual(
    item.fields.map((f: any) => f.key),
    [1n, 0n, 3n, 2n],
  );
  const pos = parseSource(
    "pos",
    await fs.readFile(file("pos.yaml"), "utf8"),
  ).data;
  assert.deepEqual(
    pos.custom.fields.map((f: any) => f.key),
    [1n, 0n],
  );
  assert.deepEqual(item.records[0].pos, {
    $masterValue: { definition: "Settings", key: 1n },
  });
  assert.deepEqual(item.records[1].pos, { x: 1n, y: 0n });
  const result = await ok("record", "list", "item", "--where", "price>99.5");
  assert.deepEqual(
    result.records.map((r: any) => r.record.id),
    [2],
  );
  await ok("record", "delete", "item", "--pk", "1");
  const saved = await fs.readFile(file("item.yaml"), "utf8");
  assert.match(saved, /id: 2 # 上級/);
  assert.doesNotMatch(saved, /初級/);
});

test("validate --profile reports original split source index and PK, including master reference failures", async (t) => {
  const { cli, ok, file } = await cliFixture(t);
  await ok(
    "table",
    "create",
    "items",
    "--fields",
    "id:int,price:int",
    "--pk",
    "id",
  );
  await fs.writeFile(
    file("rows.yaml"),
    `kind: data
table: items
records:
  - {id: 10, price: 1, $tags: [debug]}
  - {id: 20, price: invalid}
  - {id: 30, price: {$masterValue: {definition: Missing, key: 1}}}
`,
  );
  const list = await ok("record", "list", "items", "--profile", "production");
  assert.deepEqual(
    list.records.map((r: any) => r.index),
    [1, 2],
  );
  const result = await cli("validate", "--profile", "production");
  assert.equal(result.exitCode, 1);
  const { problems } = JSON.parse(result.stdout);
  for (const [index, pk] of [
    [1, 20],
    [2, 30],
  ]) {
    const problem = problems.find((p: any) => p.recordPk === pk);
    assert.equal(problem.file, "sources/rows.yaml");
    assert.deepEqual(problem.path, ["records", index, "price"]);
  }
});

test("allocator indexes resolved master primary and unique secondary keys without rewriting references", async (t) => {
  const { cli, ok, file } = await cliFixture(t);
  await fs.writeFile(
    file("settings.yaml"),
    `kind: masterValue
table: Settings
keyMode: number
fields: [{key: 1, valueKey: 101, name: firstId, type: int}, {key: 2, valueKey: 102, name: firstCode, type: int}]
records: [{firstId: 1, firstCode: 0}]
`,
  );
  await fs.writeFile(
    file("item.yaml"),
    `kind: schema
table: item
fields: [{key: 0, name: id, type: int}, {key: 1, name: code, type: int}]
primaryKey: {fields: [id]}
secondaryKeys: [{fields: [code]}]
records:
  - id: {$masterValue: {definition: Settings, key: 101}}
    code: {$masterValue: {definition: Settings, key: 102}}
`,
  );
  await ok("record", "add", "item", "--strict");
  const rows = parseSource("item", await fs.readFile(file("item.yaml"), "utf8"))
    .data.records;
  assert.deepEqual(rows[1], { id: 2n, code: 1n });
  assert.equal(rows[0].id.$masterValue.key, 101n);
  assert.equal(rows[0].code.$masterValue.key, 102n);
  for (const arg of ["id=1", "code=0"]) {
    const result = await cli("record", "add", "item", arg);
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stdout, /既に存在/);
  }
});

test("CLI refuses i128 indices that wrap to zero for column, field, member and SK operations", async (t) => {
  const { cli, ok } = await cliFixture(t);
  await ok(
    "table",
    "create",
    "item",
    "--fields",
    "id:int,code:int",
    "--pk",
    "id",
  );
  await ok("table", "key", "add-sk", "item", "code");
  await ok("type", "create", "custom", "Pos", "--fields", "x:int,y:int");
  await ok("type", "create", "enum", "Size", "--members", "Small,Large");
  const huge = "18446744073709551616";
  for (const args of [
    ["table", "column", "move", "item", "code", "--to", huge],
    ["table", "key", "remove-sk", "item", huge],
    ["type", "member", "move", "Size", "Large", "--to", huge],
    ["type", "field", "move", "Pos", "y", "--to", huge],
  ]) {
    const result = await cli(...args);
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stdout, /範囲外/);
  }
});

test("source move/delete follows folder namespace overrides, case-only spellings and opaque .view companions", async (t) => {
  const { root, ok, cli, file } = await cliFixture(t);
  await fs.appendFile(
    path.join(root, "masterdata.toml"),
    '\n[namespaces.folders]\n"Book" = true\n"Book/Sub" = false\n',
  );
  await fs.mkdir(file("Book/Sub"), { recursive: true });
  const original =
    "kind: schema\ntable: item\nfields: [{name: id, type: int}]\nprimaryKey: {fields: [id]}\n";
  const view = "# comment\r\nbad: [\r\n";
  await fs.writeFile(file("Book/Sub/Item.yaml"), original);
  await fs.writeFile(file("Book/Sub/Item.yaml.view"), view);
  await ok("source", "move", "Book/Sub/Item", "Book/Sub/item");
  assert.deepEqual((await fs.readdir(file("Book/Sub"))).sort(), [
    "item.yaml",
    "item.yaml.view",
  ]);
  await fs.writeFile(file("Book/orphan.yaml.view"), "retain");
  assert.equal(
    (await cli("source", "move", "Book/Sub/item", "Book/orphan")).exitCode,
    1,
  );
  assert.equal(
    await fs.readFile(file("Book/orphan.yaml.view"), "utf8"),
    "retain",
  );
  await fs.unlink(file("Book/orphan.yaml.view"));
  await ok("source", "move", "sources/Book", "Shelf");
  assert.equal(
    await fs.readFile(file("Shelf/Sub/item.yaml"), "utf8"),
    original,
  );
  assert.equal(
    await fs.readFile(file("Shelf/Sub/item.yaml.view"), "utf8"),
    view,
  );
  assert.deepEqual((await ok("config", "show")).config.namespaces.folders, {
    Shelf: true,
    "Shelf/Sub": false,
  });
  await ok("source", "delete", "Shelf");
  assert.deepEqual(await fs.readdir(file("")), []);
  assert.deepEqual((await ok("config", "show")).config.namespaces.folders, {});
});

test(
  "CLI-006 only publishes a matching profile and reports actual build identity and outputs",
  { timeout: 180000 },
  async (t) => {
    const root = await tempDir(t);
    await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });
    const cli = (...args: string[]) =>
      runCli([...args, "--json"], { cwd: root });
    const built = await cli("build", "--profile", "development");
    assert.equal(built.exitCode, 0, built.stdout);
    const { result } = JSON.parse(built.stdout);
    const options = await fs.readFile(
      path.join(result.directory, "Generated/MasterMemory.Options.g.cs"),
      "utf8",
    );
    assert.match(
      options,
      /\[assembly: MasterMemoryGeneratorOptions\(Namespace = "Masterdata.Generated"\)\]/,
    );
    for (const profile of ["production", "unknown"]) {
      const rejected = await cli(
        "publish",
        "--profile",
        profile,
        "--csharp",
        "must-not-create",
        "--binary",
        "must-not-create/data.bytes",
      );
      assert.equal(rejected.exitCode, 1);
      assert.match(rejected.stdout, /プロファイル/);
      assert(
        !(await fs.stat(path.join(root, "must-not-create")).catch(() => null)),
      );
    }
    for (const target of [
      "SOURCES/output",
      ".MASTERDATA/sub",
      "MasterData.toml",
    ]) {
      const denied = await cli("publish", "--csharp", target);
      assert.equal(denied.exitCode, 1);
      assert.match(denied.stdout, /編集元/);
    }
    const published = await cli("publish", "--profile", "development");
    assert.equal(published.exitCode, 0, published.stdout);
    const output = JSON.parse(published.stdout);
    assert.equal(output.profile, "development");
    assert.equal(output.buildId, path.basename(result.directory));
    assert.equal(output.outputCount, result.files.length);
    const text = await runCli(["publish"], { cwd: root });
    assert.match(text.stdout, /profile=development/);
    assert(text.stdout.includes(output.buildId));
    assert(text.stdout.includes(`outputCount=${result.files.length}`));
    const rebuilt = await cli("publish", "--build", "--profile", "production");
    assert.equal(rebuilt.exitCode, 0, rebuilt.stdout);
    assert.equal(JSON.parse(rebuilt.stdout).profile, "production");
    assert.notEqual(JSON.parse(rebuilt.stdout).buildId, output.buildId);
  },
);

test("Rust Build diagnoses an empty project and emits a null-safe string ValueObject", async (t) => {
  const { cli, ok, file } = await cliFixture(t);
  const empty = await cli("build");
  assert.equal(empty.exitCode, 1);
  assert.match(empty.stdout, /テーブル/);
  await fs.writeFile(
    file("code.yaml"),
    "kind: type\nname: ItemCode\nvalueObject: {underlying: string}\n",
  );
  await ok(
    "table",
    "create",
    "item",
    "--fields",
    "id:int,code:ItemCode",
    "--pk",
    "id",
  );
  const { result } = await ok("build");
  assert.match(
    await fs.readFile(
      path.join(result.directory, "Generated/ItemCode.g.cs"),
      "utf8",
    ),
    /ToString\(\) => Value \?\? ""/,
  );
  await fs.writeFile(
    file("other.yaml"),
    "kind: type\nname: ITEM\ncustom: {fields: []}\n",
  );
  const collision = await cli("build");
  assert.equal(collision.exitCode, 1);
  assert.match(collision.stdout, /item\.yaml/);
  assert.match(collision.stdout, /other\.yaml/);
});

test("BOM付きYAMLと設定の並び順を保ち、UTF-8でないファイルは対象を示して読込を中止する", async (t) => {
  const root = await tempDir(t);
  const cli = (...argv: string[]) => runCli(argv, { cwd: root });
  await fs.mkdir(path.join(root, "sources"));
  const config =
    'name = "Encoding"\n\n[publish]\ncsharp = ""\nbinary = ""\n\n[profiles.production]\ninclude = []\nexclude = [ "debug" ]\n\n[profiles.development]\ninclude = []\nexclude = []\n';
  await fs.writeFile(path.join(root, projectFileName), config);
  const item = path.join(root, "sources/item.yaml");
  // Editors on Windows often save UTF-8 with a byte order mark.
  await fs.writeFile(
    item,
    "\ufeffkind: schema\r\ntable: item\r\nfields:\r\n  - {key: 0, name: id, type: int}\r\nprimaryKey: {fields: [id]}\r\nrecords:\r\n  - {id: 1}\r\n",
  );
  const validated = await cli("validate", "--json");
  assert.equal(validated.exitCode, 0, validated.stderr || validated.stdout);
  const inspected = JSON.parse((await cli("inspect", "--json")).stdout);
  assert.deepEqual(
    inspected.tables.map((table: { name: string }) => table.name),
    ["item"],
  );
  assert.deepEqual(Object.keys(inspected.config.profiles), [
    "production",
    "development",
  ]);

  const added = await cli("record", "add", "item", "id=2");
  assert.equal(added.exitCode, 0, added.stderr || added.stdout);
  const written = await fs.readFile(item, "utf8");
  // Same as a GUI save: the edited file keeps CRLF and drops the mark.
  assert.equal(written.startsWith("\ufeff"), false);
  assert.match(written, /^kind: schema\r\n/);
  assert.equal(parseSource("item.yaml", written).data.records.length, 2);

  const renamed = await cli("config", "set", "--name", "Renamed");
  assert.equal(renamed.exitCode, 0, renamed.stderr || renamed.stdout);
  const saved = await fs.readFile(path.join(root, projectFileName), "utf8");
  for (const [before, after] of [
    ["[publish]", "[profiles.production]"],
    ["[profiles.production]", "[profiles.development]"],
    ["csharp =", "binary ="],
  ])
    assert.ok(saved.indexOf(before) < saved.indexOf(after), saved);

  // "日本語" in Shift_JIS. The bytes must survive and the message must say which file.
  const legacy = Buffer.from([0x23, 0x20, 0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 0x0a]);
  await fs.mkdir(path.join(root, "sources/old"));
  await fs.writeFile(path.join(root, "sources/old/legacy.yaml"), legacy);
  for (const argv of [["inspect"], ["validate"], ["record", "add", "item", "id=3"]]) {
    const refused = await cli(...argv);
    assert.equal(refused.exitCode, 1, argv.join(" "));
    assert.match(refused.stderr, /sources\/old\/legacy\.yaml: UTF-8/);
  }
  assert.deepEqual(await fs.readFile(path.join(root, "sources/old/legacy.yaml")), legacy);
  assert.equal(await fs.readFile(item, "utf8"), written);
});

async function adventureWith(
  t: { after(fn: () => Promise<void>): void },
  fixtures: string[],
) {
  const root = await tempDir(t);
  await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });
  for (const name of fixtures)
    await fs.copyFile(
      path.resolve("tests/fixtures/build", name),
      path.join(root, "sources", name),
    );
  return root;
}

test(
  "Build は複合キーへの参照を MasterMemory 4 の形で生成して読み戻す",
  { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD },
  async (t) => {
    const root = await adventureWith(t, ["translation.yaml", "stage.yaml"]);
    const built = await runCli(["build", "--json"], { cwd: root });
    assert.equal(built.exitCode, 0, built.stderr || built.stdout);
    const { result } = JSON.parse(built.stdout);
    const read = (file: string) =>
      fs.readFile(path.join(result.directory, file), "utf8");

    const project = await read("Builder.csproj");
    assert.match(project, /Include="MasterMemory" Version="4\.0\.0"/);
    assert.match(project, /Include="MessagePack" Version="4\.1\.2"/);

    // 複合キーは、項目を1つずつ渡す。タプルにまとめない。
    assert.match(
      await read("Generated/Translation.g.cs"),
      /FindByGroupIdAndLocale\(ParentGroup\.Value, ParentLocale\);/,
    );
    const stage = await read("Generated/Stage.g.cs");
    assert.match(stage, /FindByAreaAndKind\(LinkArea\.Value, LinkKind\);/);
    assert.match(stage, /FindByArea\(SameArea\);/);

    // 読み戻しは、圧縮などの指定がない MemoryDatabase で行う。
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
  },
);

test(
  "Build は配列と null 許容と入れ子の型を読み戻す",
  { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD },
  async (t) => {
    const root = await adventureWith(t, ["wrap.yaml", "shape.yaml"]);
    const built = await runCli(["build", "--json"], { cwd: root });
    assert.equal(built.exitCode, 0, built.stderr || built.stdout);
    const { result } = JSON.parse(built.stdout);
    assert.match(
      result.log,
      /PASS MasterMemory build \/ reload \/ every selected row/,
    );
    const shape = await fs.readFile(
      path.join(result.directory, "Generated/Shape.g.cs"),
      "utf8",
    );
    assert.match(shape, /\[Key\(300\)\]/);
    assert.match(shape, /Rarity\[\] Rarities/);
    assert.match(shape, /CombatStats\? OptStats/);
    assert.match(shape, /Wrap\[\] Wraps/);
  },
);

test("Rust の検証はシリアライズ番号の上限と予約した生成名を確かめる", async (t) => {
  const { cli, file } = await cliFixture(t);
  const problems = async () =>
    JSON.parse((await cli("validate")).stdout).problems as {
      code: string;
      path: unknown[];
      message: string;
    }[];
  const stats = (key: number) =>
    `kind: type\nname: Stats\ncustom: {fields: [{name: hp, type: int}, {name: label, type: string, key: ${key}}]}\n`;

  await fs.writeFile(file("stats.yaml"), stats(65535));
  assert.deepEqual(await problems(), []);

  await fs.writeFile(file("stats.yaml"), stats(65536));
  const tooLarge = await problems();
  assert.equal(tooLarge.length, 1, JSON.stringify(tooLarge));
  assert.equal(tooLarge[0].code, "KEY");
  assert.deepEqual(tooLarge[0].path, ["custom", "fields", 1, "key"]);
  assert.match(tooLarge[0].message, /0〜65535/);
  await fs.writeFile(file("stats.yaml"), stats(1));

  // MasterMemory 4 が作るクラスの名前は使えない。作らなくなったクラスの名前は使える。
  await fs.writeFile(
    file("reserved.yaml"),
    "kind: type\nname: mastermemoryTableFormatters\ncustom: {fields: []}\n",
  );
  const reserved = await problems();
  assert.equal(reserved.length, 1, JSON.stringify(reserved));
  assert.equal(reserved[0].code, "NAME");
  await fs.writeFile(
    file("reserved.yaml"),
    "kind: type\nname: MasterMemoryResolver\ncustom: {fields: []}\n",
  );
  assert.deepEqual(await problems(), []);
  // マスター値の名前は、別のリストで確かめている。そちらも同じ。
  await fs.writeFile(
    file("reserved.yaml"),
    "kind: masterValue\ntable: MasterMemoryResolver\nkeyMode: number\nfields: []\nrecords: [{}]\n",
  );
  assert.deepEqual(await problems(), []);
});

test("CLI は 65535 を超えるシリアライズ番号を受け付けない", async (t) => {
  const { cli, ok, file } = await cliFixture(t);
  await ok("table", "create", "big", "--fields", "id:int", "--pk", "id");
  const before = await fs.readFile(file("big.yaml"), "utf8");
  for (const key of ["65536", "-1", "2147483648", "abc"]) {
    const refused = await cli("table", "column", "add", "big", "extra", "int", `--key=${key}`);
    assert.equal(refused.exitCode, 1, key);
    assert.match(refused.stdout, /--key は0〜65535の整数で指定してください。/);
  }
  const tx = await runCli(["tx", "--json"], {
    cwd: path.dirname(path.dirname(file("big.yaml"))),
    stdin: JSON.stringify([
      { op: "table.column.add", table: "big", name: "extra", type: "int", key: 65536 },
    ]),
  });
  assert.equal(tx.exitCode, 1);
  assert.match(tx.stdout, /key は0〜65535の整数で指定してください。/);
  assert.equal(await fs.readFile(file("big.yaml"), "utf8"), before);

  await ok("table", "column", "add", "big", "extra", "int", "--key", "65535");
  assert.match(await fs.readFile(file("big.yaml"), "utf8"), /key: 65535/);

  // 番号を指定しない追加は、最大の次（65536）ではなく、空いているいちばん小さい番号を使う。
  const added = await ok("table", "column", "add", "big", "auto", "int");
  assert.deepEqual(added.problems ?? [], []);
  const fields = parseSource("big.yaml", await fs.readFile(file("big.yaml"), "utf8")).data.fields;
  assert.deepEqual(
    fields.map((f: any) => [f.name, Number(f.key)]),
    [["id", 0], ["extra", 65535], ["auto", 1]],
  );
});

test(
  "publish は別のライブラリ向けに作った Build を配らない",
  { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD },
  async (t) => {
    const root = await adventureWith(t, []);
    const built = await runCli(["build", "--json"], { cwd: root });
    assert.equal(built.exitCode, 0, built.stderr || built.stdout);

    // MasterMemory 3 向けに作っていた版は、何向けかを記録していない。
    const latestFile = path.join(root, ".masterdata/latest-build.json");
    const latest = JSON.parse(await fs.readFile(latestFile, "utf8"));
    assert.equal(latest.target, "MasterMemory 4");
    delete latest.target;
    await fs.writeFile(latestFile, JSON.stringify(latest));

    const refused = await runCli(["publish", "--json"], { cwd: root });
    assert.equal(refused.exitCode, 1);
    assert.match(refused.stdout, /MasterMemory 4 向けではありません/);
    await assert.rejects(fs.stat(path.join(root, "output")));

    const rebuilt = await runCli(["publish", "--build", "--json"], { cwd: root });
    assert.equal(rebuilt.exitCode, 0, rebuilt.stderr || rebuilt.stdout);
    assert.equal(
      JSON.parse(await fs.readFile(latestFile, "utf8")).target,
      "MasterMemory 4",
    );
    const again = await runCli(["publish", "--json"], { cwd: root });
    assert.equal(again.exitCode, 0, again.stderr || again.stdout);
  },
);

test(
  "Build は文字列の ID のキーを文字コードの順で並べる",
  { timeout: 180000, skip: !!process.env.SKIP_NATIVE_BUILD },
  async (t) => {
    const root = await adventureWith(t, ["code-order.yaml"]);
    const built = await runCli(["build", "--json"], { cwd: root });
    assert.equal(built.exitCode, 0, built.stderr || built.stdout);
    const { result } = JSON.parse(built.stdout);
    assert.match(
      await fs.readFile(
        path.join(result.directory, "Generated/ItemCode.g.cs"),
        "utf8",
      ),
      /CompareTo\(ItemCode other\) => string\.CompareOrdinal\(Value, other\.Value\);/,
    );
  },
);
