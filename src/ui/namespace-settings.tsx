import React, { useState } from "react";
import { Button, Card, Input, Modal, Switch, Tooltip } from "antd";
import { FolderOutlined, SearchOutlined, UndoOutlined } from "@ant-design/icons";
import type { Snapshot } from "../core/types";
import {
  defaultNamespaces,
  effectiveNamespace,
  folderChain,
  included,
  namespaceError,
  sourceFolder,
} from "../core/namespaces";
import { session } from "../core/session";
import { Entry } from "./inputs";

export function NamespaceSettings({ snapshot }: { snapshot: Snapshot }) {
  const ns = snapshot.config.namespaces ?? defaultNamespaces;
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState<{
    folder: string;
    blocked: string[];
  } | null>(null);
  const folders = [
    ...new Set(
      [
        ...snapshot.folders,
        ...snapshot.sources.map((s) => sourceFolder(s.path)),
      ].flatMap(folderChain),
    ),
  ].sort((a, b) => {
    const pa = a.split("/");
    const pb = b.split("/");
    const len = Math.min(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      if (pa[i] !== pb[i]) return pa[i].localeCompare(pb[i]);
    }
    return pa.length - pb.length;
  });
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? folders.filter((path) => path.toLowerCase().includes(needle))
    : folders;
  const update = (change: Partial<typeof ns>) =>
    session.change("C#の名前空間を編集", (s) => ({
      ...s,
      config: {
        ...s.config,
        namespaces: {
          ...(s.config.namespaces ?? defaultNamespaces),
          ...change,
        },
      },
    }));
  function toggle(folder: string, on: boolean, blocked: string[] = []) {
    const paths = on ? [...blocked, folder] : [folder];
    const nextFolders = {
      ...ns.folders,
      ...Object.fromEntries(paths.map((path) => [path, on])),
    };
    update({ folders: nextFolders });
    setConfirming(null);
  }
  return (
    <Card size="small" title="C#の名前空間">
      <div className="namespace-settings">
        <div className="namespace-field">
          <label className="namespace-label">ルート名前空間</label>
          <Entry
            label="ルート名前空間"
            value={ns.root}
            onCommit={(root) => {
              const error = namespaceError({ ...ns, root }, "");
              if (error) throw new Error(error);
              update({ root });
            }}
          />
        </div>
        <div className="namespace-default-row">
          <div>
            <div className="namespace-default-title">フォルダ構成を既定で反映</div>
            <div className="namespace-default-hint">
              未設定のフォルダをC#の名前空間階層へ含めます。
            </div>
          </div>
          <Switch
            aria-label="フォルダ構成を既定で反映"
            checked={ns.useFolders}
            onChange={(useFolders) => update({ useFolders })}
          />
        </div>
        {folders.length > 0 && (
          <div className="namespace-folders-section">
            <div className="namespace-folders-header">
              <span className="namespace-label">フォルダごとの設定</span>
              <span className="namespace-folders-count">{folders.length} フォルダ</span>
            </div>
            {folders.length > 6 && (
              <Input
                size="small"
                allowClear
                aria-label="フォルダを絞り込み"
                placeholder="フォルダを絞り込み"
                prefix={<SearchOutlined />}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            )}
            <div className="namespace-tree" role="list" aria-label="フォルダの名前空間設定">
              {visible.map((path) => {
                const chain = folderChain(path);
                const depth = chain.length - 1;
                const segment = path.split("/").pop() ?? path;
                const blocked = chain.slice(0, -1).filter((p) => !included(ns, p));
                const active = !blocked.length && included(ns, path);
                const overridden = Object.hasOwn(ns.folders, path);
                const effective = effectiveNamespace(ns, path);
                const error = namespaceError(ns, path);
                return (
                  <div
                    key={path}
                    role="listitem"
                    data-namespace-folder={path}
                    className={`namespace-row${active ? " is-active" : ""}${blocked.length ? " is-blocked" : ""}${error ? " has-error" : ""}`}
                    style={{ paddingLeft: 10 + depth * 16 }}
                  >
                    <div className="namespace-row-main">
                      <div className="namespace-row-name">
                        <FolderOutlined className="namespace-folder-icon" aria-hidden />
                        <span className="namespace-folder-segment" title={path}>
                          {segment}
                        </span>
                        {blocked.length > 0 && (
                          <span className="namespace-pill is-muted">
                            {blocked[0]} がOFF
                          </span>
                        )}
                        {overridden && !blocked.length && (
                          <span className="namespace-pill">個別</span>
                        )}
                      </div>
                      <code className="namespace-effective">{effective}</code>
                      {error && (
                        <div className="namespace-error" role="alert">
                          {error}
                        </div>
                      )}
                    </div>
                    <div className="namespace-row-controls">
                      {overridden && (
                        <Tooltip title="プロジェクトの既定に戻す">
                          <Button
                            type="text"
                            size="small"
                            className="namespace-reset"
                            aria-label={`${path}を既定に戻す`}
                            icon={<UndoOutlined />}
                            onClick={() => {
                              const nextFolders = { ...ns.folders };
                              delete nextFolders[path];
                              update({ folders: nextFolders });
                            }}
                          />
                        </Tooltip>
                      )}
                      <Switch
                        size="small"
                        aria-label={`${path}を名前空間に含める`}
                        checked={active}
                        onChange={(on) =>
                          on && blocked.length
                            ? setConfirming({ folder: path, blocked })
                            : toggle(path, on)
                        }
                      />
                    </div>
                  </div>
                );
              })}
              {!visible.length && (
                <div className="namespace-empty">一致するフォルダがありません</div>
              )}
            </div>
          </div>
        )}
      </div>
      <Modal
        title="親フォルダもONにしますか？"
        open={!!confirming}
        okText="まとめてONにする"
        cancelText="キャンセル"
        onCancel={() => setConfirming(null)}
        onOk={() =>
          confirming && toggle(confirming.folder, true, confirming.blocked)
        }
      >
        「{confirming?.blocked.join("、")}
        」をONにすると、生成先は{" "}
        <code>
          {[ns.root, ...(confirming?.folder.split("/") ?? [])].join(".")}
        </code>{" "}
        になります。親を共有する他のフォルダにも反映されます。
      </Modal>
    </Card>
  );
}
