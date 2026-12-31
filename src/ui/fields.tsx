import React, { useRef } from "react";
import { Button, Dropdown, Space, Table, Tooltip } from "antd";
import {
  DeleteOutlined,
  HolderOutlined,
  PlusOutlined,
  UpOutlined,
  DownOutlined,
  MoreOutlined,
  CopyOutlined,
} from "@ant-design/icons";
import {
  type Source,
  type Snapshot,
  type Field,
  fieldsOf,
} from "../core/types";
import { session } from "../core/session";
import { maxFieldKey } from "../core/validation";
import { identity } from "../core/identity";
import { useEditing } from "./editing";
import { usePointerSort } from "./sortable";
import { Entry, TypeSelect } from "./inputs";
import { DisplayDefinitionEditor } from "./display-definition-editor";
export function ModifierButtons({
  field,
  onChange,
}: {
  field: Field;
  onChange: (field: Field) => void;
}) {
  return (
    <Space size={3} className="modifiers">
      <Tooltip title={field.array ? "配列を解除" : "配列にする"}>
        <Button
          size="small"
          type={field.array ? "primary" : "text"}
          aria-label="配列"
          aria-pressed={!!field.array}
          onClick={() => onChange({ ...field, array: !field.array })}
        >
          [ ]
        </Button>
      </Tooltip>
      <Tooltip title={field.nullable ? "nullを許可しない" : "nullを許可する"}>
        <Button
          size="small"
          type={field.nullable ? "primary" : "text"}
          aria-label="nullを許可"
          aria-pressed={!!field.nullable}
          onClick={() => onChange({ ...field, nullable: !field.nullable })}
        >
          ?
        </Button>
      </Tooltip>
    </Space>
  );
}
export function FieldEditor({
  source,
  snapshot,
}: {
  source: Source;
  snapshot: Snapshot;
}) {
  const fields = fieldsOf(source);
  const base = source.data.custom ? ["custom", "fields"] : ["fields"];
  const set = (i: number, f: Field) =>
    session.update(source.id, [...base, i], f, "項目の定義を編集");
  const move = (from: number, to: number) => {
    if (
      from < 0 ||
      from >= fields.length ||
      to < 0 ||
      to >= fields.length ||
      from === to
    )
      return;
    const next = [...fields];
    next.splice(to, 0, next.splice(from, 1)[0]);
    session.update(source.id, base, next, "項目を並べ替え");
  };
  const root = useRef<HTMLDivElement>(null);
  const editing = useEditing(root, fields.map(identity), {
    context: source.id,
  });
  const add = (index?: number) =>
    editing.run(() => ({
      focus: identity(session.addField(source.id, index)),
    }));
  const remove = (index: number) =>
    editing.run(
      () => session.removeField(source.id, index),
      [identity(fields[index])],
    );
  usePointerSort(root, (_, from, to) =>
    move(
      fields.findIndex((f) => identity(f) === from),
      fields.findIndex((f) => identity(f) === to),
    ),
  );
  return (
    <div ref={root}>
      <div
        className="definition-table"
        data-motion-layout="definition-frame"
        data-motion-size="height"
      >
        <Table
          size="small"
          pagination={false}
          rowKey={(field) => identity(field)}
          dataSource={fields}
          scroll={{ x: 620 }}
          onRow={(field) =>
            ({
              "data-sort-group": "fields",
              "data-sort-key": identity(field),
              "data-sort-anchor": "",
            }) as any
          }
          columns={[
            {
              title: "",
              width: 38,
              render: (_, _f, i) => (
                <span
                  className="drag-handle"
                  data-sort-handle="fields"
                  aria-label="項目を移動"
                >
                  <HolderOutlined />
                </span>
              ),
            },
            {
              title: "名前",
              dataIndex: "name",
              width: 210,
              render: (name, _, i) => (
                <Entry
                  value={name}
                  label={`項目${i + 1}の名前`}
                  onCommit={(v) => session.renameField(source.id, i, v)}
                />
              ),
            },
            {
              title: "型",
              width: 210,
              render: (_, f, i) => (
                <TypeSelect
                  snapshot={snapshot}
                  value={f.type}
                  onChange={(v) => set(i, { ...f, type: v })}
                />
              ),
            },
            {
              title: "形",
              width: 100,
              render: (_, f, i) => (
                <ModifierButtons field={f} onChange={(v) => set(i, v)} />
              ),
            },
            {
              title: "番号",
              width: 80,
              render: (_, f, i) => (
                <Entry
                  value={f.key ?? i}
                  label={`項目${i + 1}の番号`}
                  numeric
                  onCommit={(v) => {
                    const trimmed = v.trim();
                    if (!/^\d+$/.test(trimmed))
                      throw new Error("シリアライズ番号は0以上の整数を入力してください。");
                    const n = Number(trimmed);
                    if (!Number.isSafeInteger(n) || n > maxFieldKey)
                      throw new Error(`シリアライズ番号は0〜${maxFieldKey}の整数を入力してください。`);
                    set(i, { ...f, key: n });
                  }}
                />
              ),
            },
            {
              title: "",
              width: 48,
              render: (_, _f, i) => (
                <Dropdown
                  trigger={["click"]}
                  menu={{
                    items: [
                      { key: "copy", label: "複製", icon: <CopyOutlined /> },
                      {
                        key: "up",
                        label: "上へ",
                        icon: <UpOutlined />,
                        disabled: i === 0,
                      },
                      {
                        key: "down",
                        label: "下へ",
                        icon: <DownOutlined />,
                        disabled: i === fields.length - 1,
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
                    aria-label={`項目${i + 1}の操作`}
                    icon={<MoreOutlined />}
                  />
                </Dropdown>
              ),
            },
          ]}
        />
        <div className="definition-add" data-motion-layout="definition-add">
          <Button type="dashed" icon={<PlusOutlined />} onClick={() => add()}>
            フィールドを追加
          </Button>
        </div>
      </div>
      {source.data?.kind === "schema" && (
        <DisplayDefinitionEditor
          key={`${identity(session.getState().project)}:${source.id}`}
          source={source}
        />
      )}
    </div>
  );
}
