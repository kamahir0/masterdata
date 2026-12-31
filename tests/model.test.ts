import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadWorkspace, saveWorkspace } from "../desktop/files";
import { Session } from "../src/core/session";
import { validate } from "../src/core/validation";
import { defaultConfig, tables, fieldsOf } from "../src/core/types";
import { defaultValue, flagsChange } from "../src/core/schema";
import { serialize, parseSource } from "../src/core/yaml";
async function sample() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "masterdata-test-"));
  await fs.cp(path.resolve("samples/Adventure"), root, { recursive: true });
  return { root, ...(await loadWorkspace(path.join(root, "masterdata.toml"))) };
}
test("sample includes nested nullable, full ulong, references and profiles without errors", async () => {
  const { project, root } = await sample();
  try {
    assert.deepEqual(validate(project.snapshot), []);
    assert.deepEqual(validate(project.snapshot, "production"), []);
    const item = project.snapshot.sources.find(
      (s) => s.path === "items/common.yaml",
    )!;
    assert.equal(item.data.records[0].maxPower, 18446744073709551615n);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("invalid type edits preserve values, allow unrelated operations, and Undo restores exact state", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const table = tables(s.state.snapshot).find((t) => t.name === "item")!;
    const i = table.fields.findIndex((f) => f.name === "enabled");
    const original = s.state.snapshot;
    s.update(table.source.id, ["fields", i, "type"], "int");
    assert.equal(
      s.state.snapshot.sources.find((f) => f.path === "items/common.yaml")!.data
        .records[0].enabled,
      true,
    );
    assert(validate(s.state.snapshot).some((p) => p.path.includes("enabled")));
    s.addField(table.source.id);
    s.undo();
    s.undo();
    assert.equal(s.state.snapshot, original);
    assert.equal(s.dirty, false);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("Save does not clear history; Undo after Save becomes dirty and can be saved", async () => {
  const { project, workspace, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const data = project.snapshot.sources.find(
      (s) => s.path === "items/common.yaml",
    )!;
    s.update(data.id, ["records", 0, "name"], "編集後");
    const captured = s.state.snapshot;
    const result = await saveWorkspace(workspace, {
      token: project.token,
      files: s.files(),
      folders: captured.folders,
      config: captured.config,
    });
    s.acceptSave(result, captured);
    assert.equal(s.dirty, false);
    assert(s.state.past.length);
    s.undo();
    assert(s.dirty);
    assert.equal(
      s.state.snapshot.sources.find((f) => f.id === data.id)!.data.records[0]
        .name,
      "銅の剣",
    );
    const next = s.state.snapshot;
    s.acceptSave(
      await saveWorkspace(workspace, {
        token: project.token,
        files: s.files(),
        folders: next.folders,
        config: next.config,
      }),
      next,
    );
    assert.equal(s.dirty, false);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("file moves and folder deletes are undoable drafts; Save moves files without losing values", async () => {
  const { project, workspace, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    s.move("types", "definitions");
    assert(
      s.state.snapshot.sources.some((f) => f.path.startsWith("definitions/")),
    );
    assert(await fs.stat(path.join(root, "sources/types")));
    s.remove(["definitions"]);
    assert(!s.state.snapshot.sources.some((f) => f.data?.kind === "type"));
    s.undo();
    const captured = s.state.snapshot;
    const result = await saveWorkspace(workspace, {
      token: project.token,
      files: s.files(),
      folders: captured.folders,
      config: captured.config,
    });
    s.acceptSave(result, captured);
    assert.equal(
      (
        await loadWorkspace(path.join(root, "masterdata.toml"))
      ).project.snapshot.sources.filter((f) =>
        f.path.startsWith("definitions/"),
      ).length,
      5,
    );
    s.undo();
    assert(s.dirty);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("external conflict preflight prevents every file write", async () => {
  const { project, workspace, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const a = project.snapshot.sources.find(
      (s) => s.path === "items/common.yaml",
    )!;
    const b = project.snapshot.sources.find(
      (s) => s.path === "items/schema.yaml",
    )!;
    s.update(a.id, ["records", 0, "price"], 500n);
    s.update(b.id, ["csharpName"], "AnotherItem");
    await fs.appendFile(
      path.join(root, "sources", b.path),
      "\n# external change\n",
    );
    await assert.rejects(
      saveWorkspace(workspace, {
        token: project.token,
        files: s.files(),
        folders: s.state.snapshot.folders,
        config: s.state.snapshot.config,
      }),
      /外部で変更/,
    );
    assert.equal(
      await fs.readFile(path.join(root, "sources", a.path), "utf8"),
      project.saved.find((f) => f.id === a.id)!.text,
    );
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("nullable defaults, nested bool and flags None share one semantic rule", async () => {
  const { project, root } = await sample();
  try {
    const s = project.snapshot;
    assert.equal(
      defaultValue(s, { name: "a", type: "bool", nullable: true }),
      null,
    );
    assert.equal(defaultValue(s, { name: "a", type: "bool" }), false);
    assert.deepEqual(
      defaultValue(s, { name: "a", type: "Effect", array: true }),
      [],
    );
    assert.equal(
      defaultValue(s, { name: "a", type: "CombatStats" }).enabled,
      false,
    );
    assert.deepEqual(flagsChange(["None"], ["None", "Weapon"]), ["Weapon"]);
    assert.deepEqual(flagsChange(["Weapon"], ["Weapon", "None"]), ["None"]);
    assert.deepEqual(flagsChange(["Weapon"], []), ["None"]);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("YAML serialization preserves untouched comments, quotes, bigint, and malformed text is repairable", () => {
  const input =
    '# retained\nkind: data\ntable: item\nrecords:\n  - {id: 18446744073709551615, name: "quoted", enabled: true}\n';
  const s = parseSource("a.yaml", input);
  const changed = {
    ...s,
    data: { ...s.data, records: [{ ...s.data.records[0], enabled: false }] },
  };
  const output = serialize(changed, { id: s.id, path: s.path, text: input });
  assert(output.includes("# retained"));
  assert(output.includes('"quoted"'));
  assert(output.includes("18446744073709551615"));
  assert.equal(parseSource("a.yaml", output).data.records[0].enabled, false);
  const bad = parseSource("bad.yaml", "records: [broken");
  assert(bad.syntaxError);
  assert.equal(serialize(bad), "records: [broken");
});
test("rename field groups schema, records, keys, and target references into one Undo", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const table = tables(s.state.snapshot).find((t) => t.name === "item")!;
    s.renameField(table.source.id, 0, "itemId");
    assert.deepEqual(
      s.state.snapshot.sources.find((f) => f.path === "quests/quest.yaml")!.data
        .references[0].target.fields,
      ["itemId"],
    );
    assert.equal(
      s.state.snapshot.sources.find((f) => f.path === "items/common.yaml")!.data
        .records[0].itemId,
      1001n,
    );
    assert.deepEqual(validate(s.state.snapshot), []);
    s.undo();
    assert.equal(s.dirty, false);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("adding and removing a custom field initializes nested instances in one Undo group", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const custom = s.state.snapshot.sources.find(
      (f) => f.data?.name === "CombatStats",
    )!;
    s.addField(custom.id);
    let item = s.state.snapshot.sources.find(
      (f) => f.path === "items/common.yaml",
    )!;
    assert.equal(item.data.records[0].stats.field1, "");
    assert.equal(item.data.records[0].effects[0].stats.field1, "");
    s.renameField(custom.id, 4, "luck");
    item = s.state.snapshot.sources.find(
      (f) => f.path === "items/common.yaml",
    )!;
    assert.equal(item.data.records[0].effects[0].stats.luck, "");
    s.removeField(custom.id, 4);
    assert.equal(
      fieldsOf(s.state.snapshot.sources.find((f) => f.id === custom.id)).length,
      4,
    );
    s.undo();
    assert.equal(
      fieldsOf(s.state.snapshot.sources.find((f) => f.id === custom.id)).at(-1)
        ?.name,
      "luck",
    );
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("Enum rename updates typed data without rewriting unrelated text", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const type = project.snapshot.sources.find(
      (f) => f.data?.name === "Rarity",
    )!;
    s.renameMember(type.id, 0, "Normal");
    const item = s.state.snapshot.sources.find(
      (f) => f.path === "items/common.yaml",
    )!;
    assert.equal(item.data.records[0].rarity, "Normal");
    assert.equal(item.data.records[0].name, "銅の剣");
    assert.deepEqual(validate(s.state.snapshot), []);
    s.undo();
    assert.equal(s.dirty, false);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("semantic and YAML syntax errors can be saved without implicit validation", async () => {
  const { project, workspace, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const source = s.state.snapshot.sources.find(
      (f) => f.path === "types/rarity.yaml",
    )!;
    s.raw(source.id, "kind: [unfinished");
    const captured = s.state.snapshot;
    s.acceptSave(
      await saveWorkspace(workspace, {
        token: project.token,
        files: s.files(),
        folders: captured.folders,
        config: captured.config,
      }),
      captured,
    );
    assert.equal(
      await fs.readFile(path.join(root, "sources/types/rarity.yaml"), "utf8"),
      "kind: [unfinished",
    );
    assert.equal(s.dirty, false);
    s.undo();
    assert(s.dirty);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("a save acknowledgement cannot overwrite newer in-memory edits", async () => {
  const { project, workspace, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const source = project.snapshot.sources.find(
      (f) => f.path === "items/common.yaml",
    )!;
    s.update(source.id, ["records", 0, "name"], "保存する値");
    const captured = s.state.snapshot;
    const promise = saveWorkspace(workspace, {
      token: project.token,
      files: s.files(),
      folders: captured.folders,
      config: captured.config,
    });
    s.update(source.id, ["records", 0, "name"], "保存中に変更");
    s.acceptSave(await promise, captured);
    assert.equal(
      s.state.snapshot.sources.find((f) => f.id === source.id)!.data.records[0]
        .name,
      "保存中に変更",
    );
    assert(s.dirty);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("comments added in text mode survive later GUI edits and CRLF stays CRLF", () => {
  const source = parseSource(
    "a.yaml",
    '# new comment\r\nkind: data\r\ntable: item\r\nrecords:\r\n  - {id: 1, name: "quoted"}\r\n',
  );
  const changed = {
    ...source,
    data: { ...source.data, records: [{ id: 1n, name: "changed" }] },
  };
  const output = serialize(changed);
  assert(output.includes("# new comment\r\n"));
  assert(output.includes('"changed"'));
  assert(!/(?<!\r)\n/.test(output));
});
test("session identities survive row and column edits but duplicates have independent identities", async () => {
  const { identity } = await import("../src/core/identity");
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const table = tables(s.state.snapshot).find((t) => t.name === "item")!;
    const data = s.state.snapshot.sources.find(
      (f) => f.path === "items/common.yaml",
    )!;
    const rowId = identity(data.data.records[0]);
    const fieldId = identity(table.fields[0]);
    s.update(data.id, ["records", 0, "price"], 777n);
    assert.equal(
      identity(
        s.state.snapshot.sources.find((f) => f.id === data.id)!.data.records[0],
      ),
      rowId,
    );
    s.update(table.source.id, ["fields", 0, "type"], "long");
    assert.equal(
      identity(
        tables(s.state.snapshot).find((t) => t.name === "item")!.fields[0],
      ),
      fieldId,
    );
    s.addRow(table.source.id, data.id, data.data.records[0]);
    assert.notEqual(
      identity(
        s.state.snapshot.sources
          .find((f) => f.id === data.id)!
          .data.records.at(-1),
      ),
      rowId,
    );
  } finally {
    await fs.rm(root, { recursive: true });
  }
});

test("edited YAML normalizes old and appended collections to block layout without losing annotations or values", () => {
  const source = parseSource(
    "rarity.yaml",
    '# rarity\r\nkind: type\r\nname: Rarity\r\nenum:\r\n  underlying: ulong\r\n  members:\r\n    - {name: "Common", value: 0} # first\r\n    - {name: Epic, value: 18446744073709551615}\r\n',
  );
  const data = {
    ...source.data,
    enum: {
      ...source.data.enum,
      members: [...source.data.enum.members, { name: "Member1", value: 3n }],
    },
  };
  const output = serialize({ ...source, data });
  assert(!output.includes("{"));
  assert(output.includes('    - name: "Common"'));
  assert(output.includes("    - name: Member1\r\n      value: 3"));
  assert(output.includes("# first"));
  assert(output.includes("# rarity\r\n"));
  assert(!/(?<!\r)\n/.test(output));
  const reopened = parseSource("rarity.yaml", output);
  assert.deepEqual(reopened.data, data);
  assert.equal(serialize(reopened), output);
});

test("current-source save leaves other drafts, deletions, folders and configuration untouched", async () => {
  const { project, workspace, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const a = project.snapshot.sources.find(
      (f) => f.path === "types/rarity.yaml",
    )!;
    const b = project.snapshot.sources.find(
      (f) => f.path === "items/common.yaml",
    )!;
    const originalB = project.saved.find((f) => f.id === b.id)!.text;
    s.update(a.id, ["enum", "members", 2, "value"], 4n);
    s.update(b.id, ["records", 0, "name"], "別の編集中データ");
    s.remove(["types/item-code.yaml"]);
    const pendingFolder = s.addFolder();
    s.change("設定", (snapshot) => ({
      ...snapshot,
      config: { ...snapshot.config, name: "編集中の名前" },
    }));
    const captured = s.state.snapshot;
    const ids = [a.id];
    s.acceptSave(
      await saveWorkspace(workspace, {
        token: project.token,
        files: s.files(ids),
        folders: s.saveFolders(captured, ids),
        config: s.saveConfig(captured, ids),
      }),
      captured,
      ids,
    );
    assert.equal(
      s.dirtySource(s.state.snapshot.sources.find((f) => f.id === a.id)!),
      false,
    );
    assert(s.dirtySource(s.state.snapshot.sources.find((f) => f.id === b.id)!));
    assert(s.dirty);
    assert.equal(
      await fs.readFile(path.join(root, "sources", b.path), "utf8"),
      originalB,
    );
    assert(!s.saveFolders(captured, ids).includes(pendingFolder));
    assert.equal(
      s.saveConfig(captured, ids).name,
      project.snapshot.config.name,
    );
    const all = s.state.snapshot;
    s.acceptSave(
      await saveWorkspace(workspace, {
        token: project.token,
        files: s.files(),
        folders: s.saveFolders(all),
        config: s.saveConfig(all),
      }),
      all,
    );
    assert.equal(s.dirty, false);
    s.undo();
    assert(s.dirty);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});

test("partial save acknowledges a moved source without swallowing edits during I/O", async () => {
  const { project, workspace, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const a = project.snapshot.sources.find(
      (f) => f.path === "types/rarity.yaml",
    )!;
    s.move(a.path, "new/deep/rarity.yaml");
    const captured = s.state.snapshot,
      ids = [a.id];
    const pending = saveWorkspace(workspace, {
      token: project.token,
      files: s.files(ids),
      folders: s.saveFolders(captured, ids),
      config: s.saveConfig(captured, ids),
    });
    s.update(a.id, ["enum", "members", 0, "value"], 7n);
    s.acceptSave(await pending, captured, ids);
    assert(s.dirtySource(s.state.snapshot.sources.find((f) => f.id === a.id)!));
    assert(await fs.stat(path.join(root, "sources/new/deep/rarity.yaml")));
    await assert.rejects(fs.stat(path.join(root, "sources/types/rarity.yaml")));
    s.undo();
    assert.equal(
      s.dirtySource(s.state.snapshot.sources.find((f) => f.id === a.id)!),
      false,
    );
    assert.equal(s.dirty, false);
    s.undo();
    assert(s.dirtySource(s.state.snapshot.sources.find((f) => f.id === a.id)!));
  } finally {
    await fs.rm(root, { recursive: true });
  }
});

test("discard restores only the chosen source, removes new drafts and remains undoable", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    const a = project.snapshot.sources[0],
      b = project.snapshot.sources[1];
    s.update(a.id, ["table"], "draft-a");
    s.update(b.id, ["table"], "draft-b");
    s.change("設定", (snapshot) => ({
      ...snapshot,
      config: { ...snapshot.config, name: "draft-project" },
    }));
    const draft = s.state.snapshot;
    s.discardSource(a.id);
    assert.equal(
      s.state.snapshot.sources.find((source) => source.id === a.id),
      a,
    );
    assert.equal(s.dirtySource(a), false);
    assert.equal(
      s.state.snapshot.sources.find((source) => source.id === b.id),
      draft.sources[1],
    );
    assert.equal(s.state.snapshot.config, draft.config);
    s.undo();
    assert.equal(s.state.snapshot, draft);
    const id = s.add("enum");
    s.discardSource(id);
    assert(!s.state.snapshot.sources.some((source) => source.id === id));
    s.undo();
    assert(s.state.snapshot.sources.some((source) => source.id === id));
    s.change("ファイル削除", (snapshot) => ({
      ...snapshot,
      sources: snapshot.sources.filter((source) => source.id !== a.id),
    }));
    s.discardSource(a.id);
    assert.equal(
      s.state.snapshot.sources.find((source) => source.id === a.id),
      a,
    );
    // Another draft can occupy the original path after a move: don't produce duplicate paths.
    s.change("衝突", (snapshot) => ({
      ...snapshot,
      sources: snapshot.sources.map((source) =>
        source.id === a.id
          ? { ...source, path: "moved.yaml" }
          : source.id === b.id
            ? { ...source, path: a.path }
            : source,
      ),
    }));
    const collision = s.state.snapshot;
    assert.throws(() => s.discardSource(a.id), /別のファイル/);
    assert.equal(s.state.snapshot, collision);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});

test("primitive array identities survive value edits, duplicate insertion, reorder and Undo without entering YAML", async () => {
  const { itemIdentities, moveItem, spliceItems } = await import(
    "../src/core/identity"
  );
  const { setIn } = await import("../src/core/types");
  const { project, root } = await sample();
  try {
    const session = new Session();
    session.load(project);
    const source = project.snapshot.sources.find(
      (s) => s.data.kind === "schema",
    )!;
    session.update(
      source.id,
      ["records", 0, "values"],
      ["same", "same", "other"],
    );
    const read = () =>
      session.getState().snapshot.sources.find((s) => s.id === source.id)!.data
        .records[0].values;
    const initial = read(),
      ids = [...itemIdentities(initial)];
    assert.equal(new Set(ids).size, 3);
    session.update(source.id, ["records", 0, "values", 0], "edited");
    assert.deepEqual(itemIdentities(read()), ids);
    const duplicated = spliceItems(read(), 1, 0, "same");
    session.update(source.id, ["records", 0, "values"], duplicated);
    const added = itemIdentities(read())[1];
    assert.ok(!ids.includes(added));
    session.update(source.id, ["records", 0, "values"], moveItem(read(), 2, 0));
    assert.deepEqual(itemIdentities(read()), [ids[1], ids[0], added, ids[2]]);
    session.undo();
    assert.equal(read(), duplicated);
    session.undo();
    assert.deepEqual(itemIdentities(read()), ids);
    session.undo();
    assert.equal(read(), initial);
    assert.deepEqual(itemIdentities(setIn(initial, [1], "changed")), ids);
    const yaml = session.files().find((f) => f.id === source.id)!.text;
    assert.ok(ids.every((id) => !yaml.includes(id)));
  } finally {
    await fs.rm(root, { recursive: true });
  }
});

test("provisional source and folder creation preserve draft and history until confirmed", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    s.addFolder();
    s.undo();
    const before = s.getState();
    const source = s.prepareSource("table", "types");
    const folder = s.prepareFolder("types");
    assert.equal(s.getState(), before);
    assert.equal(s.dirty, false);
    assert.equal(s.state.future.length, 1);
    const confirmed = { ...source, path: "types/confirmed.yaml" };
    s.create(confirmed);
    assert.equal(s.state.future.length, 0);
    assert.equal(s.state.snapshot.sources.at(-1), confirmed);
    s.undo();
    assert.equal(s.state.snapshot, before.snapshot);
    assert.equal(s.dirty, false);
    s.redo();
    assert.equal(s.state.snapshot.sources.at(-1)?.path, confirmed.path);
    const beforeFolder = s.state.snapshot;
    s.create(folder);
    assert(s.state.snapshot.folders.includes(folder));
    s.undo();
    assert.equal(s.state.snapshot, beforeFolder);
    const state = s.getState();
    assert.throws(() => s.create({ ...source, path: confirmed.path }), /同名/);
    assert.throws(() => s.create("types"), /同名/);
    assert.throws(() => s.create({ ...source, path: "types/../invalid.yaml" }), /使用できない/);
    assert.equal(s.getState(), state);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});

test("provisional default names avoid explicit and implicit folder paths", () => {
  const s = new Session();
  s.state = {
    ...s.state,
    snapshot: {
      ...s.state.snapshot,
      folders: ["new-table1.yaml", "新しいフォルダ1/child"],
      sources: [{ id: "existing", path: "新しいフォルダ2/child.yaml", data: null, raw: "" }],
    },
  };
  assert.equal(s.prepareSource("table").path, "new-table2.yaml");
  assert.equal(s.prepareFolder(), "新しいフォルダ3");
});

test("malformed enum/flags members, keys and references report local problems without losing other diagnostics", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    for (const source of project.snapshot.sources) {
      if (source.data.enum || source.data.flags) {
        const kind = source.data.enum ? "enum" : "flags";
        s.update(source.id, [kind, "members"], [null, "scalar", [], ...source.data[kind].members]);
      }
    }
    const schema = project.snapshot.sources.find((f) => f.data.kind === "schema")!;
    s.update(schema.id, ["secondaryKeys"], [null, "scalar", []]);
    s.update(schema.id, ["references"], [null, "scalar", []]);
    s.update(schema.id, ["records", 0, "id"], "bad integer");
    const problems = validate(s.state.snapshot);
    for (const key of ["secondaryKeys", "references"])
      for (let i = 0; i < 3; i++)
        assert(problems.some((p) => p.source === schema.id && JSON.stringify(p.path) === JSON.stringify([key, i]) && p.code === "SHAPE"));
    for (const source of s.state.snapshot.sources.filter((f) => f.data.enum || f.data.flags))
      for (let i = 0; i < 3; i++)
        assert(problems.some((p) => p.source === source.id && p.path.at(-1) === i && p.code === "SHAPE"));
    assert(problems.some((p) => p.source === schema.id && p.path.includes("id") && p.code === "VALUE"));
  } finally { await fs.rm(root, { recursive: true }); }
});

test("source creation/move rejects hidden names and embedded Windows paths without changing history", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session(); s.load(project);
    const before = s.state;
    for (const name of [".hidden", "nested/.hidden", "C:/escape", "nested/C:escape", "nested\\escape"])
      assert.throws(() => s.create(name), /名前|文字/);
    assert.throws(() => s.move("types", ".hidden-types"), /名前/);
    assert.equal(s.state, before);
  } finally { await fs.rm(root, { recursive: true }); }
});

test("folder rename and delete track namespace folder settings with Undo, while file moves keep destination settings", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    s.change("名前空間設定", (snapshot) => ({
      ...snapshot,
      folders: [...snapshot.folders, "Battle", "Battle/Tutorial"],
      config: {
        ...snapshot.config,
        namespaces: {
          root: "PjName",
          useFolders: true,
          folders: { Battle: true, "Battle/Tutorial": false },
        },
      },
    }));
    s.move("Battle", "Combat");
    assert.deepEqual(s.state.snapshot.config.namespaces?.folders, {
      Combat: true,
      "Combat/Tutorial": false,
    });
    s.undo();
    assert.deepEqual(s.state.snapshot.config.namespaces?.folders, {
      Battle: true,
      "Battle/Tutorial": false,
    });
    s.move("items/schema.yaml", "Battle/schema.yaml");
    assert.deepEqual(s.state.snapshot.config.namespaces?.folders, {
      Battle: true,
      "Battle/Tutorial": false,
    });
    s.remove(["Battle"]);
    assert.deepEqual(s.state.snapshot.config.namespaces?.folders, {});
    s.undo();
    assert.deepEqual(s.state.snapshot.config.namespaces?.folders, {
      Battle: true,
      "Battle/Tutorial": false,
    });
    s.move("quests", "Quest");
    assert(
      validate(s.state.snapshot).some(
        (p) => p.code === "NAMESPACE" && p.message.includes("型名「Quest」"),
      ),
    );
    s.change("QuestフォルダOFF", (snapshot) => ({
      ...snapshot,
      config: {
        ...snapshot.config,
        namespaces: {
          ...snapshot.config.namespaces!,
          folders: { ...snapshot.config.namespaces!.folders, Quest: false },
        },
      },
    }));
    assert.deepEqual(
      validate(s.state.snapshot).filter((p) => p.code === "NAMESPACE"),
      [],
    );
  } finally {
    await fs.rm(root, { recursive: true });
  }
});

test("YAML sequence comments and quotes follow identity through deletion and reorder", () => {
  const source = parseSource(
    "rows.yaml",
    "records:\n  - id: 1 # 初級\n    text: 'one'\n  - id: 2 # 上級\n    text: \"two\"\n",
  );
  source.data.records.reverse();
  source.data.records[0].text = "edited";
  const reordered = serialize(source);
  assert.match(
    reordered,
    /id: 2 # 上級\n    text: "edited"[\s\S]*id: 1 # 初級/,
  );
  source.data.records.pop();
  assert.match(serialize(source), /id: 2 # 上級/);
  assert.doesNotMatch(serialize(source), /初級/);
  const values = parseSource("tags.yaml", "- one # first\n- two # second\n");
  values.data.shift();
  assert.equal(serialize(values), "- two # second\n");
});

test("YAML patches BigInt keys in place and treats prototype names as own fields only", () => {
  const source = parseSource(
    "keys.yaml",
    "1: old # first\ntoString: removed\nconstructor: removed\nvalueOf: removed\n__proto__: retained\n",
  );
  source.data = { "1": "new", ["__proto__"]: "retained" };
  const result = serialize(source);
  assert.equal(result, "1: new # first\n__proto__: retained\n");
  const roundTrip = parseSource("keys.yaml", result);
  assert.equal(roundTrip.syntaxError, undefined);
  assert.deepEqual(roundTrip.data, source.data);
  assert.equal(Object.getPrototypeOf(roundTrip.data), Object.prototype);
});

test("validate memoizes deep non-cyclic custom DAGs in O(V+E) and keeps shared cycle diagnostics", () => {
  const depth = 24;
  const sources = [
    parseSource(
      "types/T0.yaml",
      "kind: type\nname: T0\ncustom:\n  fields:\n    - { name: a, key: 0, type: int }\n    - { name: b, key: 1, type: int }\n",
    ),
  ];
  for (let i = 1; i <= depth; i++) {
    sources.push(
      parseSource(
        `types/T${i}.yaml`,
        `kind: type\nname: T${i}\ncustom:\n  fields:\n    - { name: left, key: 0, type: T${i - 1} }\n    - { name: right, key: 1, type: T${i - 1} }\n`,
      ),
    );
  }
  const start = performance.now();
  const problems = validate({ sources, folders: [], config: defaultConfig() });
  const elapsed = performance.now() - start;
  assert.deepEqual(problems, []);
  assert.ok(elapsed < 500, `DAG validation took too long: ${elapsed}ms`);

  const cycleSources = [
    parseSource("types/A.yaml", "kind: type\nname: A\ncustom:\n  fields: [{ name: b, key: 0, type: B }]\n"),
    parseSource("types/B.yaml", "kind: type\nname: B\ncustom:\n  fields: [{ name: a, key: 0, type: A }]\n"),
    parseSource("types/C.yaml", "kind: type\nname: C\ncustom:\n  fields: [{ name: a, key: 0, type: A }]\n"),
  ];
  const cycleProblems = validate({ sources: cycleSources, folders: [], config: defaultConfig() });
  for (const s of cycleSources) {
    assert.ok(cycleProblems.some((p) => p.source === s.id && p.code === "CYCLE"));
  }
});

test("TS validation matches Rust parity: profiles keep masterValue and original row index, C# names/keys/FKs checked", () => {
  const config = {
    ...defaultConfig(),
    profiles: { prod: { include: ["prod"], exclude: [] } },
  };
  const master = parseSource(
    "limits.yaml",
    "kind: masterValue\ntable: Limits\nkeyMode: number\nfields: [{ name: Max, key: 1, valueKey: 1, type: int }]\nrecords: [{ Max: 5 }]\n",
  );
  const schema = parseSource(
    "items.yaml",
    `kind: schema
table: item
fields:
  - { name: id, key: 0, type: int }
  - { name: limit, key: 1, type: int }
primaryKey: { fields: [id] }
records:
  - { id: 1, limit: 1 }
  - { id: 2, limit: { $masterValue: { definition: Limits, key: 1 } }, $tags: [prod] }
  - { id: 3, limit: "bad", $tags: [prod] }
`,
  );
  const profileProblems = validate({ sources: [master, schema], folders: [], config }, "prod");
  assert.equal(profileProblems.length, 1);
  assert.deepEqual(profileProblems[0].path, ["records", 2, "limit"]);

  const clashTable = parseSource(
    "enemy.yaml",
    `kind: schema
table: enemy
fields:
  - { name: id, key: 0, type: int }
  - { name: class, key: 1, type: int }
  - { name: foo_bar, key: 2, type: int }
  - { name: fooBar, key: 3, type: int }
  - { name: arrRef, key: 4, type: int, array: true }
primaryKey: { fields: [id] }
references:
  - { name: BadRef, fields: [arrRef], target: { table: enemy, fields: [id] } }
records: []
`,
  );
  const clashType = parseSource(
    "types/Enemy.yaml",
    "kind: type\nname: Enemy\nenum:\n  underlying: int\n  members:\n    - { name: A, value: '' }\n",
  );
  const clashProblems = validate({ sources: [clashTable, clashType], folders: [], config: defaultConfig() });
  assert.ok(clashProblems.some((p) => p.code === "NAME" && p.message.includes("Enemy.g.cs")));
  assert.ok(clashProblems.some((p) => p.source === clashTable.id && p.path.includes("name") && p.code === "FIELD"));
  assert.ok(clashProblems.some((p) => p.source === clashTable.id && p.code === "REFERENCE"));
  assert.ok(clashProblems.some((p) => p.source === clashType.id && p.code === "ENUM"));
});

test("session checks Windows reserved names/extensions and allows single-file save after delete+recreate", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    assert.throws(() => s.create({ id: "x", path: "CON.yaml", data: {} }), /使用できない/);
    assert.throws(() => s.create({ id: "y", path: "notes.txt", data: {} }), /\.yaml/);
    const existing = project.snapshot.sources.find((src) => src.path === "announcements/announcement.yaml")!;
    s.remove([existing.path]);
    const replacement = { ...existing, id: "replacement-id", data: structuredClone(existing.data) };
    s.create(replacement);
    const files = s.files([replacement.id]);
    assert.equal(files.filter((f) => f.path === replacement.path).length, 1);
    assert.equal(files.find((f) => f.path === replacement.path)?.id, replacement.id);
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
test("TypeScript の検証はシリアライズ番号の上限と予約した生成名を確かめる", () => {
  const problems = (...texts: string[]) =>
    validate({
      config: defaultConfig(),
      folders: [],
      sources: texts.map((text, i) => parseSource(`file${i}.yaml`, text)),
    });
  const stats = (key: number) =>
    `kind: type\nname: Stats\ncustom: {fields: [{name: hp, type: int}, {name: label, type: string, key: ${key}}]}\n`;

  assert.deepEqual(problems(stats(65535)), []);
  const tooLarge = problems(stats(65536));
  assert.equal(tooLarge.length, 1, JSON.stringify(tooLarge));
  assert.equal(tooLarge[0].code, "KEY");
  assert.deepEqual(tooLarge[0].path, ["custom", "fields", 1, "key"]);
  assert.match(tooLarge[0].message, /0〜65535/);

  // MasterMemory 4 が作るクラスの名前は使えない。作らなくなったクラスの名前は使える。
  const reserved = problems(
    "kind: type\nname: mastermemoryTableFormatters\ncustom: {fields: []}\n",
  );
  assert.equal(reserved.length, 1, JSON.stringify(reserved));
  assert.equal(reserved[0].code, "NAME");
  assert.deepEqual(
    problems("kind: type\nname: MasterMemoryResolver\ncustom: {fields: []}\n"),
    [],
  );
  // マスター値の名前は、別のリストで確かめている。そちらも同じ。
  assert.deepEqual(
    problems(
      "kind: masterValue\ntable: MasterMemoryResolver\nkeyMode: number\nfields: []\nrecords: [{}]\n",
    ),
    [],
  );
});
test("項目の追加は上限を超える番号を振らない", async () => {
  const { project, root } = await sample();
  try {
    const s = new Session();
    s.load(project);
    // CombatStats の番号は 0 から 3。
    const custom = s.state.snapshot.sources.find(
      (f) => f.data?.name === "CombatStats",
    )!;
    assert.equal(s.addField(custom.id).key, 4);
    s.update(custom.id, ["custom", "fields", 4, "key"], 65535);
    // 最大の次は 65536 で上限を超えるので、空いているいちばん小さい番号を使う。
    assert.equal(s.addField(custom.id).key, 4);
    assert.equal(s.addField(custom.id).key, 5);
    assert.deepEqual(
      validate(s.state.snapshot).filter((p) => p.code === "KEY"),
      [],
    );
  } finally {
    await fs.rm(root, { recursive: true });
  }
});
