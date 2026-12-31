import { isMaster, masterUsages, rewriteRefs, sameKey } from "./master-values";
import {
  type LoadedProject,
  type Snapshot,
  type Source,
  type SavedFile,
  type Field,
  type Data,
  type SaveResult,
  uid,
  setIn,
  fieldsOf,
  isObject,
  tables,
  typeKind,
  defaultConfig,
} from "./types";
import { serialize, parseSource } from "./yaml";
import { maxFieldKey } from "./validation";
import { defaultValue, newRecord } from "./schema";
import { inheritIdentity } from "./identity";
import { mapRecords, mapTypedValue } from "./structure";
import {
  removeNamespaceFolders,
  renameNamespaceFolders,
} from "./namespaces";
export interface SessionState {
  project: LoadedProject | null;
  snapshot: Snapshot;
  revision: number;
  past: { snapshot: Snapshot; label: string }[];
  future: { snapshot: Snapshot; label: string }[];
  saved: Map<string, SavedFile>;
  savedConfig: string;
}
const empty: Snapshot = { sources: [], folders: [], config: defaultConfig() };
export class Session {
  state: SessionState = {
    project: null,
    snapshot: empty,
    revision: 0,
    past: [],
    future: [],
    saved: new Map(),
    savedConfig: "",
  };
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getState = () => this.state;
  private emit() {
    this.listeners.forEach((l) => l());
  }
  load(project: LoadedProject) {
    const saved = new Map(project.saved.map(file => [file.id, file]));
    // Native sends the original attachment bytes alongside the source baseline.
    // Decode here with the same YAML grammar as the browser, including multiline scripts.
    const snapshot = { ...project.snapshot, sources: project.snapshot.sources.map(source => {
      const view = saved.get(`display:${source.id}`);
      return source.display || !view || view.path !== `${source.path}.view`
        ? source : { ...source, display: parseSource(view.path, view.text, view.id) };
    }) };
    project = { ...project, snapshot };
    this.state = {
      project,
      snapshot: project.snapshot,
      revision: 0,
      past: [],
      future: [],
      saved,
      savedConfig: JSON.stringify(project.snapshot.config),
    };
    this.savedSources = new Map(project.snapshot.sources.map((s) => [s.id, s]));
    this.savedFolders = JSON.stringify(project.snapshot.folders);
    this.emit();
  }
  private savedSources = new Map<string, Source>();
  private savedFolders = "[]";
  private serialized = new WeakMap<
    Source,
    { base?: SavedFile; text: string }
  >();
  sourceText(source: Source) {
    const base = this.state.saved.get(source.id);
    const original = this.savedSources.get(source.id);
    if (
      base && original &&
      original.data === source.data &&
      original.raw === source.raw
    )
      return base.text;
    let cached = this.serialized.get(source);
    if (!cached || cached.base !== base) {
      cached = { base, text: serialize(source, base) };
      this.serialized.set(source, cached);
    }
    return cached.text;
  }
  dirtySource(source: Source) {
    const base = this.savedSources.get(source.id);
    return (
      !base ||
      base.path !== source.path ||
      base.data !== source.data ||
      base.raw !== source.raw ||
      base.display !== source.display
    );
  }
  discardSource(id: string) {
    const base = this.savedSources.get(id);
    const current = this.state.snapshot.sources.find(
      (source) => source.id === id,
    );
    if (current === base) return;
    if (
      base &&
      this.state.snapshot.sources.some(
        (s) => s.id !== id && s.path === base.path,
      )
    )
      throw new Error(
        `「${base.path}」は別のファイルが使用しています。名前や移動先を変更してから破棄してください。`,
      );
    // Undo of creation can remove a saved source while close confirmation is open.
    // Discard restores that baseline too; it must not leave a pending deletion.
    this.change("ファイルの変更を破棄", (snapshot) => ({
      ...snapshot,
      sources: base
        ? current
          ? snapshot.sources.map((source) => (source.id === id ? base : source))
          : [...snapshot.sources, base]
        : snapshot.sources.filter((source) => source.id !== id),
    }));
  }
  get dirty() {
    if (!this.state.project) return false;
    return (
      this.state.snapshot.sources.some((s) => this.dirtySource(s)) ||
      this.savedSources.size !== this.state.snapshot.sources.length ||
      JSON.stringify(this.state.snapshot.config) !== this.state.savedConfig ||
      JSON.stringify(this.state.snapshot.folders) !== this.savedFolders
    );
  }
  change(label: string, modify: (s: Snapshot) => Snapshot) {
    const snapshot = modify(this.state.snapshot);
    if (snapshot === this.state.snapshot) return;
    const previousSources = new Map(
      this.state.snapshot.sources.map((s) => [s.id, s]),
    );
    for (const source of snapshot.sources) {
      const previous = previousSources.get(source.id);
      if (
        previous &&
        source !== previous &&
        Array.isArray(source.data?.records) &&
        Array.isArray(previous.data?.records) &&
        source.data.records.length === previous.data.records.length
      )
        source.data.records.forEach((row: Data, i: number) =>
          inheritIdentity(previous.data.records[i], row),
        );
    }
    this.state = {
      ...this.state,
      snapshot,
      revision: this.state.revision + 1,
      past: [
        ...this.state.past.slice(-99),
        { snapshot: this.state.snapshot, label },
      ],
      future: [],
    };
    this.emit();
  }
  undo() {
    const entry = this.state.past.at(-1);
    if (!entry) return;
    this.state = {
      ...this.state,
      snapshot: entry.snapshot,
      revision: this.state.revision + 1,
      past: this.state.past.slice(0, -1),
      future: [
        ...this.state.future,
        { snapshot: this.state.snapshot, label: entry.label },
      ],
    };
    this.emit();
  }
  redo() {
    const entry = this.state.future.at(-1);
    if (!entry) return;
    this.state = {
      ...this.state,
      snapshot: entry.snapshot,
      revision: this.state.revision + 1,
      future: this.state.future.slice(0, -1),
      past: [
        ...this.state.past,
        { snapshot: this.state.snapshot, label: entry.label },
      ],
    };
    this.emit();
  }
  update(
    id: string,
    path: (string | number)[],
    value: Data,
    label = "値を編集",
  ) {
    this.change(label, (s) => ({
      ...s,
      sources: s.sources.map((f) =>
        f.id === id
          ? {
              ...f,
              data: setIn(f.data, path, value),
              raw: undefined,
              syntaxError: undefined,
            }
          : f,
      ),
    }));
  }
  raw(id: string, raw: string) {
    this.change("ソースを編集", (s) => ({
      ...s,
      sources: s.sources.map((f) =>
        f.id === id ? { ...parseSource(f.path, raw, id), display: f.display } : f,
      ),
    }));
  }
  display(id: string, display: Source, label = "表示設定を編集") {
    this.change(label, (s) => ({
      ...s, sources: s.sources.map((f) => f.id === id ? { ...f, display } : f),
    }));
  }
  add(
    kind: "masterValue" | "table" | "enum" | "flags" | "custom" | "valueObject" | "data",
    folder = "",
    table = "",
  ): string {
    const source = this.prepareSource(kind, folder, table);
    this.create(source);
    return source.id;
  }
  prepareSource(
    kind: "masterValue" | "table" | "enum" | "flags" | "custom" | "valueObject" | "data",
    folder = "",
    table = "",
  ): Source {
    const id = uid();
    let index = 1;
    const stem =
      kind === "masterValue" ? "MasterValues" : kind === "table" ? "new-table" : kind === "data" ? "new-data" : "NewType";
    const names = new Set(
      this.state.snapshot.sources.flatMap((f) => [
        f.data?.table,
        f.data?.name,
        f.path
          .split("/")
          .at(-1)
          ?.replace(/\.ya?ml$/, ""),
      ]),
    );
    const paths = [
      ...this.state.snapshot.folders,
      ...this.state.snapshot.sources.map((s) => s.path),
    ];
    const occupied = (name: string) => {
      const path = [folder, `${name}.yaml`].filter(Boolean).join("/");
      return paths.some((p) => p === path || p.startsWith(`${path}/`));
    };
    while (names.has(`${stem}${index}`) || occupied(`${stem}${index}`)) index++;
    const name = `${stem}${index}`;
    const data: any =
      kind === "masterValue" ? { kind, table: name, keyMode: "number", fields: [], records: [{}] } : kind === "table"
        ? {
            kind: "schema",
            table: name,
            fields: [{ key: 0, name: "id", type: "int" }],
            primaryKey: { fields: ["id"] },
            records: [],
          }
        : kind === "data"
          ? { kind: "data", table, records: [] }
          : {
              kind: "type",
              name,
              [kind]:
                kind === "custom"
                  ? { fields: [] }
                  : kind === "valueObject"
                    ? { underlying: "int" }
                    : {
                        underlying: kind === "flags" ? "uint" : "int",
                        members: [
                          {
                            name: kind === "flags" ? "None" : "NewMember",
                            value: 0,
                          },
                        ],
                      },
            };
    const path = [folder, `${name}.yaml`].filter(Boolean).join("/");
    return { id, path, data };
  }
  addFolder(parent = ""): string {
    const path = this.prepareFolder(parent);
    this.create(path);
    return path;
  }
  prepareFolder(parent = ""): string {
    let n = 1;
    const paths = new Set([
      ...this.state.snapshot.folders,
      ...this.state.snapshot.sources.map((s) => s.path),
    ]);
    for (const path of [...paths]) {
      const parts = path.split("/");
      parts.pop();
      while (parts.length) {
        paths.add(parts.join("/"));
        parts.pop();
      }
    }
    let path = "";
    do {
      path = [parent, `新しいフォルダ${n++}`].filter(Boolean).join("/");
    } while (paths.has(path));
    return path;
  }
  create(item: Source | string) {
    const path = typeof item === "string" ? item : item.path;
    this.checkDestination(path, typeof item !== "string");
    this.change(typeof item === "string" ? "フォルダを作成" : "新規作成", (s) =>
      typeof item === "string"
        ? { ...s, folders: [...s.folders, item] }
        : { ...s, sources: [...s.sources, item] },
    );
  }
  move(oldPath: string, newPath: string) {
    if (!newPath || newPath === oldPath || newPath.startsWith(`${oldPath}/`))
      return;
    this.checkDestination(newPath, this.state.snapshot.sources.some((s) => s.path === oldPath));
    const rename = (p: string) =>
      p === oldPath
        ? newPath
        : p.startsWith(`${oldPath}/`)
          ? newPath + p.slice(oldPath.length)
          : p;
    this.change("移動・名前変更", (s) => {
      const isFolder = !s.sources.some((f) => f.path === oldPath);
      const namespaces = isFolder
        ? renameNamespaceFolders(s.config.namespaces, oldPath, newPath)
        : s.config.namespaces;
      return {
        ...s,
        sources: s.sources.map((f) =>
          rename(f.path) === f.path ? f : { ...f, path: rename(f.path) },
        ),
        folders: s.folders.map(rename),
        config:
          namespaces === s.config.namespaces
            ? s.config
            : { ...s.config, namespaces },
      };
    });
  }
  private checkDestination(newPath: string, file: boolean) {
    if (
      newPath
        .split("/")
        .some((p) => !p || /[. ]$|[:<>"|?*\\\x00-\x1f]/.test(p) ||
          /^(con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))
    )
      throw new Error("名前に使用できない文字があります。");
    if (newPath.split("/").some((p) => p.startsWith(".")))
      throw new Error("dotで始まる名前は読込対象外のため使用できません。");
    if (file && !/\.ya?ml$/i.test(newPath))
      throw new Error("ファイルの拡張子は .yaml または .yml にしてください。");
    const s = this.state.snapshot;
    if (
      s.sources.some((f) => f.path === newPath) ||
      s.folders.includes(newPath) ||
      s.sources.some((f) => f.path.startsWith(`${newPath}/`)) ||
      s.folders.some((p) => p.startsWith(`${newPath}/`)) ||
      newPath.split("/").some((_, i, parts) =>
        s.sources.some((f) => f.path === parts.slice(0, i).join("/")),
      )
    )
      throw new Error("同名の項目が存在します。");
  }
  remove(paths: string[]) {
    this.change("削除", (s) => {
      const namespaces = removeNamespaceFolders(s.config.namespaces, paths);
      return {
        ...s,
        sources: s.sources.filter(
          (f) => !paths.some((p) => f.path === p || f.path.startsWith(`${p}/`)),
        ),
        folders: s.folders.filter(
          (f) => !paths.some((p) => f === p || f.startsWith(`${p}/`)),
        ),
        config:
          namespaces === s.config.namespaces
            ? s.config
            : { ...s.config, namespaces },
      };
    });
  }
  addField(id: string, copyIndex?: number): Field {
    const source = this.state.snapshot.sources.find((f) => f.id === id)!;
    const fields = fieldsOf(source);
    const template = copyIndex === undefined ? undefined : fields[copyIndex];
    const prefix = isMaster(source) ? "Value" : template ? `${template.name}Copy` : "field";
    let n = 1;
    while (fields.some((f) => f.name === `${prefix}${n}`)) n++;
    const name = `${prefix}${n}`;
    const usedKeys = new Set(
      fields.map((f) => Number(f.key ?? -1)).filter(Number.isFinite),
    );
    const firstKey = isMaster(source) ? 1 : 0;
    let key = Math.max(firstKey - 1, ...usedKeys) + 1;
    // 最大の次が上限を超えるときは、空いているいちばん小さい番号を使う。超えた番号は検証エラーになる。
    // 経緯: move-to-mastermemory-v4 / テスト: 項目の追加は上限を超える番号を振らない
    if (key > maxFieldKey) {
      let free = firstKey;
      while (free <= maxFieldKey && usedKeys.has(free)) free++;
      if (free <= maxFieldKey) key = free;
    }
    const field: Field = {
      ...template,
      key,
      name,
      type: template?.type ?? "string",
    };
    if (isMaster(source)) {
      let candidate = 1;
      const used = new Set(fields.map(f => String(f.valueKey)));
      for (const usage of masterUsages(this.state.snapshot, source.data.table)) used.add(String(usage.key));
      while (used.has(source.data.keyMode === "number" ? String(candidate) : `Value${candidate}`)) candidate++;
      field.valueKey = source.data.keyMode === "number" ? BigInt(candidate) : `Value${candidate}`;
    }
    const next = [...fields];
    next.splice(template ? copyIndex! + 1 : fields.length, 0, field);
    this.change(isMaster(source) ? (template ? "値を複製" : "値を追加") : template ? "項目を複製" : "項目を追加", (snapshot) => {
      const sources = mapRecords(
        snapshot,
        source,
        source.data.custom ? source.data.name : null,
        (record) =>
          Object.hasOwn(record, name)
            ? record
            : {
                ...record,
                [name]:
                  template && Object.hasOwn(record, template.name)
                    ? structuredClone(record[template.name])
                    : defaultValue(snapshot, field),
              },
      );
      return {
        ...snapshot,
        sources: sources.map((s) =>
          s.id === id
            ? {
                ...s,
                data: setIn(
                  s.data,
                  source.data.custom ? ["custom", "fields"] : ["fields"],
                  next,
                ),
              }
            : s,
        ),
      };
    });
    return field;
  }
  removeField(id: string, index: number) {
    const source = this.state.snapshot.sources.find((s) => s.id === id)!;
    const fields = fieldsOf(source);
    const name = fields[index]?.name;
    if (!name) return;
    this.change(isMaster(source) ? "値を削除" : "項目を削除", (snapshot) => {
      const sources = mapRecords(
        snapshot,
        source,
        source.data.custom ? source.data.name : null,
        (record) => {
          const next = { ...record };
          delete next[name];
          return next;
        },
      );
      return {
        ...snapshot,
        sources: sources.map((s) =>
          s.id === id
            ? {
                ...s,
                data: setIn(
                  s.data,
                  source.data.custom ? ["custom", "fields"] : ["fields"],
                  fields.filter((_, i) => i !== index),
                ),
              }
            : s,
        ),
      };
    });
  }
  renameMember(id: string, index: number, name: string) {
    const source = this.state.snapshot.sources.find((s) => s.id === id)!;
    const kind = typeKind(source)!;
    const target = source.data?.[kind]?.members?.[index];
    if (!target || typeof target !== "object") return;
    const old = target.name;
    this.change("候補名を変更", (snapshot) => {
      const sources = snapshot.sources.map((s) => {
        if (!Array.isArray(s.data?.records)) return s;
        const schema = isMaster(s) ? s : snapshot.sources.find(
          (f) => f.data?.kind === "schema" && f.data?.table === s.data.table,
        );
        if (!schema) return s;
        const records = s.data.records.map((record: Data) => {
          if (!record || typeof record !== "object") return record;
          let next = record;
          for (const field of fieldsOf(schema)) {
            const value = mapTypedValue(
              snapshot,
              field,
              record[field.name],
              source.data.name,
              (value) =>
                kind === "flags" && Array.isArray(value)
                  ? value.map((v) => (v === old ? name : v))
                  : value === old
                    ? name
                    : value,
            );
            if (value !== record[field.name])
              next = { ...next, [field.name]: value };
          }
          return next;
        });
        return records.some((r: Data, i: number) => r !== s.data.records[i])
          ? { ...s, data: { ...s.data, records } }
          : s;
      });
      return {
        ...snapshot,
        sources: sources.map((s) =>
          s.id === id
            ? {
                ...s,
                data: setIn(s.data, [kind, "members", index, "name"], name),
              }
            : s,
        ),
      };
    });
  }
  renameField(id: string, index: number, name: string) {
    const source = this.state.snapshot.sources.find((f) => f.id === id)!;
    const fields = fieldsOf(source);
    const old = fields[index]?.name;
    if (old === name) return;
    if (!old) {
      this.update(
        id,
        source.data?.custom
          ? ["custom", "fields", index, "name"]
          : ["fields", index, "name"],
        name,
        "項目名を修復",
      );
      return;
    }
    if (fields.some((f, i) => i !== index && f.name === name))
      throw new Error("同名の項目があります。");
    const isCustom = !!source.data?.custom;
    this.change("項目名を変更", (s) => {
      const sources = mapRecords(s, source, isCustom ? source.data.name : null, (record) => {
        if (!isObject(record) || !Object.hasOwn(record, old)) return record;
        const next = { ...record, [name]: record[old] };
        delete next[old];
        return next;
      });
      return { ...s, sources: sources.map((f) => {
        let data = f.data;
        if (f.id === id)
          data = setIn(
            data,
            isCustom
              ? ["custom", "fields", index, "name"]
              : ["fields", index, "name"],
            name,
          );
        if (!isCustom && (f.id === id || (!isMaster(source) && !isMaster(f) && f.data?.table === source.data.table))) {
          for (const key of ["primaryKey", "secondaryKeys", "references"])
            if (data[key]) {
              const updateKey = (k: any) => !isObject(k) ? k : ({
                ...k,
                fields: Array.isArray(k.fields)
                  ? k.fields.map((n: string) => (n === old ? name : n))
                  : k.fields,
              });
              data = {
                ...data,
                [key]: Array.isArray(data[key])
                  ? data[key].map(updateKey)
                  : updateKey(data[key]),
              };
            }
        }
        if (
          !isCustom &&
          Array.isArray(data?.references) &&
          data.references.some(
            (r: any) =>
              r?.target?.table === source.data.table &&
              Array.isArray(r.target.fields) &&
              r.target.fields.includes(old),
          )
        )
          data = {
            ...data,
            references: data.references.map((r: any) =>
              r?.target?.table === source.data.table
                ? {
                    ...r,
                    target: {
                      ...r.target,
                      fields: Array.isArray(r.target.fields)
                        ? r.target.fields.map((n: string) =>
                            n === old ? name : n,
                          )
                        : r.target.fields,
                    },
                  }
                : r,
            ),
          };
        return data === f.data ? f : { ...f, data };
      }) };
    });
  }
  renameMaster(id: string, name: string, index?: number, key?: Data) {
    const source = this.state.snapshot.sources.find(s => s.id === id)!;
    const oldName = source.data.table;
    const fields = fieldsOf(source);
    const previous = index === undefined ? undefined : fields[index].valueKey;
    const unambiguous = this.state.snapshot.sources.filter(s => isMaster(s) && s.data.table === oldName).length === 1
      && (index === undefined || fields.filter(f => sameKey(f.valueKey, previous)).length === 1);
    // Keep the original binding until a referenced key/definition has a unique replacement.
    // Unreferenced duplicates remain editable and are reported by validation.
    if (
      index !== undefined &&
      unambiguous &&
      !sameKey(previous, key) &&
      fields.some((f, i) => i !== index && sameKey(f.valueKey, key)) &&
      masterUsages(this.state.snapshot, oldName).some((u) => sameKey(u.key, previous))
    ) {
      throw new Error(
        `参照中のキー「${String(previous)}」は既存のキー「${String(key)}」と重複するため変更できません。別のキーを指定してください。`,
      );
    }
    if (
      index === undefined &&
      unambiguous &&
      name !== oldName &&
      this.state.snapshot.sources.some(
        (s) => s.id !== id && isMaster(s) && s.data.table === name,
      ) &&
      masterUsages(this.state.snapshot, oldName).length > 0
    ) {
      throw new Error(
        `参照中のマスター値「${oldName}」は既存の定義名「${name}」と重複するため変更できません。別の名前を指定してください。`,
      );
    }
    this.change("マスター値を変更", snapshot => ({
      ...snapshot,
      sources: snapshot.sources.map(s => {
        if (s.id === id) {
          const path = index === undefined ? ["table"] : ["fields", index, "valueKey"];
          let data = setIn(s.data, path, index === undefined ? name : key);
          if (index !== undefined && typeof previous === "string" && /^Value\d+$/.test(previous)
              && fields[index].name === previous && typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
              && !fields.some(f => f.name === key) && isObject(data.records?.[0])
              && Object.hasOwn(data.records[0], previous) && !Object.hasOwn(data.records[0], key)) {
            data = setIn(data, ["fields", index, "name"], key);
            const row = { ...data.records[0], [key]: data.records[0][previous] };
            delete row[previous];
            data = setIn(data, ["records", 0], row);
          }
          return { ...s, raw: undefined, data };
        }
        if (!unambiguous) return s;
        return rewriteRefs(s, ref => ref?.definition === oldName && (index === undefined || sameKey(ref.key, previous))
          ? { ...ref, definition: name, key: index === undefined ? ref.key : key } : ref);
      })
    }));
  }
  renameDeclaration(id: string, name: string) {
    const source = this.state.snapshot.sources.find((f) => f.id === id)!;
    if (isMaster(source)) return this.renameMaster(id, name);
    const key = source.data?.kind === "type" ? "name" : "table";
    const old = source.data?.[key];
    if (!source.data || source.syntaxError)
      throw new Error("ソースの形式を先に修正してください。");
    const unique = typeof old === "string" && this.state.snapshot.sources.filter(
      (s) => s.data?.kind === source.data.kind && s.data[key] === old,
    ).length === 1;
    this.change("定義名を変更", (s) => ({
      ...s,
      sources: s.sources.map((f) => {
        let data = f.data;
        if (
          key === "table" &&
          (f.id === id || (unique && source.data.kind === "schema" && data?.kind === "data" && data.table === old))
        )
          data = { ...data, table: name };
        if (key === "name") {
          if (f.id === id) data = { ...data, name };
          const fields = fieldsOf(f);
          if (unique && fields.some((f) => f.type === old))
            data = setIn(
              data,
              data.custom ? ["custom", "fields"] : ["fields"],
              fields.map((f) => (f.type === old ? { ...f, type: name } : f)),
            );
        }
        if (
          key === "table" &&
          unique && source.data.kind === "schema" &&
          Array.isArray(data?.references) &&
          data.references.some((r: any) => r?.target?.table === old)
        )
          data = {
            ...data,
            references: data.references.map((r: any) =>
              typeof old === "string" && r?.target?.table === old
                ? { ...r, target: { ...r.target, table: name } }
                : r,
            ),
          };
        return data === f.data ? f : { ...f, data };
      }),
    }));
  }
  addRow(schemaId: string, destinationId: string, template?: Data) {
    const table = tables(this.state.snapshot).find(
      (t) => t.source.id === schemaId,
    )!;
    const target = this.state.snapshot.sources.find(
      (s) => s.id === destinationId,
    )!;
    const record = newRecord(this.state.snapshot, table, template);
    this.update(
      destinationId,
      ["records"],
      [
        ...(Array.isArray(target.data.records) ? target.data.records : []),
        record,
      ],
      "レコードを追加",
    );
    return record;
  }
  files(ids?: string[]) {
    const changed = this.state.snapshot.sources
      .filter((s) => !ids || ids.includes(s.id))
      .flatMap((s) => {
        const base = this.savedSources.get(s.id);
        const files = [{ id: s.id, path: s.path, text: this.sourceText(s) }];
        if (s.display) {
          const id = `display:${s.id}`;
          const saved = this.state.saved.get(id);
          files.push({ id, path: `${s.path}.view`, text:
            saved && base?.display === s.display ? saved.text : serialize(s.display, saved) });
        }
        return files;
      });
    if (!ids) return changed;
    const result = new Map(this.state.saved);
    ids.forEach((id) => { result.delete(id); result.delete(`display:${id}`); });
    // The replacement owns the deleted file's path, including its old sidecar.
    // A moved but still live file must instead participate in Save All.
    const live = new Set(this.state.snapshot.sources.map((s) => s.id));
    const paths = new Set(changed.map((f) => f.path));
    for (const [id, base] of this.savedSources) {
      if (!live.has(id) && paths.has(base.path)) {
        result.delete(id);
        result.delete(`display:${id}`);
      }
    }
    changed.forEach((file) => result.set(file.id, file));
    return [...result.values()];
  }
  saveFolders(captured: Snapshot, ids?: string[]) {
    if (!ids) return captured.folders;
    const folders = new Set<string>(JSON.parse(this.savedFolders));
    for (const source of captured.sources.filter((s) => ids.includes(s.id))) {
      const parts = source.path.split("/").slice(0, -1);
      parts.forEach((_, i) => {
        const parent = parts.slice(0, i + 1).join("/");
        // File parents are created by the writer. Only acknowledge explicit
        // folder drafts here, so an implicit parent cannot leave a phantom edit.
        if (captured.folders.includes(parent)) folders.add(parent);
      });
    }
    return [...folders];
  }
  saveConfig(captured: Snapshot, ids?: string[]) {
    return ids ? JSON.parse(this.state.savedConfig) : captured.config;
  }
  acceptSave(result: SaveResult, captured: Snapshot, ids?: string[]) {
    // Saved bases are independent from history; a save must not invalidate Undo or overwrite edits made during I/O.
    const sources = ids
      ? new Map(this.savedSources)
      : new Map<string, Source>();
    if (ids) {
      const savedIds = new Set(result.files.map((file) => file.id));
      for (const id of sources.keys()) if (!savedIds.has(id)) sources.delete(id);
    }
    captured.sources
      .filter((s) => !ids || ids.includes(s.id))
      .forEach((s) => sources.set(s.id, s));
    this.savedSources = sources;
    this.savedFolders = JSON.stringify(this.saveFolders(captured, ids));
    this.state = {
      ...this.state,
      saved: new Map(result.files.map((f) => [f.id, f])),
      savedConfig: JSON.stringify(this.saveConfig(captured, ids)),
    };
    this.emit();
  }
}
export const session = new Session();
