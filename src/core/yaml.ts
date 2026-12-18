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
export function parseSource(path: string, input: string, id = uid()): Source {
  const doc = parseDocument(input, {
    intAsBigInt: true,
    keepSourceTokens: true,
    uniqueKeys: true,
  });
  try {
    if (doc.errors.length)
      throw new Error(doc.errors.map((e) => e.message).join("\n"));
    return {
      id,
      path,
      data: doc.toJS({ maxAliasCount: 0 }),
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
  const parsed =
    original === undefined
      ? undefined
      : parseDocument(original, {
          intAsBigInt: true,
          keepSourceTokens: true,
        });
  const doc = parsed && !parsed.errors.length ? parsed : new Document();
  // YAML is patched at the persistence boundary; ordinary input never reparses or serializes a file.
  // Keep AST nodes for comments and quoting, not for historical flow/block choices.
  // Every edited document uses the same block layout, including newly appended entries.
  function sync(node: any, next: any): any {
    if (isMap(node) && isObject(next)) {
      const retained = new Set<string>();
      node.items = node.items.filter((pair) => {
        // intAsBigInt may leave a numeric Scalar key in the AST. Patch
        // the pair itself so a second string key is never appended.
        const key = String((pair.key as Scalar)?.value);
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
      const old = node.items.map((item: any) => item?.toJS(doc));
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
