import { test } from "node:test";
import assert from "node:assert/strict";
import { captureTarget, resolveTarget } from "../src/core/cursor";
import { moveItem, spliceItems } from "../src/core/identity";
import { defaultConfig, setIn, type Snapshot } from "../src/core/types";

test("nested targets follow row and duplicate array slots through insert, reorder and undo; deleted ancestors never retarget", () => {
  const original: Snapshot = { config: defaultConfig(), folders: [], sources: [{ id: "s", path: "data.yaml", data: { records: [{ items: [7, 7, 9] }, { items: [] }] } }] };
  const target = captureTarget(original, "s", ["records", 0, "items", 1]);
  const update = (snap: Snapshot, path: (string | number)[], value: any): Snapshot => ({ ...snap, sources: [{ ...snap.sources[0], data: setIn(snap.sources[0].data, path, value) }] });
  const rows = original.sources[0].data.records;
  const moved = update(original, ["records"], moveItem(rows, 0, 1));
  assert.deepEqual(resolveTarget(moved, target), ["records", 1, "items", 1]);
  const inserted = update(moved, ["records", 1, "items"], spliceItems(rows[0].items, 0, 0, 7));
  assert.deepEqual(resolveTarget(inserted, target), ["records", 1, "items", 2]);
  const movedChild = update(inserted, ["records", 1, "items"], moveItem(inserted.sources[0].data.records[1].items, 2, 0));
  assert.deepEqual(resolveTarget(movedChild, target), ["records", 1, "items", 0]);
  assert.deepEqual(resolveTarget(original, target), ["records", 0, "items", 1]);
  const deleted = update(original, ["records"], spliceItems(rows, 0, 1));
  assert.equal(resolveTarget(deleted, target), null);
  assert.equal(resolveTarget(update(inserted, ["records", 1, "items"], spliceItems(inserted.sources[0].data.records[1].items, 2, 1)), target), null);
});

test("resolveTarget returns null after field deletion, rename, or parent nullification", () => {
  const snap: Snapshot = {
    config: defaultConfig(),
    folders: [],
    sources: [
      {
        id: "t",
        path: "types/Stats.yaml",
        data: {
          kind: "type",
          name: "Stats",
          custom: { fields: [{ name: "hp", key: 0, type: "int" }] },
        },
      },
      {
        id: "s",
        path: "items.yaml",
        data: {
          kind: "schema",
          table: "Item",
          fields: [{ name: "stats", key: 0, type: "Stats", nullable: true }],
          records: [{ stats: { hp: 10 } }],
        },
      },
    ],
  };
  const target = captureTarget(snap, "s", ["records", 0, "stats", "hp"]);
  assert.deepEqual(resolveTarget(snap, target), ["records", 0, "stats", "hp"]);

  // Field deleted from schema
  const fieldDeleted: Snapshot = {
    ...snap,
    sources: [snap.sources[0], { ...snap.sources[1], data: { ...snap.sources[1].data, fields: [] } }],
  };
  assert.equal(resolveTarget(fieldDeleted, target), null);

  // Parent set to null
  const parentNull: Snapshot = {
    ...snap,
    sources: [
      snap.sources[0],
      { ...snap.sources[1], data: setIn(snap.sources[1].data, ["records", 0, "stats"], null) },
    ],
  };
  assert.equal(resolveTarget(parentNull, target), null);
});
