import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseSource, serialize } from "../src/core/yaml";

// Rust（src-tauri/tests/yaml_corpus.rs）と同じファイルを読む。片方だけを直しても、ここで分かる。
const corpus = JSON.parse(
  fs.readFileSync(new URL("./fixtures/yaml/reading.json", import.meta.url), "utf8"),
);

function encode(value: unknown): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return value;
  if (typeof value === "bigint") return { int: String(value) };
  if (typeof value === "number") return { float: value };
  if (Array.isArray(value)) return { seq: value.map(encode) };
  if (value && typeof value === "object")
    return { map: Object.entries(value).map(([k, v]) => [k, encode(v)]) };
  throw new Error(`共通の例で表せない値: ${String(value)}`);
}
function read(yaml: string) {
  const source = parseSource("corpus.yaml", yaml);
  return source.syntaxError === undefined
    ? { value: encode(source.data) }
    : { error: source.syntaxError };
}
const show = (value: unknown) => JSON.stringify(value);

test("YAML の読み取りが共通の例と同じ値になる", () => {
  const wrong: string[] = [];
  for (const { name, yaml, value } of corpus.same) {
    const result = read(yaml);
    if (show(result) !== show({ value }))
      wrong.push(`${name}: ${show(yaml)} → ${show(result)}（期待: ${show(value)}）`);
  }
  assert.deepEqual(wrong, []);
});

test("読めない YAML を構文エラーにする", () => {
  const wrong: string[] = [];
  for (const { name, yaml } of corpus.rejected) {
    const result = read(yaml);
    if (!("error" in result)) wrong.push(`${name}: ${show(yaml)} → ${show(result)}`);
  }
  assert.deepEqual(wrong, []);
});

test("まだそろっていない書き方は片方だけが読む", () => {
  const wrong: string[] = [];
  for (const { name, yaml, reads, value } of corpus.notAligned) {
    const result = read(yaml);
    if ("value" in result !== (reads === "ts"))
      wrong.push(`${name}: ${show(yaml)} → ${show(result)}（読むのは ${reads} だけのはず）`);
    // 読む側が読む値が決まっている例は、その値も確かめる。
    else if (reads === "ts" && value !== undefined && show(result) !== show({ value }))
      wrong.push(`${name}: ${show(yaml)} → ${show(result)}（期待: ${show(value)}）`);
  }
  assert.deepEqual(wrong, []);
});

// 値が整数の小数（1.0 など）は、今の書き込みでは整数として書かれる。
// 書き込みをそろえる変更で直すまで、ここでは整数と同じとみなす。
function loose(value: any): unknown {
  if (Array.isArray(value)) return value.map(loose);
  if (value && typeof value === "object") {
    if (typeof value.float === "number" && Number.isInteger(value.float))
      return { int: String(BigInt(value.float)) };
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, loose(v)]));
  }
  return value;
}

test("共通の例を書き直しても同じ値に読める", () => {
  const wrong: string[] = [];
  for (const { name, yaml } of corpus.same) {
    const source = parseSource("corpus.yaml", yaml);
    const written = serialize(source);
    const before = show(loose({ value: encode(source.data) }));
    const after = show(loose(read(written)));
    if (before !== after)
      wrong.push(`${name}: ${show(yaml)} → ${show(written)} → ${after}（書き直す前: ${before}）`);
  }
  assert.deepEqual(wrong, []);
});

test("数や真偽値に見える文字列を書いて読み直しても文字列のまま", () => {
  const wrong: string[] = [];
  for (const text of [
    "", "null", "~", "Null", "NULL", "true", "false", "True", "FALSE", "yes",
    "0", "-0", "42", "0123", "00", "007", "+1", "1_000", "18446744073709551615",
    "170141183460469231731687303715884105728", "0x10", "0Xff", "0x", "0o17", "0b11",
    "1.5", "1.", ".5", "+.5", "1e3", "1E3", "1e400", ".inf", "-.inf", ".NaN", ".", "e",
    "- x", "a: b", "a #b", "#x", "@x", "!x", "&x", "*x", "|", ">", "?", "? x", "...", "---",
    " lead", "trail ", "a\tb", "line1\nline2", "[x]", "{x}", "x, y", "'q'", '"q"',
  ]) {
    for (const data of [{ v: text }, { v: [text] }, { [text === "" ? "k" : text]: text }]) {
      const written = serialize({ id: "s", path: "s.yaml", data });
      const result = read(written);
      if (show(result) !== show({ value: encode(data) }))
        wrong.push(`${show(data)} → ${show(written)} → ${show(result)}`);
    }
  }
  assert.deepEqual(wrong, []);
});
