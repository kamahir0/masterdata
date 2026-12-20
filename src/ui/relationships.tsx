import React, { useRef } from "react";
import { identity } from "../core/identity";
import { DefinitionItem } from "./definition-item";
import { useEditing } from "./editing";
import { SearchSelect } from "./search-select";
import { Button, Card, Select, Space, Switch, Typography } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import { type Snapshot, type Source, fieldsOf, isObject, tables } from "../core/types";
import { session } from "../core/session";
import { Entry } from "./inputs";
import {
  defaultNamespaces,
  effectiveNamespace,
  sourceFolder,
} from "../core/namespaces";
import { isMaster, masterUsages } from "../core/master-values";
export function Relationships({
  source,
  snapshot,
  onUsage,
}: {
  source: Source;
  snapshot: Snapshot;
  onUsage: (source: string, row: number, column: string) => void;
}) {
  const usages = isMaster(source) ? masterUsages(snapshot, source.data.table) : [];
  const fields = fieldsOf(source).map((f) => ({
    value: f.name,
    label: `${f.name} · ${f.type}`,
  }));
  const rawReferences: any[] = Array.isArray(source.data?.references)
    ? source.data.references
    : [];
  const references = rawReferences
    .map((ref, rawIndex) => ({ ref, rawIndex }))
    .filter(
      (entry): entry is { ref: Record<string, any>; rawIndex: number } =>
        isObject(entry.ref),
    );
  const rawSecondary: any[] = Array.isArray(source.data?.secondaryKeys)
    ? source.data.secondaryKeys
    : [];
  const secondary = rawSecondary
    .map((key, rawIndex) => ({ key, rawIndex }))
    .filter(
      (entry): entry is { key: Record<string, any>; rawIndex: number } =>
        isObject(entry.key),
    );
  const setRefs = (next: any[]) =>
    session.update(source.id, ["references"], next, "参照を編集");
  const refRoot = useRef<HTMLDivElement>(null),
    keyRoot = useRef<HTMLDivElement>(null);
  const refEditing = useEditing(
    refRoot,
    references.map(({ ref }) => identity(ref)),
    {
      context: source.id,
    },
  );
  const keyEditing = useEditing(
    keyRoot,
    secondary.map(({ key }) => identity(key)),
    {
      context: source.id,
    },
  );
  return (
    <div className="relationships editor-scroll">
      {source.data.kind !== "masterValue" && <>
      <Card title="主キー" size="small">
        <Typography.Paragraph type="secondary">
          レコードを識別する、重複しない項目の組み合わせです。
        </Typography.Paragraph>
        <Select
          aria-label="主キーの項目"
          mode="multiple"
          showSearch
          optionFilterProp="label"
          style={{ width: "100%" }}
          value={
            Array.isArray(source.data?.primaryKey?.fields)
              ? source.data.primaryKey.fields
              : []
          }
          options={fields}
          onChange={(v) =>
            session.update(
              source.id,
              ["primaryKey"],
              { fields: v },
              "主キーを編集",
            )
          }
        />
      </Card>
      <Card
        title="副キー"
        size="small"
        extra={
          <Button
            size="small"
            type="text"
            icon={<PlusOutlined />}
            onClick={() => {
              const key = { fields: [], nonUnique: true };
              keyEditing.run(() => {
                session.update(
                  source.id,
                  ["secondaryKeys"],
                  [...rawSecondary, key],
                  "副キーを追加",
                );
                return { focus: identity(key) };
              });
            }}
          >
            追加
          </Button>
        }
      >
        <div className="definition-list" ref={keyRoot}>
          {secondary.map(({ key, rawIndex }, i) => (
            <DefinitionItem
              key={identity(key)}
              identity={identity(key)}
              name={<strong>副キー {i + 1}</strong>}
              removeLabel={`副キー${i + 1}を削除`}
              onRemove={() =>
                keyEditing.run(
                  () =>
                    session.update(
                      source.id,
                      ["secondaryKeys"],
                      rawSecondary.filter((_, j) => rawIndex !== j),
                    ),
                  [identity(key)],
                )
              }
            >
              <div className="relationship-row">
                <Select
                  aria-label={`副キー${i + 1}の項目`}
                  mode="multiple"
                  showSearch
                  optionFilterProp="label"
                  value={Array.isArray(key.fields) ? key.fields : []}
                  options={fields}
                  onChange={(fields) =>
                    session.update(
                      source.id,
                      ["secondaryKeys", rawIndex, "fields"],
                      fields,
                    )
                  }
                />
                <Space>
                  <Switch
                    aria-label={`副キー${i + 1}の重複を許可`}
                    size="small"
                    checked={!!key.nonUnique}
                    onChange={(v) =>
                      session.update(
                        source.id,
                        ["secondaryKeys", rawIndex, "nonUnique"],
                        v,
                      )
                    }
                  />
                  <Typography.Text>重複可</Typography.Text>
                </Space>
              </div>
            </DefinitionItem>
          ))}
        </div>
        {!secondary.length && (
          <Typography.Text type="secondary">
            検索に使う項目を必要に応じて追加できます。
          </Typography.Text>
        )}
      </Card>
      </>}
      <Card
        title="別の表への参照"
        size="small"
        extra={
          <Button
            type="text"
            size="small"
            icon={<PlusOutlined />}
            onClick={() => {
              const ref = {
                name: `reference${references.length + 1}`,
                fields: [],
                target: { table: "", fields: [] },
              };
              refEditing.run(() => {
                setRefs([...rawReferences, ref]);
                return { focus: identity(ref) };
              });
            }}
          >
            追加
          </Button>
        }
      >
        <div className="definition-list" ref={refRoot}>
          {references.map(({ ref, rawIndex }, i) => (
            <DefinitionItem
              key={identity(ref)}
              identity={identity(ref)}
              removeLabel={`参照${i + 1}を削除`}
              onRemove={() =>
                refEditing.run(
                  () => setRefs(rawReferences.filter((_, j) => rawIndex !== j)),
                  [identity(ref)],
                )
              }
              name={
                <Entry
                  value={ref.name}
                  label={`参照${i + 1}の名前`}
                  onCommit={(v) =>
                    session.update(source.id, ["references", rawIndex, "name"], v)
                  }
                />
              }
            >
              <div className="reference-definition-fields">
                <Select
                  aria-label={`参照${i + 1}の元項目`}
                  mode="multiple"
                  placeholder="この表の項目"
                  options={fields}
                  value={Array.isArray(ref.fields) ? ref.fields : []}
                  onChange={(v) =>
                    session.update(
                      source.id,
                      ["references", rawIndex, "fields"],
                      v,
                    )
                  }
                />
                <span>→</span>
                <SearchSelect
                  aria-label={`参照${i + 1}の表`}
                  showSearch
                  placeholder="参照先の表"
                  options={tables(snapshot).map((t) => ({
                    value: t.name,
                    label: t.name,
                  }))}
                  value={ref.target?.table || undefined}
                  onChange={(v) =>
                    session.update(
                      source.id,
                      ["references", rawIndex, "target"],
                      {
                        table: v,
                        fields: [],
                      },
                    )
                  }
                />
                <Select
                  aria-label={`参照${i + 1}の先項目`}
                  mode="multiple"
                  placeholder="参照先のキー項目"
                  options={(
                    tables(snapshot).find((t) => t.name === ref.target?.table)
                      ?.fields ?? []
                  ).map((f) => ({ value: f.name, label: f.name }))}
                  value={Array.isArray(ref.target?.fields) ? ref.target.fields : []}
                  onChange={(v) =>
                    session.update(
                      source.id,
                      ["references", rawIndex, "target", "fields"],
                      v,
                    )
                  }
                />
              </div>
            </DefinitionItem>
          ))}
        </div>
        {!references.length && (
          <Typography.Text type="secondary">
            {isMaster(source)
              ? "マスター値の項目から別テーブルのレコードを参照できます。"
              : "表同士の外部キー参照を定義して、関連するレコードを連携できます。"}
          </Typography.Text>
        )}
      </Card>
      {isMaster(source) && (
        <Card title="この定義の値を使うセル" size="small">
          {usages.length ? (
            <div className="usage-list">
              {usages.map((usage) => (
                <button
                  type="button"
                  key={JSON.stringify([usage.source.id, usage.row, usage.column])}
                  className="usage-link"
                  onClick={() => onUsage(usage.source.id, usage.row, usage.column)}
                >
                  <span className="usage-link-path">
                    {usage.source.path} · {usage.row + 1} 行 · {usage.column}（キー{" "}
                    {String(usage.key)}）
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <Typography.Text type="secondary">
              利用しているセルはありません。
            </Typography.Text>
          )}
        </Card>
      )}
      <Card title="コード生成" size="small">
        <div className="codegen-field">
          <label className="codegen-label">C#の型名</label>
          <Entry
            value={source.data.csharpName ?? ""}
            label="C#の型名"
            placeholder={isMaster(source) ? "定義名から自動生成" : "表名から自動生成"}
            onCommit={(v) => {
              const trimmed = v.trim();
              session.change("C#の型名を編集", (s) => ({
                ...s,
                sources: s.sources.map((item) => {
                  if (item.id !== source.id) return item;
                  const data = { ...item.data };
                  if (trimmed) data.csharpName = trimmed;
                  else delete data.csharpName;
                  return { ...item, raw: undefined, data };
                }),
              }));
            }}
          />
          <div className="codegen-namespace">
            <span>生成先の名前空間</span>
            <code>
              {effectiveNamespace(
                snapshot.config.namespaces ?? defaultNamespaces,
                sourceFolder(source.path),
              )}
            </code>
          </div>
        </div>
      </Card>
    </div>
  );
}
