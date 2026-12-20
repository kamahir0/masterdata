import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { captureTarget, resolveTarget, type EditTarget } from "./core/cursor";
import {
  App as AntApp,
  Alert,
  Badge,
  Button,
  Card,
  Collapse,
  ConfigProvider,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Progress,
  Result,
  Space,
  Spin,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme as antTheme,
} from "antd";
import jaJP from "antd/locale/ja_JP";
import { Provider as ComponentMotionProvider } from "@rc-component/motion";
import {
  CheckCircleOutlined,
  CloseOutlined,
  CodeOutlined,
  DatabaseOutlined,
  ExclamationCircleOutlined,
  FolderOpenOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  RocketOutlined,
  SettingOutlined,
  ControlOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { session } from "./core/session";
import { identity } from "./core/identity";
import {
  type BuildResult,
  type LoadedProject,
  type Problem,
  type Source,
  tables,
  typeKind,
  text,
} from "./core/types";
import { Explorer, SourceIcon } from "./ui/explorer";
import { GridEditor } from "./ui/grid";
import { MasterValueEditor } from "./ui/master-value-editor";
import { TypeEditor } from "./ui/type-editor";
import { Relationships } from "./ui/relationships";
import { FieldEditor } from "./ui/fields";
import { NestedEditor, type Cursor } from "./ui/nested";
import {
  EditorSettings,
  useEditorPreferences,
  type EditorPreferences,
} from "./ui/editor-settings";
import { workbenchThemes, workbenchMetrics } from "./ui/design-tokens";
import { ExplorerResize } from "./ui/explorer-resize";
import { sourceKind, kindBadges } from "./ui/source-icon";
import {
  isBrowser,
  browserSupport,
  reauthorizeAccess,
  browserStatus,
  openRecent,
} from "./browser/runtime";
import { BrowserRecovery } from "./browser/recovery";
import appIcon from "../assets/icon.svg";
import { WelcomeScreen } from "./ui/welcome-screen";
import { WorkbenchToolbar } from "./ui/workbench-toolbar";
import { NewProjectModal } from "./ui/new-project-modal";
import type { FileOperations } from "./ui/file-context-menu";
import { FileTabs } from "./ui/file-tabs";
import { CloseFileDialog } from "./ui/close-file";
import { Settings } from "./ui/settings";
import { Entry } from "./ui/inputs";
import { EditorBoundary } from "./ui/editor-boundary";
import { quickTransition, easeOutExpoCss, resultTransition } from "./ui/motion";
function SourceText({ source }: { source: Source }) {
  const readText = () => session.sourceText(source);
  const [draft, setDraft] = useState(readText);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    if (!changed) setDraft(readText());
  }, [source]);
  const apply = () => {
    if (changed) {
      session.raw(source.id, draft);
      setChanged(false);
    }
  };
  return (
    <div className="source-editor">
      <div className="source-editor-toolbar">
        <Typography.Text type="secondary">
          YAMLソース · 変更は通常のUndoで戻せます
        </Typography.Text>
        <Button
          type={changed ? "primary" : "default"}
          onClick={apply}
          disabled={!changed}
        >
          編集を反映
        </Button>
      </div>
      {source.syntaxError && (
        <Alert
          type="error"
          showIcon
          banner
          title="YAML構文エラーのためソース表示になっています"
          description={source.syntaxError}
        />
      )}
      <Input.TextArea
        aria-label="YAMLソース"
        value={draft}
        spellCheck={false}
        onChange={(e) => {
          const next = e.target.value;
          const isChanged = next !== readText();
          setDraft(next);
          setChanged(isChanged);
          window.desktop?.dirty(isChanged || session.dirty);
        }}
        onBlur={apply}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") apply();
        }}
      />
    </div>
  );
}
function Workspace({
  preferences,
  setPreferences,
  reduced,
  palette,
}: {
  preferences: EditorPreferences;
  setPreferences: React.Dispatch<React.SetStateAction<EditorPreferences>>;
  reduced: boolean;
  palette: (typeof workbenchThemes)[keyof typeof workbenchThemes];
}) {
  const browser = isBrowser();
  const browserRunStatus = useSyncExternalStore(
    browserStatus.subscribe,
    browserStatus.get,
  );
  const setReduced = (next: boolean) =>
    setPreferences((old) => ({ ...old, motion: next ? "off" : "on" }));
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const { snapshot, project, revision } = state;
  const { message, modal } = AntApp.useApp();
  const [active, setActive] = useState("");
  const [opened, setOpened] = useState<string[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [closing, setClosing] = useState<{ id: string; path: string } | null>(
    null,
  );
  const [editorSettings, setEditorSettings] = useState(false);
  const navigation = useRef({ active, opened, preview });
  navigation.current = { active, opened, preview };
  const [tab, setTab] = useState("data");
  const explorerOperations = useRef<FileOperations>(null);
  const [nested, setNested] = useState<
    (EditTarget & { field: Cursor["field"] }) | null
  >(null);
  const nestedPath = nested && resolveTarget(snapshot, nested);
  const cursor: Cursor | null = nested && nestedPath
    ? {
        source: nested.source,
        path: nestedPath,
        field: nested.field,
        key: JSON.stringify([nested.source, ...nested.path]),
      }
    : null;
  const setCursor = (next: Cursor | null) => setNested(next
    ? {
        ...captureTarget(session.getState().snapshot, next.source, next.path),
        field: next.field,
      }
    : null);
  useEffect(() => {
    if (nested && !nestedPath) setNested(null);
  }, [nested, snapshot]);
  const [settings, setSettings] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRequest = useRef<Promise<void> | null>(null);
  const [loading, setLoading] = useState(false);
  const [initialChecking, setInitialChecking] = useState(true);
  const [newOpen, setNewOpen] = useState(false);
  const [profile, setProfile] = useState("");
  useEffect(() => {
    if (profile && !Object.hasOwn(snapshot.config.profiles, profile))
      setProfile("");
  }, [profile, snapshot.config.profiles]);
  const [buildOpen, setBuildOpen] = useState(false);
  const [building, setBuilding] = useState(false);
  const [publishing, setPublishing] = useState(false);
  // Native commands may arrive together before React commits the busy state.
  const outputBusy = useRef(false);
  const [buildResult, setBuildResult] = useState<BuildResult | null>(null);
  const [buildError, setBuildError] = useState("");
  const [publishResult, setPublishResult] = useState<{
    message: string;
    revision: number;
    profile: string;
  } | null>(null);
  const [jump, setJump] = useState<{
    source: string;
    path: (string | number)[];
    nonce: number;
  }>();
  const find = useRef<any>(null);
  const guard = useRef(false);
  const newestRevision = useRef(revision);
  newestRevision.current = revision;
  const source = snapshot.sources.find((s) => s.id === active);
  const dirty = session.dirty;
  useEffect(() => {
    if (
      !preferences.explorer &&
      document.activeElement?.closest(".explorer-container")
    )
      (
        document.querySelector(
          '.file-tab[aria-selected="true"]',
        ) as HTMLElement | null
      )?.focus();
  }, [preferences.explorer]);
  const fail = (error: unknown) => {
    message.error({
      content: error instanceof Error ? error.message : String(error),
      duration: 7,
    });
  };
  const commitActive = () => {
    (document.activeElement as HTMLElement)?.blur?.();
  };
  useEffect(() => {
    const callback = (event: Event) => fail((event as CustomEvent).detail);
    window.addEventListener("masterdata:error", callback);
    return () => window.removeEventListener("masterdata:error", callback);
  }, []);
  useEffect(() => {
    window.desktop?.dirty(dirty);
  }, [dirty, revision]);
  useEffect(() => {
    if (!buildOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (settings || editorSettings || closing || newOpen) return;
      if (
        document.querySelector(
          ".ant-popover:not(.ant-popover-hidden), .ant-modal-wrap:not([style*='display: none'])",
        )
      )
        return;
      setBuildOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [buildOpen, settings, editorSettings, closing, newOpen]);
  useEffect(() => {
    const worker = new Worker(
      new URL("./core/validation-worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = ({ data }) => {
      const current = session.getState();
      if (
        data.token === (current.project?.token ?? "") &&
        data.revision === newestRevision.current
      ) {
        setProblems(data.problems);
        setValidating(false);
      }
    };
    worker.onerror = (event) => {
      setValidating(false);
      fail(event.message);
    };
    const stripForValidation = (snap: typeof snapshot) => ({
      ...snap,
      sources: snap.sources.map(({ formatText: _ft, display: _disp, ...rest }) => rest),
    });
    let lastPosted = "";
    const postCurrent = () => {
      const state = session.getState();
      if (!state.project) return;
      const key = `${state.project.token}:${state.revision}`;
      if (key === lastPosted) {
        setValidating(false);
        return;
      }
      lastPosted = key;
      worker.postMessage({
        token: state.project.token,
        snapshot: stripForValidation(state.snapshot),
        revision: state.revision,
      });
    };
    const unsubscribe = session.subscribe(() => {
      const state = session.getState();
      if (!state.project) {
        lastPosted = "";
        setProblems([]);
        setValidating(false);
        return;
      }
      const key = `${state.project.token}:${state.revision}`;
      if (key === lastPosted) return;
      setValidating(true);
      clearTimeout(timer);
      timer = setTimeout(postCurrent, 180);
    });
    let timer: ReturnType<typeof setTimeout>;
    if (session.getState().project) postCurrent();
    return () => {
      clearTimeout(timer);
      unsubscribe();
      worker.terminate();
    };
  }, []);
  // Commit local input before deciding whether a preview is replaceable.
  const select = (id: string, pin = false) => {
    // Tree / tab activation already blurs the value editor. Keep their new
    // focus so Escape and arrow navigation stay owned by the navigation pane.
    if (!document.activeElement?.closest(".explorer-container, .file-tabs"))
      commitActive();
    const current = session.getState().snapshot;
    const target = current.sources.find((source) => source.id === id);
    if (!target) return;
    const previous = current.sources.find((source) => source.id === preview);
    const keepPrevious = previous && session.dirtySource(previous);
    const permanent = pin || session.dirtySource(target);
    if (!opened.includes(id)) {
      setOpened((old) => {
        const next =
          preview && !keepPrevious ? old.filter((key) => key !== preview) : old;
        const at = preview && !keepPrevious ? old.indexOf(preview) : -1;
        const result = [...next];
        if (at >= 0) result.splice(at, 0, id);
        else result.push(id);
        return result;
      });
      setPreview(permanent ? null : id);
    } else if ((preview === id && permanent) || keepPrevious) setPreview(null);
    setJump(undefined);
    if (id !== active) {
      setActive(id);
      setCursor(null);
      setTab("data");
    }
  };
  useEffect(() => {
    const current = snapshot.sources.find((source) => source.id === preview);
    if (preview && (!current || session.dirtySource(current))) setPreview(null);
  }, [snapshot, preview]);
  const load = (value: LoadedProject | null) => {
    if (!value) return;
    session.load(value);
    setOpened([]);
    setPreview(null);
    setCursor(null);
    setProfile("");
    setBuildResult(null);
    setPublishResult(null);
    setBuildError("");
    setJump(undefined);
    const first =
      value.snapshot.sources.find((s) => s.data?.kind === "schema") ??
      value.snapshot.sources[0];
    if (first) {
      setActive(first.id);
      setOpened([first.id]);
      setPreview(first.id);
    } else setActive("");
  };
  useEffect(() => {
    window.desktop
      ?.initial()
      .then(load)
      .catch(fail)
      .finally(() => setInitialChecking(false));
  }, []);
  async function save(scope: boolean | string = false, report = true) {
    // A queued Save All (including close confirmation) must observe the first
    // acknowledgement and then capture newer drafts, never silently skip them.
    const waited = Boolean(savingRequest.current);
    while (savingRequest.current) await savingRequest.current;
    // A naming blur can open a new file. Choose the scope after that selection commits.
    flushSync(commitActive);
    const current = session.getState();
    if (!current.project) return;
    const currentSource = current.snapshot.sources.find(
      (source) => source.id === navigation.current.active,
    );
    const ids =
      typeof scope === "string"
        ? [scope]
        : scope
          ? undefined
          : currentSource
            ? [currentSource.id]
            : [];
    if (ids && !ids.length) return;
    if (waited) {
      const stillDirty = ids
        ? ids.some((id) => {
            const s = current.snapshot.sources.find((item) => item.id === id);
            return s ? session.dirtySource(s) : session.dirty;
          })
        : session.dirty;
      if (!stillDirty) return;
    }
    const request = (async () => {
      setSaving(true);
      try {
        const captured = current.snapshot;
        const result = await window.desktop.save({
          token: current.project!.token,
          files: session.files(ids),
          folders: session.saveFolders(captured, ids),
          config: session.saveConfig(captured, ids),
        });
        session.acceptSave(result, captured, ids);
        message.success("保存しました");
      } catch (error) {
        if (report) fail(error);
        throw error;
      } finally {
        setSaving(false);
      }
    })();
    savingRequest.current = request;
    try {
      await request;
    } finally {
      if (savingRequest.current === request) savingRequest.current = null;
    }
  }
  function removeTab(id: string) {
    // A queued close can finish after the user has opened another file.
    const current = navigation.current;
    const remaining = current.opened.filter(
      (key) =>
        key !== id &&
        session.getState().snapshot.sources.some((source) => source.id === key),
    );
    setOpened(remaining);
    if (current.preview === id) setPreview(null);
    if (current.active === id) {
      requestAnimationFrame(() => {
        const next =
          document.querySelector<HTMLElement>(
            '.file-tab[aria-selected="true"]',
          ) ?? document.querySelector<HTMLElement>(".main-area");
        next?.focus();
      });

      const index = current.opened.indexOf(id);
      setActive(remaining[Math.min(index, remaining.length - 1)] ?? "");
      setCursor(null);
      setTab("data");
      setJump(undefined);
    }
  }
  async function closeTab(id: string) {
    if (!id || guard.current) return;
    const projectToken = session.getState().project?.token;
    try {
      while (savingRequest.current) await savingRequest.current;
    } catch {
      return;
    }
    if (guard.current || projectToken !== session.getState().project?.token)
      return;
    commitActive();
    const current = session
      .getState()
      .snapshot.sources.find((source) => source.id === id);
    if (current && session.dirtySource(current)) {
      guard.current = true;
      setClosing({ id, path: current.path });
    } else removeTab(id);
  }
  const finishClose = () => {
    setClosing(null);
    guard.current = false;
  };
  async function guarded(action: () => Promise<void> | void, windowClose = false) {
    if (guard.current) return;
    commitActive();
    if (!session.dirty) {
      try {
        while (savingRequest.current) await savingRequest.current;
      } catch {
        return;
      }
      commitActive();
      if (session.dirty) return guarded(action, windowClose);
      await action();
      return;
    }
    guard.current = true;
    const instance = modal.confirm({
      // Keep action buttons in place from the first frame, including in WebKit.
      transitionName: "ant-fade",
      title: windowClose ? "変更内容を保存しますか？" : "変更を保存しますか？",
      content: windowClose
        ? "保存せずに閉じると、変更内容は失われます。"
        : "未保存の変更があります。保存してから続けるか、今回の変更を破棄できます。",
      okText: windowClose ? "保存" : "保存して続ける",
      okButtonProps: windowClose ? { "aria-label": "保存" } : undefined,
      cancelText: "キャンセル",
      keyboard: true,
      focusable: { autoFocusButton: windowClose ? "cancel" : "ok" },
      onOk: async () => {
        try {
          await save(true);
          commitActive();
          if (session.dirty) {
            const error = new Error("保存中に変更が追加されました。入力を確認して再度保存してください。");
            fail(error);
            throw error;
          }
          guard.current = false;
          await action();
        } catch {
          throw new Error("保存できませんでした。入力は保持しています。");
        }
      },
      onCancel: () => {
        guard.current = false;
      },
      footer: (_, { OkBtn, CancelBtn }) => (
        <Space>
          <Button
            danger
            onClick={async () => {
              if (savingRequest.current) return;
              guard.current = false;
              instance.destroy();
              await action();
            }}
          >
            {windowClose ? "保存しない" : "破棄して続ける"}
          </Button>
          <CancelBtn />
          <OkBtn />
        </Space>
      ),
    });
  }
  async function open() {
    await guarded(async () => {
      setLoading(true);
      try {
        load(await window.desktop.open());
      } catch (error) {
        fail(error);
      } finally {
        setLoading(false);
      }
    });
  }
  async function sample() {
    await guarded(async () => {
      setLoading(true);
      try {
        load(await window.desktop.sample());
      } catch (error) {
        fail(error);
      } finally {
        setLoading(false);
      }
    });
  }
  async function build() {
    if (browser || outputBusy.current) return;
    commitActive();
    const current = session.getState();
    if (!current.project) return;
    outputBusy.current = true;
    setBuilding(true);
    setBuildOpen(true);
    setBuildError("");
    const buildToken = current.project.token;
    try {
      const nextResult = await window.desktop.build(
        buildToken,
        current.snapshot,
        Object.hasOwn(current.snapshot.config.profiles, profile)
          ? profile
          : "",
        current.revision,
      );
      if (session.getState().project?.token !== buildToken) return;
      setBuildResult(nextResult);
      message.success("Buildが完了しました");
    } catch (error) {
      if (session.getState().project?.token !== buildToken) return;
      setBuildError(error instanceof Error ? error.message : String(error));
    } finally {
      outputBusy.current = false;
      setBuilding(false);
    }
  }
  async function publish() {
    if (browser || !project || !buildResult || outputBusy.current) return;
    outputBusy.current = true;
    const publishToken = project.token;
    const publishedBuild = buildResult;
    setPublishing(true);
    setBuildOpen(true);
    setPublishResult(null);
    setBuildError("");
    try {
      const result = await window.desktop.publish(
        publishToken,
        session.getState().snapshot.config.publish,
      );
      if (session.getState().project?.token !== publishToken) return;
      setPublishResult({
        message: result,
        revision: publishedBuild.revision,
        profile: publishedBuild.profile,
      });
      message.success({ content: result, duration: 7 });
    } catch (error) {
      if (session.getState().project?.token !== publishToken) return;
      setBuildError(error instanceof Error ? error.message : String(error));
    } finally {
      outputBusy.current = false;
      setPublishing(false);
    }
  }
  const actions = useRef({ open, save, build, guarded, closeTab, active });
  actions.current = { open, save, build, guarded, closeTab, active };
  useEffect(
    () =>
      window.desktop?.onCommand((command) => {
        if (command === "close") {
          void actions.current.guarded(() => window.desktop.close(), true);
          return;
        }
        if (command === "busy-close") {
          message.info("保存・生成処理が完了するまでお待ちください。");
          return;
        }
        // Native menu shortcuts must not mutate background tabs or undo history
        // while a modal dialog (e.g. display script editor or new project) is open.
        // CloseFileDialog explicitly tolerates native Undo/Redo while pending,
        // so only non-close modals block undo/redo while any modal blocks tab/file actions.
        // Note: .ant-modal-wrap is position:fixed so offsetParent is always null.
        const openModals = Array.from(
          document.querySelectorAll<HTMLElement>(".ant-modal-wrap"),
        ).filter((el) => {
          const style = getComputedStyle(el);
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            el.getBoundingClientRect().width > 0
          );
        });
        const hasBlockingModal = openModals.some(
          (el) => !el.querySelector(".close-file-dialog"),
        );
        const hasCloseDialog = openModals.length > 0 && !hasBlockingModal;
        if (hasBlockingModal) return;
        if (hasCloseDialog && command !== "undo" && command !== "redo") return;
        if (command === "open") void actions.current.open();
        if (!browser && command === "new")
          void actions.current.guarded(() => setNewOpen(true));
        if (command === "save") void actions.current.save().catch(() => {});
        if (command === "save-all")
          void actions.current.save(true).catch(() => {});
        if (command === "close-file")
          void actions.current.closeTab(actions.current.active);
        if (command === "explorer")
          setPreferences((old) => ({ ...old, explorer: !old.explorer }));
        if (command === "editor-settings") setEditorSettings(true);
        if (!browser && command === "build-results") setBuildOpen(true);
        if (!browser && command === "build") void actions.current.build();
        if (command === "undo") {
          commitActive();
          session.undo();
        }
        if (command === "redo") {
          commitActive();
          session.redo();
        }
        if (command === "find") find.current?.focus();
        if (command === "problems") setProblemsOpen((old) => !old);
      }),
    [],
  );
  const jumpTo = (problem: Pick<Problem, "source" | "path">) => {
    select(problem.source);
    const target = session
      .getState()
      .snapshot.sources.find((s) => s.id === problem.source);
    if (target?.syntaxError) setTab("source");
    else if (target?.data?.kind === "masterValue")
      setTab(problem.path[0] === "references" ? "relations" : "data");
    else if (target?.data?.kind === "type") setTab("data");
    else if (problem.path[0] === "fields") setTab("fields");
    else if (
      ["primaryKey", "secondaryKeys", "references"].includes(
        String(problem.path[0]),
      )
    )
      setTab("relations");
    else if (problem.path[0] === "records") setTab("data");
    setJump({ source: problem.source, path: problem.path, nonce: Date.now() });
  };
  const navigateTo = (id: string, row?: number, field?: string) => {
    if (row !== undefined) {
      jumpTo({
        source: id,
        path: field ? ["records", row, field] : ["records", row],
      });
    } else {
      select(id);
    }
  };
  const title =
    source?.data?.kind === "type" ? source.data.name : source?.data?.table;
  const rawTabs = source?.data?.kind === "masterValue" ? [
    { key: "data", label: "値" }, { key: "relations", label: "定義設定" }, { key: "source", label: "ソース", icon: <CodeOutlined /> },
  ] :
    source?.data?.kind === "type"
      ? [
          { key: "data", label: "型の定義" },
          { key: "source", label: "ソース", icon: <CodeOutlined /> },
        ]
      : [
          { key: "data", label: "データ" },
          { key: "fields", label: "フィールド" },
          { key: "relations", label: "キーと参照" },
          { key: "source", label: "ソース", icon: <CodeOutlined /> },
        ];
  const tabs = source?.syntaxError
    ? rawTabs.map((item) => ({ ...item, disabled: item.key !== "source" }))
    : rawTabs;
  const activeEditorTab = source?.syntaxError ? "source" : tab;
  return (
    <div className="application">
      <header className="titlebar">
        <div className="brand">
          <span className="brand-mark">
            <img src={appIcon} alt="" />
          </span>
          <strong>MasterData</strong>
          {project && (
            <>
              <span className="brand-divider" />{" "}
              <span className="window-project">{snapshot.config.name}</span>
            </>
          )}
        </div>
        <Space className="titlebar-controls">
          <Tooltip title="エディター設定">
            <Button
              type="text"
              aria-label="エディター設定"
              icon={<SettingOutlined />}
              onClick={() => setEditorSettings(true)}
            />
          </Tooltip>
          {project && (
            <Tooltip title="プロジェクト設定">
              <Button
                type="text"
                aria-label="プロジェクト設定"
                icon={<ControlOutlined />}
                onClick={() => setSettings(true)}
              />
            </Tooltip>
          )}
        </Space>
      </header>
      {project ? (
        <>
          <WorkbenchToolbar
            browser={browser}
            explorer={preferences.explorer}
            onToggleExplorer={() =>
              setPreferences((old) => ({
                ...old,
                explorer: !old.explorer,
              }))
            }
            onOpen={open}
            saving={saving}
            canSave={!!source}
            onSave={() => void save().catch(() => {})}
            onSaveAll={() => void save(true).catch(() => {})}
            onReauthorize={() =>
              void reauthorizeAccess()
                .then((granted) => {
                  if (granted)
                    message.success(
                      "フォルダへのアクセスを許可しました。入力を確認して保存してください。",
                    );
                })
                .catch(fail)
            }
            dirty={dirty}
            undoLabel={state.past.at(-1)?.label}
            canUndo={!!state.past.length}
            canRedo={!!state.future.length}
            onUndo={() => {
              commitActive();
              session.undo();
            }}
            onRedo={() => {
              commitActive();
              session.redo();
            }}
            profile={profile}
            profiles={Object.keys(snapshot.config.profiles)}
            onProfileChange={setProfile}
            building={building}
            publishing={publishing}
            buildError={buildError}
            onBuild={build}
            onShowBuild={() => setBuildOpen(true)}
          />
          <div className="workspace">
            <div
              className={`explorer-container ${preferences.explorer ? "" : "explorer-collapsed"}`}
              style={{
                width: preferences.explorer
                  ? `min(${preferences.explorerWidth}px, max(180px, calc(100vw - 520px)))`
                  : 0,
              }}
              inert={!preferences.explorer}
              aria-hidden={!preferences.explorer}
            >
              <Explorer
                ref={explorerOperations}
                key={project.token}
                snapshot={snapshot}
                saved={state.saved}
                active={active}
                onSelect={select}
                fail={fail}
              />
            </div>
            {preferences.explorer && (
              <ExplorerResize
                value={preferences.explorerWidth}
                update={(width) =>
                  setPreferences((p) => ({ ...p, explorerWidth: width }))
                }
              />
            )}
            <main className="main-area" tabIndex={-1}>
              <div className="editor-surface">
                <FileTabs
                  sources={opened
                    .map((id) => snapshot.sources.find((s) => s.id === id))
                    .filter((s): s is Source => !!s)}
                  active={active}
                  preview={preview}
                  wrap={preferences.tabLayout === "wrap"}
                  reduced={reduced}
                  dirty={(source) => session.dirtySource(source)}
                  select={select}
                  pin={(id) => select(id, true)}
                  close={closeTab}
                  fail={fail}
                  operations={{
                    rename: (path) => {
                      setPreferences((p) => ({ ...p, explorer: true }));
                      explorerOperations.current?.rename(path);
                    },
                    remove: (paths) => explorerOperations.current?.remove(paths),
                  }}
                />
                {source ? (
                  <>
                    <div className="editor-heading">
                      <div
                        className="editor-title"
                        data-source-kind={sourceKind(source)}
                      >
                        <Tag className="source-kind-label">
                          {kindBadges[sourceKind(source)]}
                        </Tag>
                        <span className="source-badge">
                          <SourceIcon source={source} />
                        </span>
                        <Entry
                          value={title ?? source.path.split("/").at(-1)}
                          label="定義名"
                          onCommit={(name) =>
                            session.renameDeclaration(source.id, name)
                          }
                        />
                      </div>
                      <Tabs
                        className="editor-tabs"
                        activeKey={activeEditorTab}
                        onChange={(value) => {
                          commitActive();
                          setTab(value);
                          setCursor(null);
                        }}
                        items={tabs}
                      />
                    </div>
                    <section className="editor-content">
                      <EditorBoundary
                        key={`${active}:${tab}`}
                        revision={revision}
                        onSource={() => setTab("source")}
                      >
                        {tab === "source" || source.syntaxError ? (
                          <>
                            <SourceText key={source.id} source={source} />
                          </>
                        ) : source.data?.kind === "type" ? (
                          <TypeEditor source={source} snapshot={snapshot} />
                        ) : source.data?.kind === "masterValue" && tab !== "relations" ? (
                          <MasterValueEditor problems={problems} jump={jump} findRef={find} navigate={navigateTo} snapshot={snapshot} source={source} onOpen={setCursor} />
                        ) : tab === "data" ? (
                          <GridEditor
                            key={source.id}
                            source={source}
                            snapshot={snapshot}
                            problems={problems}
                            editDisplay={(schemaId) => { select(schemaId); setTab("fields"); }}
                            onOpen={setCursor}
                            navigate={navigateTo}
                            profile={profile}
                            findRef={find}
                            jump={jump}
                          />
                        ) : tab === "fields" ? (
                          <div className="editor-scroll">
                            <FieldEditor
                              source={
                                tables(snapshot).find(
                                  (t) => t.name === source.data?.table,
                                )?.source ?? source
                              }
                              snapshot={snapshot}
                            />
                          </div>
                        ) : (
                          <Relationships
                            onUsage={(source, row, column) => jumpTo({source, path: ["records", row, column]})}
                            source={
                              tables(snapshot).find(
                                (t) => t.name === source.data?.table,
                              )?.source ?? source
                            }
                            snapshot={snapshot}
                          />
                        )}
                      </EditorBoundary>
                      <EditorBoundary
                        key={`nested:${active}`}
                        revision={revision}
                        onSource={() => {
                          setCursor(null);
                          setTab("source");
                        }}
                      >
                        <NestedEditor
                          reduced={reduced}
                          cursor={cursor}
                          snapshot={snapshot}
                          setCursor={setCursor}
                        />
                      </EditorBoundary>
                    </section>
                  </>
                ) : (
                  <div className="empty-editor">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="左の一覧から表や型を選択してください"
                    />
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => select(session.add("table"))}
                    >
                      テーブルを作成
                    </Button>
                  </div>
                )}
              </div>
              <AnimatePresence initial={false}>
                {problemsOpen && (
                  <motion.section
                    className="problems-panel"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 230, opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={quickTransition}
                  >
                    <div className="problems-heading">
                      <Space>
                        <WarningOutlined />
                        <strong>問題</strong>
                        <Badge
                          count={problems.length}
                          showZero
                          color={
                            problems.length
                              ? palette["danger-fill"]
                              : palette["success-fill"]
                          }
                        />
                        {validating && <Spin size="small" />}
                      </Space>
                      <Button
                        size="small"
                        type="text"
                        icon={<CloseOutlined />}
                        aria-label="問題を閉じる"
                        onClick={() => setProblemsOpen(false)}
                      />
                    </div>
                    <div className="problems-list">
                      {problems.length ? (
                        problems.map((problem, i) => (
                          <button
                            className="problem-item"
                            key={i}
                            onClick={() => jumpTo(problem)}
                          >
                            <ExclamationCircleOutlined />
                            <span>{problem.message}</span>
                            <small>
                              {
                                snapshot.sources.find(
                                  (s) => s.id === problem.source,
                                )?.path
                              }{" "}
                              {problem.path.map(String).join(" › ")}
                            </small>
                          </button>
                        ))
                      ) : (
                        <div className="problems-clear">
                          <CheckCircleOutlined /> 問題は見つかりませんでした
                        </div>
                      )}
                    </div>
                  </motion.section>
                )}
              </AnimatePresence>
            </main>
          </div>
          <footer className="statusbar">
            <button
              type="button"
              aria-expanded={problemsOpen}
              onClick={() => setProblemsOpen(!problemsOpen)}
            >
              {problems.length ? <WarningOutlined /> : <CheckCircleOutlined />}{" "}
              {problems.length} 件の問題
              {validating ? " · 確認中" : ""}
            </button>
            <span>{source?.path ?? snapshot.config.name}</span>
            <Space>
              <span>UTF-8</span>
              <span>YAML</span>
              <button
                type="button"
                aria-pressed={!reduced}
                onClick={() => setReduced(!reduced)}
              >
                {`モーション: ${reduced ? "OFF" : "ON"}`}
              </button>
            </Space>
          </footer>
        </>
      ) : (
        <WelcomeScreen
          checking={initialChecking}
          browser={browser}
          supported={browserSupport()}
          recent={browserRunStatus.recent}
          onOpenRecent={async () => {
            try {
              const proj = await openRecent();
              if (proj) load(proj);
            } catch (e) {
              fail(e);
            }
          }}
          onOpen={open}
          onNew={() => setNewOpen(true)}
          onSample={sample}
        />
      )}
      {loading && (
        <div className="loading-cover">
          <Spin size="large" />
          <span>プロジェクトを読み込んでいます</span>
        </div>
      )}
      <NewProjectModal
        open={newOpen}
        browser={browser}
        onCancel={() => setNewOpen(false)}
        onCreate={async (name) => {
          try {
            const value = await window.desktop.create(name);
            if (value) {
              load(value);
              setNewOpen(false);
            }
          } catch (error) {
            fail(error);
          }
        }}
      />
      <Settings
        open={settings}
        close={() => setSettings(false)}
        snapshot={snapshot}
      />
      <EditorSettings
        open={editorSettings}
        close={() => setEditorSettings(false)}
        value={preferences}
        update={setPreferences}
      />
      {closing && (
        <CloseFileDialog
          key={closing.id}
          name={closing.path}
          cancel={finishClose}
          fail={fail}
          save={async () => {
            await save(closing.id, false);
            const current = session
              .getState()
              .snapshot.sources.find((source) => source.id === closing.id);
            if (current && session.dirtySource(current))
              throw new Error(
                "保存中に変更が追加されました。変更を確認して再度保存してください。",
              );
            removeTab(closing.id);
            finishClose();
          }}
          discard={() => {
            session.discardSource(closing.id);
            removeTab(closing.id);
            finishClose();
          }}
        />
      )}
      {!browser && (
        <Drawer
          title={
            <Space>
              <RocketOutlined aria-hidden="true" /> Build / Publish
            </Space>
          }
          size={570}
          open={buildOpen}
          onClose={() => setBuildOpen(false)}
          afterOpenChange={(open) => {
            if (!open) {
              const active = document.activeElement;
              if (
                !active ||
                active === document.body ||
                active.closest(".ant-drawer:not(.ant-drawer-open)")
              ) {
                document
                  .querySelector<HTMLElement>(".build-controls button")
                  ?.focus({ preventScroll: true });
              }
            }
          }}
        >
          <div className="build-panel">
            <Typography.Paragraph type="secondary">
              現在の編集内容をBuildし、成果物を確認してからPublishで配置します。保存は別の操作です。
            </Typography.Paragraph>
            <Space>
              <Tag color="blue">{profile || "プロファイル未選択"}</Tag>
              {!profile && (
                <Typography.Text type="secondary">
                  タグの絞り込みなし
                </Typography.Text>
              )}
              <Tag>編集 rev.{revision}</Tag>
              {dirty && <Tag color="gold">未保存の変更を含む</Tag>}
            </Space>
            <Button
              type="primary"
              size="large"
              icon={<PlayCircleOutlined aria-hidden="true" />}
              loading={building}
              disabled={publishing}
              onClick={build}
              block
            >
              Buildする
            </Button>
            {building && (
              <div className="build-progress">
                <Spin />
                <Typography.Text>
                  データを検証し、.NETで成果物を生成・確認しています。
                </Typography.Text>
              </div>
            )}
            {publishResult && (
              <motion.div
                key={identity(publishResult)}
                initial={reduced ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={reduced ? { duration: 0 } : resultTransition}
              >
                <Alert
                  type="success"
                  title={`Publish完了 · rev.${publishResult.revision} · ${publishResult.profile || "プロファイル未選択"}`}
                  description={publishResult.message}
                  showIcon
                />
              </motion.div>
            )}
            {buildError && (
              <motion.div
                key={buildError}
                initial={reduced ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={reduced ? { duration: 0 } : resultTransition}
              >
                <Alert
                  type="error"
                  showIcon
                  title="処理を完了できませんでした"
                  description={<pre className="build-error">{buildError}</pre>}
                />
              </motion.div>
            )}
            {buildResult && (
              <>
                <motion.div
                  key={identity(buildResult)}
                  initial={reduced ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={reduced ? { duration: 0 } : resultTransition}
                >
                  <Result
                    status="success"
                    title="成果物を生成しました"
                    subTitle={`${buildResult.tables} テーブル · ${buildResult.records} レコード · ${buildResult.profile || "プロファイル未選択"} · rev.${buildResult.revision}`}
                  />
                </motion.div>
                {(buildResult.revision !== revision ||
                  buildResult.profile !== profile) && (
                  <Alert
                    type="info"
                    title="Build後に編集内容または出力条件が変わっています"
                    description={`以下のPublishは、成功したrev.${buildResult.revision}の成果物を配置します。`}
                  />
                )}
                <Card size="small" title="配置先">
                  <div className="publish-target">
                    <strong>C#</strong>
                    <span>{snapshot.config.publish.csharp || "未設定"}</span>
                  </div>
                  <div className="publish-target">
                    <strong>Binary</strong>
                    <span>{snapshot.config.publish.binary || "未設定"}</span>
                  </div>
                  <Button type="link" onClick={() => setSettings(true)}>
                    出力先を設定
                  </Button>
                </Card>
                <Popconfirm
                  title="成果物を配置しますか？"
                  description="設定した出力先の、MasterDataが管理する成果物を更新します。"
                  okText="配置する"
                  cancelText="キャンセル"
                  onConfirm={publish}
                >
                  <Button
                    block
                    size="large"
                    icon={<RocketOutlined aria-hidden="true" />}
                    loading={publishing}
                    disabled={
                      building ||
                      (!snapshot.config.publish.csharp &&
                        !snapshot.config.publish.binary)
                    }
                  >
                    Publishする
                  </Button>
                </Popconfirm>
                <Button
                  icon={<FolderOpenOutlined aria-hidden="true" />}
                  onClick={() =>
                    project && window.desktop.reveal(project.token, true)
                  }
                >
                  成果物フォルダを開く
                </Button>
                <Collapse
                  items={[
                    {
                      key: "details",
                      label: "生成ファイルと実行結果",
                      children: (
                        <>
                          <pre>{buildResult.files.join("\n")}</pre>
                          <pre className="build-log">{buildResult.log}</pre>
                        </>
                      ),
                    },
                  ]}
                />
              </>
            )}
          </div>
        </Drawer>
      )}
      {browser && <BrowserRecovery fail={fail} />}
    </div>
  );
}
export default function Root() {
  const { preferences, setPreferences, dark, reduced } = useEditorPreferences();
  const palette = workbenchThemes[dark ? "dark" : "light"];
  useLayoutEffect(() => {
    for (const [name, value] of Object.entries(palette))
      document.documentElement.style.setProperty(`--${name}`, value);
    for (const [name, value] of Object.entries(workbenchMetrics))
      document.documentElement.style.setProperty(`--${name}`, `${value}px`);
    document.documentElement.dataset.runtime = isBrowser()
      ? "browser"
      : "desktop";
    document.documentElement.dataset.platform = navigator.platform
      .toLowerCase()
      .includes("mac")
      ? "mac"
      : "other";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.dataset.reducedMotion = String(reduced);
  }, [dark, reduced, palette]);
  const configTheme = useMemo(
    () => ({
      algorithm: dark ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
      token: {
        colorPrimary: palette.primary,
        colorBgContainer: palette.surface,
        colorBgElevated: palette.surface,
        colorBgLayout: palette.bg,
        colorBorder: palette.border,
        colorText: palette.text,
        colorTextSecondary: palette.muted,
        colorTextDescription: palette.muted,
        colorSplit: palette.line,
        colorPrimaryText: palette.accent,
        colorLink: palette.accent,
        colorLinkHover: palette.accent,
        colorLinkActive: palette.accent,
        borderRadius: workbenchMetrics["radius-control"],
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif',
        fontSize: 13,
        // Keep AntD's wrapper topology stable. A permanent component-motion
        // provider below disables lifecycle motion without remounting drafts.
        // CSS duration overrides alone race popup placement in WebKit.
        motion: true,
        motionDurationFast: ".08s",
        motionDurationMid: ".12s",
        motionDurationSlow: ".16s",
        motionEaseOut: easeOutExpoCss,
        motionEaseInOut: easeOutExpoCss,
      },
      components: {
        Table: { cellPaddingBlockSM: 5, cellPaddingInlineSM: 8 },
        Tabs: {
          itemSelectedColor: palette.accent,
          itemHoverColor: palette.accent,
          inkBarColor: palette.accent,
        },
        Radio: {
          colorPrimary: palette.accent,
          colorPrimaryHover: palette.accent,
        },
        Button: {
          defaultShadow: "none",
          primaryShadow: "none",
        },
        Tree: {
          titleHeight: 28,
          indentSize: 16,
          nodeSelectedBg: palette.selected,
          motionDurationSlow: ".1s",
        },
      },
    }),
    [dark, palette],
  );
  return (
    <ConfigProvider locale={jaJP} theme={configTheme}>
      <ComponentMotionProvider motion={!reduced}>
        <MotionConfig reducedMotion={reduced ? "always" : "never"}>
          <AntApp>
            <Workspace
              preferences={preferences}
              setPreferences={setPreferences}
              reduced={reduced}
              palette={palette}
            />
          </AntApp>
        </MotionConfig>
      </ComponentMotionProvider>
    </ConfigProvider>
  );
}
