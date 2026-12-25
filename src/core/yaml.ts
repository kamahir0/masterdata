import {
  parseDocument,
  Document,
  Scalar,
  isMap,
  isSeq,
  isScalar,
  visit,
} from "yaml";
import { type Source, type SavedFile, uid, isObject } from "./types";

const i128Min = -(2n ** 127n);
const i128Max = 2n ** 127n - 1n;
// 引用符のないスカラーの型を決める。Rust の parse_plain_scalar と同じ規則で、
// 例は tests/fixtures/yaml/reading.json にある。片方だけを変えない。
export function resolvePlain(text: string): null | boolean | bigint | number | string {
  if (text === "" || text === "null" || text === "~") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  const integer = /^0[xX][0-9a-fA-F]+$/.test(text)
    ? BigInt(`0x${text.slice(2)}`)
    : /^-?(0|[1-9][0-9]*)$/.test(text)
      ? BigInt(text)
      : undefined;
  if (integer !== undefined && integer >= i128Min && integer <= i128Max)
    return integer;
  if (integer === undefined && /^[-+]?[0-9.eE+-]+$/.test(text) && /[.eE]/.test(text)) {
    const float = Number(text);
    if (Number.isFinite(float)) return float;
  }
  return text;
}

// 引用符のない値やキーの前後の空白。Rust 側は、LF と組になっていない CR も空白として落とす。
// ライブラリは CR を値の一部として残すので、CR が2つ続く改行のファイルで値が食い違う。
const trimPlain = (text: string) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

// キーは、書かれたとおりの文字列として読む。ライブラリの値（1.0 なら 1、True なら true）は使わない。
const keyName = (key: Scalar) =>
  key.type === Scalar.PLAIN ? trimPlain(key.source ?? "") : String(key.value);

// 元の文字列が source の、引用符のないスカラーを作る。
function plainScalar(source: string, value: unknown) {
  const node = new Scalar(value);
  node.type = Scalar.PLAIN;
  node.source = source;
  return node;
}

// {a:1} や {a:"x"} の、コロンの後ろを値として読む。引用符が閉じていないなど、
// 1つの値として読めないものは undefined。
function flowValue(text: string) {
  if (!/^["']/.test(text)) return plainScalar(text, resolvePlain(trimPlain(text)));
  if (!/^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')$/.test(text)) return undefined;
  const quoted = parseDocument(text);
  const node = quoted.contents;
  return quoted.errors.length === 0 && isScalar(node) && node.type !== Scalar.PLAIN
    ? node
    : undefined;
}

// ライブラリがこのスカラーを書き直しても、元と同じ文字列になるか。
const scratch = new Document();
function writtenAsIs(node: Scalar) {
  scratch.contents = node as any;
  return scratch.toString({ lineWidth: 0 }).trimEnd() === trimPlain(node.source ?? "");
}

// doc.toJS() の代わり。キーの名前だけが違う。
function toData(node: unknown): any {
  if (isMap(node)) {
    const result = {};
    // __proto__ という名前のキーも、ふつうのキーとして持つ。
    for (const pair of node.items)
      Object.defineProperty(result, keyName(pair.key as Scalar), {
        value: toData(pair.value),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    return result;
  }
  if (isSeq(node)) return node.items.map(toData);
  return isScalar(node) ? node.value : null;
}

// yaml ライブラリは YAML 1.2 の規則で読むので、そのままでは Rust 側（Desktop・CLI・Build）と
// 値が食い違う（True を真偽値、0123 を整数、キーの 1.0 を 1 と読むなど）。
// 引用符のないスカラーを元の文字列から読み直し、Rust 側が読めない書き方は構文エラーにする。
// 経緯: align-yaml-reading / テスト: YAML の読み取りが共通の例と同じ値になる
function readDocument(input: string) {
  // ライブラリは、BOM の後に配列が続く文書を読めない。BOM は内容に含めない。
  // CR がいくつ続いていても、LF の前なら1つの改行として読む（Rust 側と同じ）。
  const doc = parseDocument(input.replace(/^\ufeff+/, "").replace(/\r+\n/g, "\n"), {
    intAsBigInt: true,
    keepSourceTokens: true,
    uniqueKeys: false,
  });
  const problems = doc.errors.map((e) => e.message);
  if (doc.directives?.yaml.explicit)
    problems.push("%YAML の指定はサポートしていません。");
  const unsupported = (node: any) => {
    if (node.tag)
      problems.push(
        "YAMLのタグ（!）はサポートしていません。文字列は引用符で囲んでください。",
      );
    if (node.anchor)
      problems.push("YAMLのアンカー・エイリアスはサポートしていません。");
  };
  visit(doc, {
    Alias() {
      problems.push("YAMLのアンカー・エイリアスはサポートしていません。");
    },
    Map(_, map) {
      unsupported(map);
      const seen = new Set<string>();
      for (const pair of map.items) {
        let key: any = pair.key;
        // かっこの中の「?」は、行の先頭の印として残る。
        const token = (pair as any).srcToken;
        if (
          token?.explicitKey ||
          token?.start?.some((t: any) => t.type === "explicit-key-ind")
        )
          problems.push("「?」で始めるキーの書き方はサポートしていません。");
        if (!isScalar(key)) {
          problems.push("キーに配列やマップは使えません。");
          continue;
        }
        let name = keyName(key);
        // かっこの中の {a:1} を、ライブラリは「a:1」という値のないキーと読み、Rust 側は a と 1 に分ける。
        // Rust 側と同じに分けられる形（値が記号で始まらない）は、同じに分けて読む。
        // 構文エラーにすると、Desktop の保存がファイル全体を値から書き直し、コメントが消える。
        // ほかの値のないキーは Rust 側も読まないので、どちらの値にも読まずに止める。
        // 経緯: align-yaml-reading / テスト: YAML の読み取りが共通の例と同じ値になる
        if (map.flow && pair.value === null) {
          const split =
            key.type === Scalar.PLAIN
              ? /^([^:\n]*):([^\s&*!|>%@`:,?#][^\n]*)$/.exec(name)
              : null;
          const value =
            split && trimPlain(split[1]) !== "" ? flowValue(split[2]) : undefined;
          if (split && value) {
            name = trimPlain(split[1]);
            key = pair.key = plainScalar(name, name);
            pair.value = value;
          } else
            problems.push(
              `かっこの中のキー「${name}」に値がありません。コロンの後には空白を入れてください。`,
            );
        }
        // {a:"x: y"} を、ライブラリは「a:"x」というキーと「y"」という値に読み、Rust 側は a と「x: y」に読む。
        else if (map.flow && key.type === Scalar.PLAIN && /:["']/.test(name))
          problems.push(
            `かっこの中のキー「${name}」を読めません。コロンの後には空白を入れてください。`,
          );
        // ライブラリは、キーを自分の読んだ値から書き直す（007 は 7、0x1F は 0x1f になる）。
        // 名前が変わってしまうキーだけ文字列にして、保存で引用符つきの同じ名前になるようにする。
        // 全部を文字列にすると、1 や True のようなキーにまで引用符が付く。
        // 経緯: align-yaml-reading / テスト: 共通の例を書き直しても同じ値に読める
        if (key.type === Scalar.PLAIN && String(key.value) !== name && !writtenAsIs(key))
          key.value = name;
        if (name === "" && key.type === Scalar.PLAIN)
          problems.push("キー名が空です。");
        if (seen.has(name)) problems.push(`キー「${name}」が重複しています。`);
        seen.add(name);
      }
    },
    Seq(_, seq) {
      unsupported(seq);
    },
    Scalar(position, node) {
      unsupported(node);
      if (position !== "key" && node.type === Scalar.PLAIN && typeof node.source === "string")
        node.value = resolvePlain(trimPlain(node.source));
    },
  });
  return { doc, problems };
}

export function parseSource(path: string, input: string, id = uid()): Source {
  const { doc, problems } = readDocument(input);
  try {
    if (problems.length) throw new Error(problems.join("\n"));
    return {
      id,
      path,
      data: toData(doc.contents),
      formatText: input,
    };
  } catch (error) {
    return { id, path, data: null, raw: input, syntaxError: String(error) };
  }
}
// Reserve unique matches first, just as in the native YAML writer.
function sequenceMatches(old: unknown[], next: unknown[]) {
  const matches = new Array<number | undefined>(next.length).fill(undefined);
  const used = new Set<number>();
  for (const key of ["id", null, "name"]) {
    const index = (items: unknown[]) => {
      const result = new Map<string, number | undefined>();
      items.forEach((item: any, i) => {
        const value = key === null ? item : item?.[key];
        if (key && !["bigint", "number", "string"].includes(typeof value))
          return;
        const signature = JSON.stringify(value, (_, v) =>
          typeof v === "bigint" || Number.isSafeInteger(v)
            ? { $integer: String(v) }
            : v,
        );
        result.set(signature, result.has(signature) ? undefined : i);
      });
      return result;
    };
    const previous = index(old);
    for (const [signature, j] of index(next)) {
      const i = previous.get(signature);
      if (
        i !== undefined &&
        j !== undefined &&
        !used.has(i) &&
        matches[j] === undefined
      ) {
        matches[j] = i;
        used.add(i);
      }
    }
    if (used.size === next.length) break;
  }
  if (old.length === next.length)
    matches.forEach((_, i) => {
      if (!used.has(i)) matches[i] ??= i;
    });
  return matches;
}

export function serialize(source: Source, saved?: SavedFile): string {
  if (source.raw !== undefined) return source.raw;
  const original = source.formatText ?? saved?.text;
  // 読むときと同じ読み直しをしてから書く。ライブラリの読み方のまま書くと、
  // 007 のようなキーが 7 に変わる。
  // 経緯: align-yaml-reading / テスト: 共通の例を書き直しても同じ値に読める
  const parsed = original === undefined ? undefined : readDocument(original);
  const doc = parsed && !parsed.problems.length ? parsed.doc : new Document();
  // YAML is patched at the persistence boundary; ordinary input never reparses or serializes a file.
  // Keep AST nodes for comments and quoting, not for historical flow/block choices.
  // Every edited document uses the same block layout, including newly appended entries.
  function sync(node: any, next: any): any {
    if (isMap(node) && isObject(next)) {
      const retained = new Set<string>();
      node.items = node.items.filter((pair) => {
        // intAsBigInt may leave a numeric Scalar key in the AST. Patch
        // the pair itself so a second string key is never appended.
        const key = keyName(pair.key as Scalar);
        if (!Object.hasOwn(next, key) || retained.has(key)) return false;
        retained.add(key);
        pair.value = sync(pair.value, next[key]);
        return true;
      });
      for (const [key, value] of Object.entries(next)) {
        if (!retained.has(key)) node.set(key, doc.createNode(value));
      }
      return node;
    }
    if (isSeq(node) && Array.isArray(next)) {
      const old = node.items.map(toData);
      const matches = sequenceMatches(old, next);
      node.items = next.map((value, i) => {
        const index = matches[i];
        return index === undefined
          ? doc.createNode(value)
          : sync(node.items[index], value);
      });
      return node;
    }
    if (isScalar(node) && (next === null || typeof next !== "object")) {
      if (node.value !== next) {
        node.value = next;
        node.source = undefined;
      }
      return node;
    }
    return doc.createNode(next);
  }
  doc.contents = sync(doc.contents, source.data) as any;
  visit(doc, (_, node) => {
    if (
      isScalar(node) &&
      (!node.type || node.type === Scalar.PLAIN) &&
      typeof node.value === "string" &&
      (/^0[xob]/i.test(node.value) || /[^\S \r\n]/u.test(node.value))
    )
      node.type = Scalar.QUOTE_DOUBLE;
    if (isMap(node) || isSeq(node)) node.flow = node.items.length === 0;
  });
  const output = doc.toString({ lineWidth: 0 });
  return original?.includes("\r\n") ? output.replace(/\r?\n/g, "\r\n") : output;
}
