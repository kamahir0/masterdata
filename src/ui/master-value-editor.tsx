import {
  Button,
  Dropdown,
  Empty,
  Input,
  Popover,
  Select,
  Table,
  Tooltip,
  type InputRef,
} from "antd";
import {
  CopyOutlined,
  LinkOutlined,
  LockOutlined,
  HolderOutlined,
  MoreOutlined,
  PlusOutlined,
  SearchOutlined,
  DeleteOutlined,
  UpOutlined,
  DownOutlined,
  ExportOutlined,
} from "@ant-design/icons";
import {
  useEffect,
  useMemo,
  useRef,
  useLayoutEffect,
  useState,
  type RefObject,
  type ComponentProps,
} from "react";
import {
  fieldsOf,
  list,
  tables,
  text,
  type Field,
  type Problem,
  type Snapshot,
  type Source,
} from "../core/types";
import { identity, moveItem } from "../core/identity";
import { session } from "../core/session";
import { defaultValue } from "../core/schema";
import {
  isMasterRef,
  masterItems,
  masterUsages,
  sameKey,
} from "../core/master-values";
import { Entry, parseInput, TypeSelect, ValueControl } from "./inputs";
import { ModifierButtons } from "./fields";
import { useEditing } from "./editing";
import { usePointerSort } from "./sortable";
import type { Cursor } from "./nested";

export function recordOptions(
  snapshot: Snapshot,
  source: Source,
  field: Field,
) {
  const ref = list(source.data.references).find(
    (r) =>
      r?.fields?.length === 1 &&
      r.fields[0] === field.name &&
      r.target?.fields?.length === 1,
  );
  const target =
    ref && tables(snapshot).find((t) => t.name === ref.target.table);
  return target?.sources.flatMap((s: Source) =>
    list(s.data.records).map((row, index) => {
      const actual = row?.[ref.target.fields[0]];
      const displayName = text(row?.name ?? row?.title ?? "");
      return {
        actual,
        displayName,
        label: `${text(actual)} ${displayName}`,
        value: `${s.id}:${index}`,
        source: s.id,
        index,
      };
    }),
  );
}

type MasterColumn = "key" | "name" | "type" | "value";

function problemCell(fields: Field[], path: Problem["path"]) {
  if (path[0] === "records" && path[1] === 0)
    return {
      index: fields.findIndex((f) => f.name === path[2]),
      column: "value" as const,
    };
  if (path[0] === "fields" && typeof path[1] === "number") {
    const column: MasterColumn =
      path[2] === "name" ? "name" : path[2] === "type" ? "type" : "key";
    return { index: path[1], column };
  }
}

export function MasterValueEditor({
  source,
  snapshot,
  onOpen,
  navigate,
  problems,
  jump,
  findRef,
}: {
  source: Source;
  snapshot: Snapshot;
  navigate: (id: string, row?: number, field?: string) => void;
  onOpen: (cursor: Cursor) => void;
  problems: Problem[];
  jump?: Pick<Problem, "source" | "path"> & { nonce: number };
  findRef: RefObject<InputRef | null>;
}) {
  const fields = fieldsOf(source);
  const numeric = source.data.keyMode === "number";
  const referenced = useMemo(
    () => masterUsages(snapshot, source.data.table).length > 0,
    [snapshot, source.data.table],
  );
  const locked = !!fields.length || referenced;
  const scroller = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<{ id: string; column: MasterColumn }>();
  const handled = useRef<typeof jump>(undefined);
  const needle = query.trim().toLowerCase();
  const visible = fields
    .map((field, index) => ({ field, index }))
    .filter(({ field }) =>
      [
        field.valueKey,
        field.name,
        field.type,
        source.data.records?.[0]?.[field.name],
      ].some((value) => text(value).toLowerCase().includes(needle)),
    );
  const issues = new Map<string, string[]>();
  for (const issue of problems) {
    if (issue.source !== source.id) continue;
    const cell = problemCell(fields, issue.path);
    if (!cell) continue;
    const key = cell.index + ":" + cell.column;
    issues.set(key, [...(issues.get(key) ?? []), issue.message]);
  }

  useLayoutEffect(() => {
    if (!jump || jump === handled.current || jump.source !== source.id) return;
    handled.current = jump;
    const cell = problemCell(fields, jump.path);
    if (cell && fields[cell.index]) {
      setQuery("");
      setTarget({ id: identity(fields[cell.index]), column: cell.column });
    }
  }, [jump, source.id, fields]);

  useLayoutEffect(() => {
    if (!target) return;
    const cell = scroller.current?.querySelector<HTMLElement>(
      `[data-sort-key="${CSS.escape(target.id)}"] [data-column="${target.column}"]`,
    );
    if (cell) {
      cell.scrollIntoView({ block: "nearest" });
      const control = cell.querySelector<HTMLElement>(
        "input:not([disabled]), button:not([disabled])",
      );
      control?.focus();
      if (control instanceof HTMLInputElement) control.select();
    }
    setTarget(undefined);
  }, [target]);

  const editing = useEditing(scroller, fields.map(identity), {
    context: source.id,
  });
  const move = (from: number, to: number) => {
    if (from >= 0 && to >= 0 && from !== to)
      editing.run(() =>
        session.update(source.id, ["fields"], moveItem(fields, from, to)),
      );
  };
  usePointerSort(scroller, (_, from, to) =>
    move(
      fields.findIndex((f) => identity(f) === from),
      fields.findIndex((f) => identity(f) === to),
    ),
  );

  const add = (copyIndex?: number) => {
    setQuery("");
    editing.run(() => {
      const created = session.addField(source.id, copyIndex);
      const id = identity(created);
      setTarget({ id, column: "key" });
      return { focus: id };
    });
  };
  const remove = (index: number) => {
    const removed = fields[index];
    if (!removed) return;
    const neighbor = fields[index + 1] ?? fields[index - 1];
    editing.run(
      () => {
        session.removeField(source.id, index);
        if (neighbor) setTarget({ id: identity(neighbor), column: "key" });
      },
      [identity(removed)],
    );
  };

  function cellProps(index: number, column: MasterColumn) {
    const messages = issues.get(index + ":" + column);
    return {
      "data-column": column,
      tabIndex: -1,
      "aria-invalid": !!messages,
      className: messages ? "master-cell-error" : undefined,
      title: messages?.join("\n"),
    };
  }
  return (
    <div className="editor-scroll master-values-editor" ref={scroller}>
      <div className="master-values-frame">
        <div className="master-values-bar">
          <div className="master-values-bar-left">
            <Tooltip
              title={
                locked
                  ? "値または参照元がある間は、キー方式を変更できません。"
                  : undefined
              }
            >
              <div className="master-key-mode">
                <span className="master-key-mode-label">
                  {locked && <LockOutlined aria-hidden />}
                  キー方式
                </span>
                <Select
                  aria-label="キー方式"
                  value={source.data.keyMode}
                  disabled={locked}
                  options={[
                    { value: "number", label: "数値" },
                    { value: "string", label: "文字列" },
                  ]}
                  onChange={(v) => session.update(source.id, ["keyMode"], v)}
                />
              </div>
            </Tooltip>
            <span className="master-values-count">
              {needle
                ? `${visible.length} / ${fields.length} 件`
                : `${fields.length} 件`}
            </span>
          </div>
          <Input
            className="table-search"
            aria-label="値を検索"
            placeholder="この定義を検索"
            prefix={<SearchOutlined />}
            allowClear
            ref={findRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div
          className="definition-table master-list"
          data-motion-layout="definition-frame"
          data-motion-size="height"
          onKeyDownCapture={(e) => {
            if (e.nativeEvent.isComposing) return;
            const el = e.target as HTMLElement;
            const cell = el.closest<HTMLTableCellElement>("td[data-column]");
            if (!cell) return;
            if (e.key === "Enter" && el.matches("input.entry")) {
              e.preventDefault();
              e.stopPropagation();
              cell.focus();
              return;
            }
            if (el !== cell) return;
            const row = cell.parentElement as HTMLTableRowElement;
            let next: Element | null | undefined;
            switch (e.key) {
              case "ArrowDown":
                next = row.nextElementSibling?.children[cell.cellIndex];
                break;
              case "ArrowUp":
                next = row.previousElementSibling?.children[cell.cellIndex];
                break;
              case "ArrowRight":
                next = cell.nextElementSibling;
                break;
              case "ArrowLeft":
                next = cell.previousElementSibling;
                break;
              case "Enter":
              case "F2":
                next = cell.querySelector("input, button");
                break;
              default:
                return;
            }
            e.preventDefault();
            if (next instanceof HTMLElement) next.focus();
          }}
        >
          <Table<{ field: Field; index: number }>
            size="small"
            pagination={false}
            rowKey={({ field }) => identity(field)}
            dataSource={visible}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    needle ? "一致する値はありません" : "最初の値を追加しましょう"
                  }
                />
              ),
            }}
            onRow={({ field, index }) =>
              ({
                "data-sort-group": "master-values",
                "data-sort-key": identity(field),
                "data-sort-anchor": "",
                "data-sort-order": index,
              }) as any
            }
            columns={[
              {
                title: "",
                width: 38,
                render: () => (
                  <span
                    className="drag-handle"
                    data-sort-handle="master-values"
                    aria-disabled={!!needle}
                    aria-label="値を移動"
                  >
                    <HolderOutlined />
                  </span>
                ),
              },
              {
                title: "キー",
                width: 100,
                onCell: ({ index }) => cellProps(index, "key"),
                render: (_, { field: f, index: i }) => (
                  <Entry
                    label="値のキー"
                    value={f.valueKey}
                    numeric={numeric}
                    onCommit={(v) =>
                      session.renameMaster(
                        source.id,
                        source.data.table,
                        i,
                        numeric ? parseInput(v, "int") : v,
                      )
                    }
                  />
                ),
              },
              {
                title: "プロパティ名",
                width: 184,
                onCell: ({ index }) => cellProps(index, "name"),
                render: (_, { field: f, index: i }) => (
                  <Entry
                    label="プロパティ名"
                    value={f.name}
                    onCommit={(v) => session.renameField(source.id, i, v)}
                  />
                ),
              },
              {
                title: "型",
                width: 192,
                onCell: ({ index }) => cellProps(index, "type"),
                render: (_, { field: f, index: i }) => (
                  <div className="master-type-cell">
                    <TypeSelect
                      snapshot={snapshot}
                      value={f.type}
                      onChange={(v) =>
                        session.update(source.id, ["fields", i, "type"], v)
                      }
                    />
                    <ModifierButtons
                      field={f}
                      onChange={(v) =>
                        session.update(source.id, ["fields", i], v)
                      }
                    />
                  </div>
                ),
              },
              {
                title: "値",
                onCell: ({ index }) => cellProps(index, "value"),
                render: (_, { field: f }) => (
                  <ValueControl
                    snapshot={snapshot}
                    field={f}
                    value={source.data.records?.[0]?.[f.name]}
                    label={f.name + "の値"}
                    placeholder="値を入力"
                    reference={recordOptions(snapshot, source, f)}
                    navigate={(option) => navigate(option.source, option.index)}
                    onChange={(v) =>
                      session.update(source.id, ["records", 0, f.name], v)
                    }
                    onOpen={() =>
                      onOpen({
                        source: source.id,
                        field: f,
                        path: ["records", 0, f.name],
                      })
                    }
                  />
                ),
              },
              {
                title: "",
                width: 48,
                render: (_, { field: f, index: i }) => (
                  <Dropdown
                    trigger={["click"]}
                    menu={{
                      items: [
                        { key: "copy", label: "複製", icon: <CopyOutlined /> },
                        {
                          key: "up",
                          label: "上へ",
                          icon: <UpOutlined />,
                          disabled: !!needle || i === 0,
                        },
                        {
                          key: "down",
                          label: "下へ",
                          icon: <DownOutlined />,
                          disabled: !!needle || i === fields.length - 1,
                        },
                        {
                          key: "delete",
                          label: "削除",
                          icon: <DeleteOutlined />,
                          danger: true,
                        },
                      ],
                      onClick: ({ key }) =>
                        key === "copy"
                          ? add(i)
                          : key === "delete"
                            ? remove(i)
                            : move(i, key === "up" ? i - 1 : i + 1),
                    }}
                  >
                    <Button
                      type="text"
                      aria-label={`${f.name || `値${i + 1}`}の操作`}
                      icon={<MoreOutlined />}
                    />
                  </Dropdown>
                ),
              },
            ]}
          />
          <div className="definition-add" data-motion-layout="definition-add">
            <Button
              type="dashed"
              icon={<PlusOutlined aria-hidden />}
              onClick={() => add()}
            >
              値を追加
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function MasterReferenceCell({
  candidates,
  onOpenMaster,
  ...props
}: ComponentProps<typeof ValueControl> & {
  candidates: ReturnType<typeof masterItems>;
  onOpenMaster?: (sourceId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<any>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      const frame = requestAnimationFrame(() => selectRef.current?.focus?.());
      return () => cancelAnimationFrame(frame);
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [open]);
  const linked = isMasterRef(props.value);
  const ref = linked ? props.value.$masterValue : undefined;
  const matches = linked
    ? candidates.filter(
        (x) =>
          x.source.data.table === ref?.definition && sameKey(x.key, ref?.key),
      )
    : [];
  const current = matches.length === 1 ? matches[0] : undefined;
  if (!linked && !candidates.length) return <ValueControl {...props} />;
  const caption = linked
    ? `${ref?.definition} / ${ref?.key}（${current ? text(current.value) : "参照エラー"}）`
    : "マスター値を参照";
  return (
    <div className={`master-reference-cell${linked ? " is-linked" : ""}`}>
      {!linked && <ValueControl {...props} />}
      <Popover
        trigger="click"
        open={open}
        onOpenChange={setOpen}
        destroyOnHidden
        content={
          <div
            className="master-ref-popover"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setOpen(false);
              }
            }}
          >
            {linked && (
              <div className={`master-ref-preview${current ? "" : " is-broken"}`}>
                <div className="master-ref-preview-meta">
                  <span>
                    {ref?.definition} / {String(ref?.key ?? "")}
                  </span>
                  {current && <code>{current.field.name}</code>}
                </div>
                <div className="master-ref-preview-value">
                  {current ? text(current.value) || "（空文字）" : "参照先が見つからないか、型が一致しません。"}
                </div>
              </div>
            )}
            <Select
              ref={selectRef}
              aria-label="参照するマスター値"
              showSearch
              optionFilterProp="label"
              placeholder="キー・プロパティ名で検索"
              style={{ width: "100%", minWidth: 260 }}
              value={undefined}
              options={candidates.map((x, i) => ({
                value: i,
                label: `${x.source.data.table} / ${x.key} · ${x.field.name}`,
              }))}
              onChange={(i: number) => {
                const item = candidates[i];
                props.onChange({
                  $masterValue: {
                    definition: item.source.data.table,
                    key: item.key,
                  },
                });
                setOpen(false);
              }}
            />
            {linked && (
              <div className="master-ref-actions">
                {current && onOpenMaster && (
                  <Button
                    size="small"
                    icon={<ExportOutlined aria-hidden />}
                    onClick={() => {
                      setOpen(false);
                      onOpenMaster(current.source.id);
                    }}
                  >
                    定義を開く
                  </Button>
                )}
                <Button
                  size="small"
                  onClick={() => {
                    props.onChange(
                      current
                        ? structuredClone(current.value)
                        : defaultValue(props.snapshot, props.field),
                    );
                    setOpen(false);
                  }}
                >
                  直接値にする
                </Button>
              </div>
            )}
          </div>
        }
      >
        <Button
          ref={triggerRef}
          type="text"
          size="small"
          className={
            linked
              ? `master-ref-chip${current ? "" : " is-broken"}`
              : "master-ref-trigger"
          }
          icon={<LinkOutlined />}
          aria-label={caption}
          title={caption}
        >
          {linked && (
            <span className="master-ref-chip-body">
              <span className="master-ref-chip-value">
                {current ? text(current.value) || "（空）" : "参照エラー"}
              </span>
              <span className="master-ref-chip-key">
                {ref?.definition}/{String(ref?.key ?? "")}
              </span>
            </span>
          )}
        </Button>
      </Popover>
    </div>
  );
}
