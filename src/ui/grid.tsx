import {
  isMaster,
  masterCellText,
  masterItemLookup,
  masterItems,
  masterSearchText,
  sameShape,
} from "../core/master-values";
import { MasterReferenceCell, recordOptions } from "./master-value-editor";
import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  useDeferredValue,
  useId,
} from "react";
import {
  Button,
  Dropdown,
  Empty,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  CopyOutlined,
  DeleteOutlined,
  DownOutlined,
  FileAddOutlined,
  HolderOutlined,
  LeftOutlined,
  MoreOutlined,
  PlusOutlined,
  SearchOutlined,
  RightOutlined,
  TableOutlined,
  UpOutlined,
} from "@ant-design/icons";
import {
  type Snapshot,
  type Source,
  type Field,
  type Problem,
  type TableInfo,
  tables,
  fieldsOf,
  text,
  getIn,
  setIn,
  selected,
  isObject,
  list,
} from "../core/types";
import { identity, withIdentity } from "../core/identity";
import { displayModel } from "../core/display-model";
import { displayDocumentProblem } from "../core/display-definitions";
import { GridBodyCell, useGridDisplay } from "./display-grid";
import { usePointerSort } from "./sortable";
import { useEditing } from "./editing";
import { useTableViewport } from "./table-viewport";
import { session } from "../core/session";
import { defaultValue, recordAllocator } from "../core/schema";
import {
  writeTsv,
  readTsv,
  cellText,
  parseCell,
  encodeCells,
  decodeCells,
} from "../core/clipboard";
import {
  Entry,
  TypeSelect,
  parseInput,
} from "./inputs";
import { ModifierButtons } from "./fields";
import type { Cursor } from "./nested";
const displayTableComponents = { body: { cell: GridBodyCell } };

interface Row {
  key: string;
  source: Source;
  index: number;
  record: any;
}
export function GridEditor({
  source,
  snapshot,
  problems,
  editDisplay,
  onOpen,
  navigate,
  profile,
  findRef,
  jump,
}: {
  source: Source;
  snapshot: Snapshot;
  problems: Problem[];
  editDisplay: (schemaId: string) => void;
  onOpen: (cursor: Cursor) => void;
  navigate: (source: string, row?: number, field?: string) => void;
  profile: string;
  findRef: React.RefObject<any>;
  jump?: { source: string; path: (string | number)[]; nonce: number };
}) {
  const table = useMemo(
    () =>
      tables(snapshot).find((t) => t.source.id === source.id) ??
      tables(snapshot).find((t) => t.name === source.data?.table),
    [snapshot, source.id, source.data?.table],
  );
  const displayCache = useRef<{
    tableId?: string;
    sources: Source[];
    masters: Source[];
    types: Source[];
    model: ReturnType<typeof displayModel>;
  }>({ sources: [], masters: [], types: [], model: undefined });
  const model = useMemo(() => {
    const masters = snapshot.sources.filter(isMaster);
    const typeSources = snapshot.sources.filter((s) => s.data?.kind === "type");
    const tableSources = table?.sources ?? [];
    const prev = displayCache.current;
    if (
      prev.tableId === table?.source.id &&
      prev.sources.length === tableSources.length &&
      prev.sources.every((s, i) => s === tableSources[i]) &&
      prev.masters.length === masters.length &&
      prev.masters.every((s, i) => s === masters[i]) &&
      prev.types.length === typeSources.length &&
      prev.types.every((s, i) => s === typeSources[i])
    ) {
      return prev.model;
    }
    const next = displayModel(table, snapshot);
    displayCache.current = {
      tableId: table?.source.id,
      sources: tableSources,
      masters,
      types: typeSources,
      model: next,
    };
    return next;
  }, [table, snapshot]);
  const display = useGridDisplay(model?.input);
  const columnCount =
    (table?.fields.length ?? 0) + (model?.functions.length ?? 0);
  const displayRow = (row: Row) =>
    (model?.offsets.get(row.source.id) ?? 0) + row.index;
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const [narrowGrid, setNarrowGrid] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 820px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 820px)");
    const update = () => setNarrowGrid(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const [chosen, setChosen] = useState(
    source.data?.kind === "data" ? source.id : "all",
  );
  const additionHintId = useId();
  const additionHint =
    "レコードを追加するには、上部の「すべてのデータ」から1つのファイルを選択してください。";
  // Use the chosen file scope, never the filtered rows or a separate destination.
  const visibleSources =
    table?.sources.filter((s) => chosen === "all" || s.id === chosen) ?? [];
  const additionSource =
    visibleSources.length === 1 ? visibleSources[0] : undefined;
  const [rowKeys, setRowKeys] = useState<React.Key[]>([]);
  const [cell, setCell] = useState<{
    row: number;
    col: number;
    anchorRow: number;
    anchorCol: number;
  } | null>(null);
  const rowAnchor = useRef<string | null>(null);
  const handledJump = useRef<number | undefined>(undefined);
  const viewport = useRef<HTMLDivElement>(null);
  const tableRef = useRef<any>(null);
  useEffect(() => {
    setChosen(source.data?.kind === "data" ? source.id : "all");
    setRowKeys([]);
    rowAnchor.current = null;
    setCell(null);
    setQuery("");
  }, [source.id]);
  useEffect(() => {
    if (chosen !== "all" && !table?.sources.some((s) => s.id === chosen)) {
      setChosen("all");
      setRowKeys([]);
      setCell(null);
      rowAnchor.current = null;
    }
  }, [chosen, table?.sources]);
  const masterLookup = useMemo(() => masterItemLookup(snapshot), [snapshot]);
  const rows = useMemo(
    () =>
      !table
        ? []
        : table.sources
            .flatMap((s) =>
              Array.isArray(s.data?.records) &&
              (chosen === "all" || chosen === s.id)
                ? s.data.records.map((record: any, index: number) => ({
                    key: `${s.id}:${identity(record)}`,
                    source: s,
                    index,
                    record,
                  }))
                : [],
            )
            .filter(
              (row) =>
                !deferred ||
                masterSearchText(row.record, masterLookup)
                  .toLowerCase()
                  .includes(deferred.toLowerCase()),
            ),
    [snapshot.sources, source.id, chosen, deferred, masterLookup],
  );
  const height = useTableViewport(
    viewport,
    tableRef,
    table?.source.id,
    rows.length > 0,
  );
  const addRecord = (template?: any) => {
    if (!table || !additionSource) return;
    setQuery("");
    editing.run(() => ({
      focus: `${additionSource.id}:${identity(session.addRow(table.source.id, additionSource.id, template))}`,
    }));
  };
  // Value edits preserve row/field identity and must not replay structural motion.
  const editing = useEditing(
    viewport,
    [
      ...(table?.sources.flatMap((source) =>
        Array.isArray(source.data?.records)
          ? source.data.records.map(
              (record: any) => `${source.id}:${identity(record)}`,
            )
          : [],
      ) ?? []),
      ...(table?.fields.map((field) => `column-${identity(field)}`) ?? []),
    ],
    {
      context: source.id,
      input:
        ".column-heading input, .data-cell .entry, .data-cell input, .data-cell button",
      reveal: (key, node) => {
        const header =
          viewport.current?.querySelector<HTMLElement>(".ant-table-header");
        if (key.startsWith("column-")) {
          if (!header || !node) return;
          const box = node.getBoundingClientRect(),
            visible = header.getBoundingClientRect();
          const left =
            header
              .querySelector(".ant-table-cell-fix-start-shadow")
              ?.getBoundingClientRect().right ?? visible.left;
          if (box.left < left) header.scrollLeft += box.left - left;
          else if (box.right > visible.right)
            header.scrollLeft += box.right - visible.right;
          tableRef.current?.scrollTo({ left: header.scrollLeft });
        } else {
          const index = rows.findIndex((row) => row.key === key);
          if (index < 0) return;
          if (header) header.scrollLeft = 0;
          tableRef.current?.scrollTo({ left: 0 });
          tableRef.current?.scrollTo({ index });
        }
      },
      clip: (node, clip) => {
        const header = node.closest<HTMLElement>(".ant-table-header");
        const region =
          header ??
          viewport.current?.querySelector<HTMLElement>(
            ".ant-table-tbody-virtual-holder",
          );
        if (region) {
          const box = region.getBoundingClientRect();
          clip = {
            left: Math.max(clip.left, box.left),
            right: Math.min(clip.right, box.right),
            top: Math.max(clip.top, box.top),
            bottom: Math.min(clip.bottom, box.bottom),
          };
        }
        if (node.dataset.motionAxis === "x") {
          const fixed = viewport.current
            ?.querySelector(".ant-table-cell-fix-start-shadow")
            ?.getBoundingClientRect();
          if (fixed) clip.left = Math.max(clip.left, fixed.right);
        }
        return clip;
      },
      focused: (key) => {
        const index = rows.findIndex((row) => row.key === key);
        if (index >= 0)
          setCell({ row: index, col: 0, anchorRow: index, anchorCol: 0 });
      },
    },
  );
  useEffect(() => {
    const visible = new Set(rows.map((r) => r.key));
    setRowKeys((old) =>
      old.every((k) => visible.has(String(k)))
        ? old
        : old.filter((k) => visible.has(String(k))),
    );
    setCell((old) => {
      if (!old) return old;
      if (!rows.length) return null;
      if (old.row < rows.length && old.anchorRow < rows.length) return old;
      const max = rows.length - 1;
      return {
        row: Math.min(old.row, max),
        col: old.col,
        anchorRow: Math.min(old.anchorRow, max),
        anchorCol: old.anchorCol,
      };
    });
  }, [rows]);
  const dataColumnWidths = useMemo(() => {
    if (!table) return [];
    const refSet = new Set(
      list(table.source.data.references)
        .filter(
          (r: any) => r?.fields?.length === 1 && r?.target?.fields?.length === 1,
        )
        .map((r: any) => r.fields[0]),
    );
    return [
      ...table.fields.map((field) =>
        field.array ||
        field.nullable ||
        refSet.has(field.name) ||
        field.type === "string"
          ? 230
          : 185,
      ),
      ...(model?.functions ?? []).map(() => 185),
    ];
  }, [table, model?.functions]);
  const scrollCellIntoView = (rowIndex: number, colIndex: number) => {
    tableRef.current?.scrollTo({ index: rowIndex });
    const header =
      viewport.current?.querySelector<HTMLElement>(".ant-table-header");
    if (!header || colIndex < 0 || colIndex >= dataColumnWidths.length) return;
    let colLeft = 0;
    for (let i = 0; i < colIndex; i++) colLeft += dataColumnWidths[i];
    const colRight = colLeft + dataColumnWidths[colIndex];
    const headerBox = header.getBoundingClientRect();
    const shadow = header.querySelector<HTMLElement>(
      ".ant-table-cell-fix-start-shadow",
    );
    const fixedWidth = shadow
      ? Math.max(0, shadow.getBoundingClientRect().right - headerBox.left)
      : 0;
    const visibleWidth = Math.max(0, header.clientWidth - fixedWidth);
    let nextLeft = header.scrollLeft;
    if (colLeft < nextLeft) nextLeft = colLeft;
    else if (visibleWidth > 0 && colRight > nextLeft + visibleWidth)
      nextLeft = Math.max(0, colRight - visibleWidth);
    if (nextLeft !== header.scrollLeft) {
      header.scrollLeft = nextLeft;
      tableRef.current?.scrollTo({ left: nextLeft });
    }
  };
  useEffect(() => {
    // A diagnostic jump is a command, not a constraint on every later search.
    if (!jump || handledJump.current === jump.nonce || jump.path[0] !== "records")
      return;
    const i = rows.findIndex(
      (r) => r.source.id === jump.source && r.index === jump.path[1],
    );
    if (i < 0) {
      if (!deferred && chosen === "all") {
        handledJump.current = jump.nonce;
        return;
      }
      setQuery("");
      setChosen("all");
      return;
    }
    const targetField =
      typeof jump.path[2] === "string"
        ? jump.path[2]
        : table?.source.data?.primaryKey?.fields?.[0];
    const col = Math.max(
      0,
      table?.fields.findIndex((f) => f.name === targetField) ?? 0,
    );
    setRowKeys([]);
    setCell({ row: i, col, anchorRow: i, anchorCol: col });
    scrollCellIntoView(i, col);
    viewport.current
      ?.closest<HTMLElement>(".grid-editor")
      ?.focus({ preventScroll: true });
    handledJump.current = jump.nonce;
  }, [jump?.nonce, rows.length, chosen, deferred]);
  usePointerSort(viewport, (group, from, to) => {
    if (group === "rows") {
      const row = rows.find((r) => r.key === from),
        target = rows.find((r) => r.key === to);
      if (row && target) move(row, target);
    } else if (table)
      columnMove(
        table.fields.findIndex((f) => identity(f) === from),
        table.fields.findIndex((f) => identity(f) === to),
      );
  });
  if (!table)
    return (
      <Empty description="対応する表の定義がありません。ソースから表名を修正できます。" />
    );
  const fail = (error: unknown) =>
    window.dispatchEvent(
      new CustomEvent("masterdata:error", { detail: error }),
    );
  const safe = (action: () => void) => {
    try {
      action();
    } catch (e) {
      fail(e);
    }
  };
  const update = (row: Row, field: Field, value: any) =>
    session.update(row.source.id, ["records", row.index, field.name], value);
  const removeRows = () => {
    const visible = new Set(rows.map((r) => r.key));
    const targets = new Set(rowKeys.filter((k) => visible.has(String(k))));
    if (!targets.size) {
      setRowKeys([]);
      return;
    }
    editing.run(
      () =>
        session.change("レコードを削除", (s) => ({
          ...s,
          sources: s.sources.map((f) =>
            Array.isArray(f.data?.records) &&
            f.data.records.some((r: any) =>
              targets.has(`${f.id}:${identity(r)}`),
            )
              ? {
                  ...f,
                  data: {
                    ...f.data,
                    records: f.data.records.filter(
                      (_: any, i: number) =>
                        !targets.has(`${f.id}:${identity(f.data.records[i])}`),
                    ),
                  },
                }
              : f,
          ),
        })),
      [...targets].map(String),
    );
    setRowKeys([]);
  };
  const move = (row: Row, target: Row) => {
    if (row.key === target.key) return;
    session.change("レコードを移動", (s) => {
      if (row.source.id === target.source.id) {
        const records = [...row.source.data.records];
        records.splice(target.index, 0, records.splice(row.index, 1)[0]);
        return {
          ...s,
          sources: s.sources.map((f) =>
            f.id === row.source.id ? { ...f, data: { ...f.data, records } } : f,
          ),
        };
      }
      return {
        ...s,
        sources: s.sources.map((f) =>
          f.id === row.source.id
            ? {
                ...f,
                data: {
                  ...f.data,
                  records: f.data.records.filter(
                    (_: any, i: number) => i !== row.index,
                  ),
                },
              }
            : f.id === target.source.id
              ? {
                  ...f,
                  data: {
                    ...f.data,
                    records: [
                      ...f.data.records.slice(0, target.index),
                      row.record,
                      ...f.data.records.slice(target.index),
                    ],
                  },
                }
              : f,
        ),
      };
    });
  };
  const columnMove = (from: number, to: number) => {
    if (
      from === to ||
      from < 0 ||
      to < 0 ||
      from >= table.fields.length ||
      to >= table.fields.length
    )
      return;
    const next = [...table.fields];
    next.splice(to, 0, next.splice(from, 1)[0]);
    session.update(table.source.id, ["fields"], next, "列を並べ替え");
  };
  const knownTags = useMemo(
    () =>
      [
        ...new Set(
          snapshot.sources.flatMap((s) =>
            Array.isArray(s.data?.records)
              ? s.data.records.flatMap((r: any) => r?.$tags ?? [])
              : [],
          ),
        ),
      ].map((value) => ({ value: String(value), label: String(value) })),
    [snapshot.sources],
  );
  const problemIndex = useMemo(() => {
    const byCell = new Map<string, Problem[]>();
    const byRow = new Map<string, Problem[]>();
    for (const p of problems) {
      if (p.path[0] !== "records" || typeof p.path[1] !== "number") continue;
      if (p.path.length < 3) {
        const key = `${p.source}:${p.path[1]}`;
        const list = byRow.get(key);
        if (list) list.push(p);
        else byRow.set(key, [p]);
      } else {
        const key = `${p.source}:${p.path[1]}:${String(p.path[2])}`;
        const list = byCell.get(key);
        if (list) list.push(p);
        else byCell.set(key, [p]);
      }
    }
    return { byCell, byRow };
  }, [problems]);
  const metaCell = (row: Row) => ({
    className: "row-meta",
    onClick: (event: React.MouseEvent) => {
      if (
        !event.currentTarget.contains(event.target as Node) ||
        (event.target as HTMLElement).closest(
          "button,input,.ant-select,.ant-checkbox,.ant-checkbox-wrapper,[data-sort-handle]",
        )
      )
        return;
      event.preventDefault();
      const modified = event.metaKey || event.ctrlKey;
      const a = rows.findIndex((item) => item.key === rowAnchor.current);
      if (event.shiftKey && a >= 0) {
        const b = rows.indexOf(row);
        const range = rows
          .slice(Math.max(0, Math.min(a, b)), Math.max(a, b) + 1)
          .map((item) => item.key);
        setRowKeys(modified ? [...new Set([...rowKeys, ...range])] : range);
      } else {
        rowAnchor.current = row.key;
        setRowKeys(
          modified
            ? rowKeys.includes(row.key)
              ? rowKeys.filter((key) => key !== row.key)
              : [...rowKeys, row.key]
            : [row.key],
        );
      }
      setCell(null);
      viewport.current
        ?.closest<HTMLElement>(".grid-editor")
        ?.focus({ preventScroll: true });
    },
  });
  const cellProps = (
    row: Row,
    rowIndex: number | undefined,
    col: number,
    key: string,
    derived: boolean,
    pk = false,
    issues: Problem[] = [],
  ) => {
    const i = rowIndex ?? rows.findIndex((r) => r.key === row.key);
    const selectedCell =
      cell &&
      i >= Math.min(cell.row, cell.anchorRow) &&
      i <= Math.max(cell.row, cell.anchorRow) &&
      col >= Math.min(cell.col, cell.anchorCol) &&
      col <= Math.max(cell.col, cell.anchorCol);
    return {
      ...(display && {
        displayCell: {
          cellKey: `${table.source.id}:${identity(table.source.display)}:${row.key}:${key}`,
          display,
          row: displayRow(row),
          col,
          derived,
          edit: () => editDisplay(table.source.id),
        },
      }),
      "data-column-index": col,
      "data-motion-key": `cell-${row.key}-${key}`,
      "data-motion-owner": `column-${key}`,
      "data-motion-axis": "x",
      ...(derived
        ? {}
        : { "data-sort-group": "columns", "data-sort-key": key }),
      className: `data-cell ${pk ? "primary-cell" : ""} ${selectedCell ? "selected-cell" : ""} ${issues.length ? "error-cell" : ""}`,
      title: issues.map((p) => p.message).join("\n"),
      onClickCapture: (e: React.MouseEvent) => {
        if (e.shiftKey && cell && (cell.row !== i || cell.col !== col)) {
          e.preventDefault();
          e.stopPropagation();
          setRowKeys([]);
          setCell({
            row: i,
            col,
            anchorRow: cell.anchorRow,
            anchorCol: cell.anchorCol,
          });
        }
      },
      onClick: (e: React.MouseEvent) => {
        setRowKeys([]);
        setCell((old) => ({
          row: i,
          col,
          anchorRow: e.shiftKey && old ? old.anchorRow : i,
          anchorCol: e.shiftKey && old ? old.anchorCol : col,
        }));
      },
    };
  };
  const availableItems = useMemo(() => masterItems(snapshot), [snapshot]);
  const referenceOptionsByField = useMemo(() => {
    if (!table) return new Map<string, ReturnType<typeof recordOptions>>();
    return new Map(
      table.fields.map((field) => [
        field.name,
        recordOptions(snapshot, table.source, field),
      ]),
    );
  }, [snapshot, table]);
  const columns: ColumnsType<Row> = [
    {
      key: "grip",
      onCell: metaCell,
      title: "",
      width: 38,
      fixed: "left",
      render: (_, row) => (
        <span
          className="drag-handle"
          data-sort-handle="rows"
          aria-label="レコードを移動"
        >
          <HolderOutlined />
        </span>
      ),
    },
    {
      key: "number",
      onCell: metaCell,
      title: "#",
      width: 48,
      fixed: "left",
      render: (_, _row, i) => <span className="row-number">{i + 1}</span>,
    },
    {
      key: "tags",
      fixed: narrowGrid ? undefined : "left",
      onCell: metaCell,
      title: <span className="tag-heading">配布タグ</span>,
      width: 180,
      render: (_, row) => (
        <Select
          aria-label={`行${row.index + 1}のタグ`}
          className="record-tags"
          mode="tags"
          maxTagCount="responsive"
          placeholder="タグを追加"
          value={row.record?.$tags ?? []}
          options={knownTags}
          onChange={(v) =>
            session.update(
              row.source.id,
              ["records", row.index, "$tags"],
              v,
              "タグを編集",
            )
          }
        />
      ),
    },
    {
      key: "actions",
      fixed: narrowGrid ? undefined : "left",
      onCell: metaCell,
      title: "",
      width: 48,
      render: (_, row) => (
        <Dropdown
          trigger={["click"]}
          menu={{
            items: [
              {
                key: "copy",
                label: "複製",
                icon: <CopyOutlined />,
                disabled: !additionSource,
              },
              {
                key: "up",
                label: "上へ",
                icon: <UpOutlined />,
                disabled: row.index === 0,
              },
              {
                key: "down",
                label: "下へ",
                icon: <DownOutlined />,
                disabled:
                  row.index === (row.source.data.records?.length ?? 0) - 1,
              },
              {
                key: "delete",
                label: "削除",
                icon: <DeleteOutlined />,
                danger: true,
              },
            ],
            onClick: ({ key }) =>
              safe(() => {
                if (key === "copy") addRecord(row.record);
                if (key === "delete")
                  editing.run(
                    () =>
                      session.update(
                        row.source.id,
                        ["records"],
                        row.source.data.records.filter(
                          (_: any, i: number) => i !== row.index,
                        ),
                        "レコードを削除",
                      ),
                    [row.key],
                  );
                if (key === "up" || key === "down")
                  move(row, {
                    ...row,
                    index: row.index + (key === "up" ? -1 : 1),
                    key: "destination",
                  });
              }),
          }}
        >
          <Button
            size="small"
            type="text"
            aria-label={`行${row.index + 1}の操作`}
            icon={<MoreOutlined />}
          />
        </Dropdown>
      ),
    },
    ...table.fields.map((field, col) => {
      const pk = table.source.data.primaryKey?.fields?.includes(field.name);
      const reference = list(table.source.data.references).find(
        (r: any) =>
          r.fields?.length === 1 &&
          r.fields[0] === field.name &&
          r.target?.fields?.length === 1,
      );
      const referenceOptions = referenceOptionsByField.get(field.name);
      const candidates = availableItems.filter(x => sameShape(x.field, field));
      return {
        key: identity(field),
        width:
          field.array || field.nullable || reference || field.type === "string"
            ? 230
            : 185,
        title: (
          <div className="column-heading">
            <div className="column-title">
              <span
                data-sort-handle="columns"
                className="column-grip"
                aria-label="列を移動"
              >
                <HolderOutlined />
              </span>
              <Entry
                value={field.name}
                label={`列${col + 1}の名前`}
                onCommit={(v) => session.renameField(table.source.id, col, v)}
              />
              <Dropdown
                trigger={["click"]}
                menu={{
                  items: [
                    {
                      key: "select",
                      label: "列を選択",
                      icon: <TableOutlined />,
                      disabled: !rows.length,
                    },
                    { key: "copy", label: "列を複製", icon: <CopyOutlined /> },
                    {
                      key: "left",
                      label: "左へ",
                      icon: <LeftOutlined />,
                      disabled: col === 0,
                    },
                    {
                      key: "right",
                      label: "右へ",
                      icon: <RightOutlined />,
                      disabled: col === table.fields.length - 1,
                    },
                    {
                      key: "delete",
                      label: "列を削除",
                      icon: <DeleteOutlined />,
                      danger: true,
                    },
                  ],
                  onClick: ({ key }) =>
                    safe(() => {
                      if (key === "select") {
                        setRowKeys([]);
                        setCell({
                          row: rows.length - 1,
                          col,
                          anchorRow: 0,
                          anchorCol: col,
                        });
                        viewport.current
                          ?.closest<HTMLElement>(".grid-editor")
                          ?.focus();
                      } else if (key === "copy") {
                        editing.run(() => ({
                          focus: `column-${identity(session.addField(table.source.id, col))}`,
                        }));
                      } else if (key === "delete")
                        editing.run(
                          () => session.removeField(table.source.id, col),
                          [`column-${identity(field)}`],
                        );
                      else columnMove(col, key === "left" ? col - 1 : col + 1);
                    }),
                }}
              >
                <Button
                  size="small"
                  type="text"
                  aria-label={`${field.name}の操作`}
                  icon={<MoreOutlined />}
                />
              </Dropdown>
            </div>
            <div className="column-type">
              <TypeSelect
                snapshot={snapshot}
                value={field.type}
                onChange={(value) =>
                  session.update(
                    table.source.id,
                    ["fields", col, "type"],
                    value,
                    "型を変更",
                  )
                }
              />
              <ModifierButtons
                field={field}
                onChange={(v) =>
                  session.update(
                    table.source.id,
                    ["fields", col],
                    v,
                    "項目の形を変更",
                  )
                }
              />
            </div>
            <div className="column-keys">
              {pk && (
                <Tooltip
                  title={`主キー · ${table.source.data.primaryKey.fields.indexOf(field.name) + 1}/${table.source.data.primaryKey.fields.length}`}
                >
                  <span>PK</span>
                </Tooltip>
              )}
              {list(table.source.data.secondaryKeys).flatMap(
                (key: any, index: number) =>
                  key.fields?.includes(field.name)
                    ? [
                        <Tooltip
                          key={index}
                          title={`${key.nonUnique ? "重複可" : "一意"} · ${key.fields.indexOf(field.name) + 1}/${key.fields.length}`}
                        >
                          <span>SK {index}</span>
                        </Tooltip>,
                      ]
                    : [],
              )}
              <Tooltip title="MessagePackのフィールド番号">
                <span>Key {field.key ?? col}</span>
              </Tooltip>
            </div>
          </div>
        ),
        onHeaderCell: () =>
          ({
            "data-motion-key": `column-${identity(field)}`,
            "data-motion-axis": "x",
            "data-sort-group": "columns",
            "data-sort-key": identity(field),
            "data-sort-anchor": "",
          }) as any,
        onCell: (row: Row, rowIndex?: number) => {
          const cellIssues = problemIndex.byCell.get(
            `${row.source.id}:${row.index}:${field.name}`,
          );
          const rowIssues = problemIndex.byRow.get(
            `${row.source.id}:${row.index}`,
          );
          const issues =
            cellIssues && rowIssues
              ? [...rowIssues, ...cellIssues]
              : (cellIssues ?? rowIssues ?? []);
          return cellProps(
            row,
            rowIndex,
            col,
            identity(field),
            false,
            !!pk,
            issues,
          );
        },
        render: (_: unknown, row: Row) => (
          <MasterReferenceCell
            candidates={candidates}
            onOpenMaster={navigate}
            snapshot={snapshot}
            field={field}
            value={row.record?.[field.name]}
            label={`${field.name} 行${row.index + 1}`}
            onChange={(v) => update(row, field, v)}
            onOpen={() =>
              onOpen({
                source: row.source.id,
                path: ["records", row.index, field.name],
                field,
              })
            }
            reference={referenceOptions}
            navigate={(option) => {
              navigate(option.source, option.index);
            }}
          />
        ),
      };
    }),
    ...(model?.functions ?? []).map((program, i) => {
      const col = table.fields.length + i;
      const key = `function-${i}`;
      return {
        key,
        width: 185,
        title: (
          <div className="column-heading">
            <strong>{program.name}</strong>
            <span className="column-badges">
              <button
                type="button"
                onClick={() => editDisplay(table.source.id)}
              >
                ƒ 関数列
              </button>
            </span>
          </div>
        ),
        onCell: (row: Row, rowIndex?: number) =>
          cellProps(row, rowIndex, col, key, true),
        render: () => null,
      };
    }),
  ];
  const copy = (event: React.ClipboardEvent) => {
    const target = event.target as HTMLInputElement;
    if (
      !event.clipboardData ||
      (!cell && !rowKeys.length) ||
      (!target.closest(".data-cell") &&
        target !== event.currentTarget &&
        !rowKeys.length) ||
      (target.tagName === "INPUT" &&
        target.selectionStart !== target.selectionEnd)
    )
      return;
    if (rowKeys.length) {
      const selected = new Set(rowKeys);
      const values = rows
        .filter((r) => selected.has(r.key))
        .map((r) => table.fields.map((f) => r.record?.[f.name]));
      event.clipboardData.setData(
        "text/plain",
        writeTsv(
          values.map((row) =>
            row.map((v, i) => masterCellText(v, table.fields[i], masterLookup)),
          ),
        ),
      );
      event.clipboardData.setData(
        "application/x-masterdata",
        encodeCells(values),
      );
      event.preventDefault();
      return;
    }
    if (!cell) return;
    const firstRow = Math.min(cell.row, cell.anchorRow),
      lastRow = Math.max(cell.row, cell.anchorRow);
    const firstCol = Math.min(cell.col, cell.anchorCol),
      lastCol = Math.max(cell.col, cell.anchorCol);
    const selection = rows.slice(firstRow, lastRow + 1);
    if (display && lastCol >= table.fields.length) {
      const status = display.prepareCopy(selection.map(displayRow));
      if (status !== "ready") {
        event.preventDefault();
        fail(
          status === "too-large"
            ? "関数列の範囲コピーの上限を超えました。範囲を小さくしてください（最大2048行）。"
            : "選択範囲を計算中です。少し待ってからもう一度コピーしてください。",
        );
        return;
      }
    }
    const values = selection.map((row) =>
      Array.from(
        { length: Math.min(lastCol + 1, columnCount) - firstCol },
        (_, offset) => {
          const col = firstCol + offset;
          const field = table.fields[col];
          return field
            ? row.record?.[field.name]
            : display?.read(displayRow(row))?.[col]?.text;
        },
      ),
    );
    event.clipboardData.setData(
      "text/plain",
      writeTsv(
        values.map((row) =>
          row.map((v, offset) => {
            const field = table.fields[firstCol + offset];
            return field ? masterCellText(v, field, masterLookup) : cellText(v);
          }),
        ),
      ),
    );
    event.clipboardData.setData(
      "application/x-masterdata",
      encodeCells(values),
    );
    event.preventDefault();
  };
  const paste = (event: React.ClipboardEvent) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(
      ".data-cell",
    );
    if (!target && event.target !== event.currentTarget) return;
    const key = target?.closest("[data-row-key]")?.getAttribute("data-row-key");
    const index = rows.findIndex((r) => r.key === key);
    const anchor =
      target && index >= 0
        ? { row: index, col: Number(target.dataset.columnIndex) }
        : (cell ?? { row: 0, col: 0 });
    const content = event.clipboardData?.getData("text/plain") ?? "";
    const rich = event.clipboardData?.getData("application/x-masterdata") ?? "";
    const field = table.fields[anchor.col];
    if (!content && !rich) return;
    if (!field) {
      event.preventDefault();
      return;
    }
    if (
      !rich &&
      !content.includes("\t") &&
      !content.includes("\n") &&
      (event.target as HTMLElement).tagName === "INPUT"
    )
      return;
    event.preventDefault();
    safe(() => {
      const cells = rich ? decodeCells(rich) : readTsv(content);
      if (!Array.isArray(cells) || !cells.every(Array.isArray))
        throw new Error("貼り付けるデータを読み取れません。");
      if (cells.some((row) => row.length > columnCount - anchor.col))
        throw new Error(
          "貼り付け先の列が足りません。必要な列を追加してから貼り付けてください。",
        );
      if (!additionSource && anchor.row + cells.length > rows.length)
        throw new Error(
          "複数ファイルの表示中はレコードを増やせません。上部の「すべてのデータ」から1つのファイルを選択してから貼り付けてください。",
        );
      (event.target as HTMLElement).blur();
      session.change("セルを貼り付け", (snapshot) => {
        const allocate = recordAllocator(
          snapshot,
          tables(snapshot).find((t) => t.source.id === table.source.id)!,
        );
        const targets = rows.map((row) => ({
          source: row.source.id,
          index: row.index,
        }));
        const targetId = additionSource?.id ?? rows[anchor.row]?.source.id;
        const source = snapshot.sources.find((s) => s.id === targetId)!;
        const original = Array.isArray(source.data?.records)
          ? source.data.records
          : [];
        const added: any[] = [];
        while (targets.length < anchor.row + cells.length) {
          targets.push({
            source: source.id,
            index: original.length + added.length,
          });
          added.push(allocate());
        }
        const patches = new Map<string, Map<number, [string, any][]>>();
        cells.forEach((values, i) =>
          values.forEach((value, j) => {
            const row = targets[anchor.row + i];
            const field = table.fields[anchor.col + j];
            if (!field) return;
            let byRow = patches.get(row.source);
            if (!byRow) patches.set(row.source, (byRow = new Map()));
            let entries = byRow.get(row.index);
            if (!entries) byRow.set(row.index, (entries = []));
            entries.push([
              field.name,
              rich ? value : parseCell(snapshot, field, value),
            ]);
          }),
        );
        return {
          ...snapshot,
          sources: snapshot.sources.map((s) => {
            const byRow = patches.get(s.id);
            const append = s.id === source.id && added.length > 0;
            if (!byRow && !append) return s;
            const records = append
              ? [...original, ...added]
              : Array.isArray(s.data?.records)
                ? [...s.data.records]
                : [];
            if (byRow) {
              for (const [rowIndex, entries] of byRow) {
                const current = records[rowIndex];
                const next = isObject(current) ? { ...current } : {};
                for (const [name, val] of entries) next[name] = val;
                records[rowIndex] = isObject(current)
                  ? withIdentity(current, next)
                  : next;
              }
            }
            return { ...s, raw: undefined, data: { ...s.data, records } };
          }),
        };
      });
    });
  };
  return (
    <div
      className="grid-editor"
      onCopy={copy}
      onPasteCapture={paste}
      onKeyDown={(e) => {
        if (
          e.nativeEvent.isComposing ||
          (e.target as HTMLElement).closest("input, textarea, [role=combobox]")
        )
          return;
        if (
          (e.metaKey || e.ctrlKey) &&
          e.key.toLowerCase() === "a" &&
          rows.length
        ) {
          e.preventDefault();
          setRowKeys([]);
          setCell({
            row: rows.length - 1,
            col: columnCount - 1,
            anchorRow: 0,
            anchorCol: 0,
          });
          return;
        }
        if (e.key === "Backspace") {
          // Prevent WebKit/browser back-navigation when Backspace is pressed on the grid.
          e.preventDefault();
        }
        if (
          (e.key === "Delete" || e.key === "Backspace") &&
          cell &&
          !rowKeys.length
        ) {
          e.preventDefault();
          if (Math.min(cell.col, cell.anchorCol) >= table.fields.length) return;
          session.change("セルをクリア", (s) => {
            const patches = new Map<string, Map<number, [string, any][]>>();
            const firstRow = Math.min(cell.row, cell.anchorRow);
            const lastRow = Math.max(cell.row, cell.anchorRow);
            const firstCol = Math.min(cell.col, cell.anchorCol);
            const lastCol = Math.max(cell.col, cell.anchorCol);
            const defaults = new Map<string, any>();
            for (let j = firstCol; j <= lastCol; j++) {
              const field = table.fields[j];
              if (field) defaults.set(field.name, defaultValue(s, field));
            }
            for (let i = firstRow; i <= lastRow; i++) {
              const row = rows[i];
              if (!row) continue;
              let byRow = patches.get(row.source.id);
              if (!byRow) patches.set(row.source.id, (byRow = new Map()));
              let entries = byRow.get(row.index);
              if (!entries) byRow.set(row.index, (entries = []));
              for (const [name, val] of defaults)
                entries.push([name, structuredClone(val)]);
            }
            return {
              ...s,
              sources: s.sources.map((src) => {
                const byRow = patches.get(src.id);
                if (!byRow || !Array.isArray(src.data?.records)) return src;
                const records = [...src.data.records];
                for (const [rowIndex, entries] of byRow) {
                  const current = records[rowIndex];
                  const next = isObject(current) ? { ...current } : {};
                  for (const [name, val] of entries) next[name] = val;
                  records[rowIndex] = isObject(current)
                    ? withIdentity(current, next)
                    : next;
                }
                return { ...src, raw: undefined, data: { ...src.data, records } };
              }),
            };
          });
          return;
        }
        if (e.key === "Escape") {
          setRowKeys([]);
          setCell(null);
        }
        if ((e.key === "Delete" || e.key === "Backspace") && rowKeys.length) {
          e.preventDefault();
          removeRows();
        }
        if (cell && (e.key === "Enter" || e.key === "F2")) {
          e.preventDefault();
          const row = viewport.current?.querySelector(
            `[data-row-key="${CSS.escape(rows[cell.row]?.key ?? "")}"]`,
          );
          const target = row
            ?.querySelectorAll(".data-cell")
            [
              cell.col
            ]?.querySelector<HTMLElement>("input, button, [role=combobox]");
          target?.focus();
          return;
        }
        if (cell && ["Home", "End", "PageUp", "PageDown"].includes(e.key)) {
          e.preventDefault();
          const row =
            e.key === "Home" && (e.metaKey || e.ctrlKey)
              ? 0
              : e.key === "End" && (e.metaKey || e.ctrlKey)
                ? rows.length - 1
                : Math.max(
                    0,
                    Math.min(
                      rows.length - 1,
                      cell.row +
                        (e.key === "PageDown"
                          ? 10
                          : e.key === "PageUp"
                            ? -10
                            : 0),
                    ),
                  );
          const col =
            e.key === "Home" ? 0 : e.key === "End" ? columnCount - 1 : cell.col;
          setCell({ row, col, anchorRow: row, anchorCol: col });
          scrollCellIntoView(row, col);
          return;
        }
        if (cell && e.key === "Tab" && rows.length && columnCount > 0) {
          const flat = cell.row * columnCount + cell.col + (e.shiftKey ? -1 : 1);
          if (flat >= 0 && flat < rows.length * columnCount) {
            e.preventDefault();
            const row = Math.floor(flat / columnCount);
            const col = flat % columnCount;
            setCell({ row, col, anchorRow: row, anchorCol: col });
            scrollCellIntoView(row, col);
          }
          return;
        }
        if (
          cell &&
          ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)
        ) {
          e.preventDefault();
          const row = Math.max(
            0,
            Math.min(
              rows.length - 1,
              cell.row +
                (e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0),
            ),
          );
          const col = Math.max(
            0,
            Math.min(
              columnCount - 1,
              cell.col +
                (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0),
            ),
          );
          setCell({
            row,
            col,
            anchorRow: e.shiftKey ? cell.anchorRow : row,
            anchorCol: e.shiftKey ? cell.anchorCol : col,
          });
          scrollCellIntoView(row, col);
        }
      }}
      tabIndex={0}
    >
      <div className="grid-toolbar">
        <Space>
          <Input
            ref={findRef}
            aria-label="表を検索"
            className="table-search"
            prefix={<SearchOutlined />}
            placeholder="この表を検索"
            allowClear
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Select
            aria-label="表示するデータ"
            value={chosen}
            style={{ width: 190 }}
            onChange={(value) => {
              setChosen(value);
              setRowKeys([]);
              rowAnchor.current = null;
              setCell(null);
            }}
            options={[
              { value: "all", label: "すべてのデータ" },
              ...table.sources.map((s) => ({
                value: s.id,
                label:
                  s.id === table.source.id
                    ? `${s.path
                        .split("/")
                        .at(-1)
                        ?.replace(/\.ya?ml$/, "")}（テーブル定義ファイル内）`
                    : s.path
                        .split("/")
                        .at(-1)
                        ?.replace(/\.ya?ml$/, ""),
              })),
            ]}
          />
        </Space>
        <Space>
          {rowKeys.length > 0 && (
            <Button danger icon={<DeleteOutlined />} onClick={removeRows}>
              {rowKeys.length}件を削除
            </Button>
          )}
          <Button
            onClick={() => editDisplay(table.source.id)}
            danger={!!displayDocumentProblem(table.source)}
            title={
              displayDocumentProblem(table.source) ??
              "関数列とテーブル書式を編集"
            }
          >
            表示設定
          </Button>
          <Button
            icon={<PlusOutlined />}
            onClick={() => {
              editing.run(() => ({
                focus: `column-${identity(session.addField(table.source.id))}`,
              }));
            }}
          >
            列を追加
          </Button>
        </Space>
      </div>
      <div
        className="grid-viewport"
        ref={viewport}
        style={{ "--grid-body-height": `${height}px` } as React.CSSProperties}
      >
        <Table<Row>
          ref={tableRef}
          className="data-grid"
          components={display ? displayTableComponents : undefined}
          size="small"
          virtual
          scroll={{
            x: columns.reduce((n, c) => n + Number(c.width ?? 180), 0) + 40,
            y: height,
          }}
          rowKey="key"
          dataSource={rows}
          columns={columns}
          pagination={false}
          rowSelection={{
            selectedRowKeys: rowKeys,
            onCell: metaCell,
            onSelect: (row) => {
              rowAnchor.current = row.key;
            },
            onChange: (keys) => {
              setRowKeys(keys);
              setCell(null);
            },
            columnWidth: 36,
            fixed: true,
          }}
          onRow={(row, index) =>
            ({
              className:
                profile &&
                !selected(row.record, snapshot.config.profiles[profile])
                  ? "excluded-record"
                  : "",
              "data-sort-group": "rows",
              "data-sort-order": index,
              "data-sort-key": row.key,
              "data-sort-anchor": "",
            }) as any
          }
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  query
                    ? "一致するデータはありません"
                    : additionSource
                      ? "最初のレコードを追加しましょう"
                      : "上部でファイルを選ぶとレコードを追加できます"
                }
              />
            ),
          }}
        />
      </div>
      <div className="grid-footer">
        <Space>
          <Tooltip title={additionSource ? undefined : additionHint}>
            <span>
              <Button
                size="small"
                icon={<PlusOutlined aria-hidden />}
                disabled={!additionSource}
                aria-describedby={additionSource ? undefined : additionHintId}
                onClick={() => safe(() => addRecord())}
              >
                レコードを追加
              </Button>
            </span>
          </Tooltip>
          <span id={additionHintId} hidden>
            {additionHint}
          </span>
          <Tooltip title="同じテーブルのレコードを追加できる空のテーブルデータファイルを作成します">
            <Button
              size="small"
              icon={<FileAddOutlined aria-hidden />}
              onClick={() => {
                const id = session.add(
                  "data",
                  table.source.path.split("/").slice(0, -1).join("/"),
                  table.name,
                );
                setChosen(id);
                navigate(id);
              }}
            >
              テーブルデータファイルを作成
            </Button>
          </Tooltip>
        </Space>
        <Typography.Text type="secondary">
          {rows.length} レコード
          {profile
            ? ` · ${rows.filter((r) => selected(r.record, snapshot.config.profiles[profile])).length}件が出力対象`
            : ""}{" "}
          · {columnCount} 列
        </Typography.Text>
      </div>
    </div>
  );
}
