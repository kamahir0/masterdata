import { useEffect, useState } from "react";
import { SunOutlined, MoonOutlined, DesktopOutlined } from "@ant-design/icons";
import { Drawer, Radio, Typography } from "antd";

export type MotionPreference = "system" | "on" | "off";

export interface EditorPreferences {
  theme: "light" | "dark" | "system";
  tabLayout: "scroll" | "wrap";
  explorer: boolean;
  explorerWidth: number;
  motion: MotionPreference;
}

export function useEditorPreferences() {
  const [preferences, setPreferences] = useState<EditorPreferences>(() => {
    let stored: Partial<EditorPreferences & { reduced?: boolean }> = {};
    try {
      stored =
        JSON.parse(localStorage.getItem("editor-preferences") ?? "{}") ?? {};
    } catch {}
    let motion: MotionPreference = "system";
    if (stored.motion === "system" || stored.motion === "on" || stored.motion === "off") {
      motion = stored.motion;
    } else if (typeof stored.reduced === "boolean") {
      motion = stored.reduced ? "off" : "on";
    } else if (localStorage.getItem("reduced-motion") === "true") {
      motion = "off";
    }
    return {
      theme: ["light", "dark", "system"].includes(stored.theme ?? "")
        ? stored.theme!
        : "system",
      tabLayout: stored.tabLayout === "wrap" ? "wrap" : "scroll",
      explorer: stored.explorer !== false,
      explorerWidth:
        typeof stored.explorerWidth === "number" &&
        Number.isFinite(stored.explorerWidth)
          ? Math.max(180, Math.min(480, stored.explorerWidth))
          : 236,
      motion,
    };
  });
  const [systemDark, setSystemDark] = useState(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [systemReduced, setSystemReduced] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const colorQuery = matchMedia("(prefers-color-scheme: dark)");
    const updateColor = () => setSystemDark(colorQuery.matches);
    colorQuery.addEventListener("change", updateColor);
    const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
    const updateMotion = () => setSystemReduced(motionQuery.matches);
    motionQuery.addEventListener("change", updateMotion);
    return () => {
      colorQuery.removeEventListener("change", updateColor);
      motionQuery.removeEventListener("change", updateMotion);
    };
  }, []);
  useEffect(() => {
    localStorage.setItem("editor-preferences", JSON.stringify(preferences));
  }, [preferences]);
  return {
    preferences,
    setPreferences,
    dark:
      preferences.theme === "dark" ||
      (preferences.theme === "system" && systemDark),
    reduced:
      preferences.motion === "off" ||
      (preferences.motion === "system" && systemReduced),
  };
}
export function EditorSettings({
  open,
  close,
  value,
  update,
}: {
  open: boolean;
  close: () => void;
  value: EditorPreferences;
  update: (value: EditorPreferences) => void;
}) {
  return (
    <Drawer title="エディター設定" size={460} open={open} onClose={close}>
      <div className="editor-preferences">
        <Typography.Paragraph type="secondary">
          このPCでの表示と操作を設定します。
        </Typography.Paragraph>
        <section>
          <h3 id="theme-setting">カラーテーマ</h3>
          <Radio.Group
            aria-labelledby="theme-setting"
            value={value.theme}
            onChange={(e) => update({ ...value, theme: e.target.value })}
            options={[
              {
                value: "light",
                label: (
                  <>
                    <SunOutlined aria-hidden /> ライト
                  </>
                ),
              },
              {
                value: "dark",
                label: (
                  <>
                    <MoonOutlined aria-hidden /> ダーク
                  </>
                ),
              },
              {
                value: "system",
                label: (
                  <>
                    <DesktopOutlined aria-hidden /> システム
                  </>
                ),
              },
            ]}
            optionType="button"
          />
        </section>
        <section>
          <h3 id="tabs-setting">ファイルタブ</h3>
          <Radio.Group
            aria-labelledby="tabs-setting"
            value={value.tabLayout}
            onChange={(e) => update({ ...value, tabLayout: e.target.value })}
            options={[
              { value: "scroll", label: "一行でスクロール" },
              { value: "wrap", label: "複数行に折り返す" },
            ]}
          />
        </section>
        <section>
          <h3 id="motion-setting">モーション</h3>
          <Radio.Group
            aria-labelledby="motion-setting"
            value={value.motion}
            onChange={(e) => update({ ...value, motion: e.target.value })}
            options={[
              {
                value: "system",
                label: (
                  <>
                    <DesktopOutlined aria-hidden /> OS設定
                  </>
                ),
              },
              { value: "on", label: "ON" },
              { value: "off", label: "OFF" },
            ]}
            optionType="button"
          />
        </section>
      </div>
    </Drawer>
  );
}
