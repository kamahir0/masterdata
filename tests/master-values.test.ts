import { test } from "node:test";
import assert from "node:assert/strict";
import { Session } from "../src/core/session";
import { defaultConfig, tables } from "../src/core/types";
import { recordAllocator } from "../src/core/schema";
import {
  masterCellText,
  masterItemLookup,
  masterSearchText,
  resolveMasterValues,
} from "../src/core/master-values";
import { displayModel } from "../src/core/display-model";
import { validate } from "../src/core/validation";
import { parseSource } from "../src/core/yaml";

test("キーと定義名の変更・削除は参照を含めて戻せ、型変更後も元の値を保持する", () => {
  const master = parseSource(
    "settings.yaml",
    `kind: masterValue
table: BattleSettings
keyMode: number
fields: [{name: Limit, key: 1, valueKey: 1, type: int}]
records: [{Limit: 4}]`,
  );
  const quest = parseSource(
    "quest.yaml",
    `kind: schema
table: Quest
fields: [{name: id, key: 0, type: int}, {name: limit, key: 1, type: int}]
primaryKey: {fields: [id]}
records: [{id: 1, limit: {$masterValue: {definition: BattleSettings, key: 1}}}, {id: 2, limit: 3}]`,
  );
  const session = new Session();
  const snapshot = {
    sources: [master, quest],
    folders: [],
    config: defaultConfig(),
  };
  session.load({ root: "", token: "", snapshot, saved: [], configText: "" });
  const current = () => session.state.snapshot;
  const link = () => current().sources[1].data.records[0].limit.$masterValue;
  session.renameMaster(master.id, "BattleSettings", 0, 1001n);
  session.renameDeclaration(master.id, "Battle");
  session.renameField(master.id, 0, "MaxPartySize");
  session.move("settings.yaml", "battle.yaml");
  assert.deepEqual(link(), { definition: "Battle", key: 1001n });
  session.update(master.id, ["records", 0, "MaxPartySize"], 6n);
  assert.deepEqual(validate(current()), []);
  assert.deepEqual(
    resolveMasterValues(current()).snapshot.sources[1].data.records.map(
      (r: { limit: bigint }) => r.limit,
    ),
    [6n, 3n],
  );
  session.update(master.id, ["fields", 0, "type"], "string");
  assert.equal(current().sources[0].data.records[0].MaxPartySize, 6n);
  assert.ok(
    validate(current()).some(
      (p) => p.source === quest.id && p.code === "MASTER_VALUE",
    ),
  );
  session.undo();
  session.removeField(master.id, 0);
  assert.equal(link().key, 1001n);
  assert.ok(
    validate(current()).some(
      (p) => p.source === quest.id && p.code === "MASTER_VALUE",
    ),
  );
  session.undo();
  assert.deepEqual(validate(current()), []);
  session.redo();
  assert.equal(current().sources[0].data.fields.length, 0);
});

for (const [mode, deletedKey, expected] of [
  ["string", "Value1", "Value2"],
  ["number", 1, 2n],
] as const) {
  test(`${mode}方式で別ファイルに参照が残るキーを再採番しない`, () => {
    const source = parseSource("settings.yaml", `kind: masterValue
table: Settings
keyMode: ${mode}
fields: []
records: [{}]`);
    const usage = parseSource("messages.yaml", `kind: data
table: Messages
records: [{text: {$masterValue: {definition: Settings, key: ${deletedKey}}}}]`);
    const session = new Session();
    session.load({root: "", token: "", saved: [], configText: "", snapshot: {
      sources: [source, usage], folders: [], config: defaultConfig(),
    }});
    assert.equal(session.addField(source.id).valueKey, expected);
    session.undo();
    assert.equal(session.addField(source.id).valueKey, expected);
  });
}

test("csharpName指定・予約名MasterValueRowId検出・関数列/検索/テキストコピーの解決を行う", () => {
  const master = parseSource(
    "battle.yaml",
    `kind: masterValue
table: battle_settings
csharpName: BattleConfig
keyMode: number
fields: [{name: MaxPartySize, key: 1, valueKey: 1001, type: int}, {name: Greeting, key: 2, valueKey: 1002, type: string}]
records: [{MaxPartySize: 6, Greeting: 冒険へようこそ}]`,
  );
  const quest = parseSource(
    "quest.yaml",
    `kind: schema
table: Quest
fields: [{name: id, key: 0, type: int}, {name: limit, key: 1, type: int}, {name: title, key: 2, type: string}]
primaryKey: {fields: [id]}
records: [{id: 1, limit: {$masterValue: {definition: battle_settings, key: 1001}}, title: {$masterValue: {definition: battle_settings, key: 1002}}}]`,
  );
  quest.display = parseSource(
    "quest.yaml.view",
    `functionColumns:
  - name: doubled
    script: return row.limit * 2;
`,
  );
  const snapshot = {
    sources: [master, quest],
    folders: [],
    config: defaultConfig(),
  };
  assert.deepEqual(validate(snapshot), []);
  const lookup = masterItemLookup(snapshot);
  const row = quest.data.records[0];
  assert.match(masterSearchText(row, lookup), /冒険へようこそ/);
  assert.match(masterSearchText(row, lookup), /MaxPartySize/);
  const table = tables(snapshot)[0];
  assert.equal(masterCellText(row.limit, table.fields[1], lookup), "6");
  assert.equal(masterCellText(row.title, table.fields[2], lookup), "冒険へようこそ");
  const model = displayModel(table, snapshot);
  assert.equal((model?.input.records[0] as any).limit, 6n);
  assert.equal((model?.input.records[0] as any).title, "冒険へようこそ");

  const reserved = parseSource(
    "reserved.yaml",
    `kind: masterValue
table: ReservedTest
keyMode: number
fields: [{name: MasterValueRowId, key: 1, valueKey: 1, type: int}]
records: [{MasterValueRowId: 1}]`,
  );
  const problems = validate({
    sources: [reserved],
    folders: [],
    config: defaultConfig(),
  });
  assert.ok(
    problems.some(
      (p) => p.code === "MASTER_VALUE" && p.message.includes("MasterValueRowId"),
    ),
  );
});

test("参照中のマスター値キー衝突は参照を誤統合せず拒否し、一意キーへの変更で参照関係を保つ", () => {
  const master = parseSource(
    "limits.yaml",
    `kind: masterValue
table: Limits
keyMode: number
fields:
  - {name: Normal, key: 1, valueKey: 1, type: string}
  - {name: Urgent, key: 2, valueKey: 2, type: string}
records:
  - {Normal: 通常の案内, Urgent: 緊急の案内}`,
  );
  const ann = parseSource(
    "ann.yaml",
    `kind: schema
table: Ann
fields:
  - {name: id, key: 0, type: int}
  - {name: msg, key: 1, type: string}
primaryKey: {fields: [id]}
records:
  - {id: 1, msg: {$masterValue: {definition: Limits, key: 1}}}
  - {id: 2, msg: {$masterValue: {definition: Limits, key: 2}}}`,
  );
  const session = new Session();
  session.load({
    root: "",
    token: "",
    saved: [],
    configText: "",
    snapshot: { sources: [master, ann], folders: [], config: defaultConfig() },
  });
  assert.throws(() => session.renameMaster(master.id, "Limits", 0, 2n), /重複/);
  session.renameMaster(master.id, "Limits", 0, 3n);
  const keys = session.state.snapshot.sources[1].data.records.map(
    (r: any) => r.msg.$masterValue.key,
  );
  assert.deepEqual(keys, [3n, 2n]);
  assert.deepEqual(validate(session.state.snapshot), []);
});

test("recordAllocator は主キーのマスター値参照を実値で解決して重複採番を防ぐ", () => {
  const master = parseSource(
    "defaults.yaml",
    `kind: masterValue
table: Defaults
keyMode: number
fields: [{name: BaseId, key: 1, valueKey: 1, type: int}]
records: [{BaseId: 0}]`,
  );
  const stage = parseSource(
    "stage.yaml",
    `kind: schema
table: Stage
fields: [{name: id, key: 0, type: int}, {name: name, key: 1, type: string}]
primaryKey: {fields: [id]}
records: [{id: {$masterValue: {definition: Defaults, key: 1}}, name: Start}]`,
  );
  const snapshot = { sources: [master, stage], folders: [], config: defaultConfig() };
  const alloc = recordAllocator(snapshot, tables(snapshot)[0]);
  const added = alloc();
  assert.equal(added.id, 1n);
});
