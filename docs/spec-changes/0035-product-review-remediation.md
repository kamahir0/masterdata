# プロダクト包括レビューに伴う安全性・仕様整合・視認性改善

Status: Applied

## Basis / scope

- **Human Decision / Requirement（2026-12-18）**:
  - `origin/main`（`94a25d9`）から `fix/product-review-remediation` ブランチを作成し、Codex・Antigravity両レビューの指摘事項を全フェーズ一貫で修正し、検証後に commit / push する。
  - Browser `WEB-004` の外部変更保護境界を維持する（復旧記録の自動削除は行わず、競合時の回復案内を明確化する）。
  - `README.md` のクイックスタートは現行ブラウザ仕様（`browser.md`）に合わせて整合し、サンプル体験はDesktop手順へ整理する。
  - ダークモード動的書式は公式サンプル修正に加え、`backgroundColor` 指定かつ `color` 省略時の自動コントラスト補正を採用する。
  - YAML は既存 Rust パーサーの修正で互換性を維持する。
- **Canonical owner**: [Desktop Authoring](../specs/desktop.md)、[Browser Authoring](../specs/browser.md)、[CLI Authoring and Automation](../specs/cli.md)、[マスター値](../specs/master-values.md)、[関数列とテーブル書式](../specs/display-evaluation.md)、[Distribution, Release and Public Documentation](../specs/distribution.md)。
- 既存の承認済み契約に反する不具合（検索中の非表示行削除、仮想スクロールによる入力消失、Rust YAML 自己破壊、C# 生成名衝突、`fix` による `$masterValue` 汚染、`inProfile` パリティズレ、`Backspace` 未対応、Tauri モーダル貫通、Explorer 複数選択消去、性能劣化等）は bug fix として扱う。本提案は期待挙動の明確化・小規模な仕様補完を定義する。

## Behavior / Agent Decision

1. **動的書式の背景色コントラスト自動補正（`display-evaluation.md`）**
   - `Style` で `backgroundColor` が指定され `color` が未指定の場合、背景色の相対輝度から十分なコントラスト（WCAG 2.2 AA 4.5:1 以上）を確保できる前景色（濃色または明色）を自動適用する。`color` が明示されている場合は指定値を尊重する。選択・エラー・フォーカス枠が背景色上で判別できる状態を維持する。
2. **CLI `publish --profile` 厳格照合・不明フラグ拒否・フラグ表記整合（`cli.md`）**
   - `masterdata publish --profile <name>`（`--build` なし）は `.masterdata/latest-build.json` に記録されたプロファイルと一致することを必須とし、不一致または未定義プロファイルの場合は出力先へ一切触れず非0終了する。
   - 未知のオプションフラグ（typo 含む）は黙殺せずエラーで終了する。
   - `cli.md` の `record add` / `record set` のペイロード入力フラグ記述を、既存実装・第三者互換に合わせて `--data`（`--record` エイリアス）/ `--patch`（`--data` エイリアス）へ揃え、`--json` を機械可読 JSON 出力専用フラグとして一貫させる。
3. **モーション設定の OS 追従（`desktop.md` UI-001）**
   - エディタのモーション設定を `system`（既定・OS の `prefers-reduced-motion` へ動的追従）/ `on` / `off` の 3 値とする。過去に保存された真偽値設定（`true` / `false`）も互換読込する。
4. **MasterValue キー衝突時の参照保護（`master-values.md`）**
   - マスター値のキー変更が同一定義内の既存キーと衝突する場合、衝突先の参照と混同・統合しない。キー確定時に重複を検出した際は既存参照先を別項目へ書き換えず、再入力・修正後に元の参照関係が保たれること。
5. **表の仮想化中入力保持とフィルタ中の誤削除防止（`desktop.md` EDIT-002 / EDIT-004）**
   - 仮想表で編集中のセルがスクロールにより画面外へ移動しても、未確定入力を破棄しない。保存・Build・終了確認で同じ入力が反映され、Esc で取消・確定後は 1 回の Undo で戻せること。
   - 行選択とセル選択の境界を明確にし、検索・フィルタで非表示になった行を `Delete` / `Backspace` により暗黙削除しない。
6. **Browser 競合復旧時の手順案内（`browser.md` WEB-004）**
   - 第三の外部変更を保護して復旧記録を維持する安全境界は変えず、復旧・採用が外部変更で拒否された場合に、該当ファイルと安全な対処（外部変更の退避・照合後の再試行）を画面上で案内する。
7. **公開 README と実機スクリーンショットの整合（`distribution.md` DIST-001 / DIST-002）**
   - README のブラウザ版クイックスタートを現行仕様どおり「新しく作る」「プロジェクトを開く」ベースに整合し、「サンプルで試す」は Desktop 版の案内へ移す。`tools/capture-screenshots.ts` を修正し、`docs/images/screenshot-light.png` / `screenshot-dark.png` を最新 UI（Light / Dark）で再撮影する。

## Acceptance / validation

- ダークモードで `samples/Adventure` の `drop` テーブルおよび `color` 省略の動的背景色セルが 4.5:1 以上のコントラストで判読でき、選択・エラー・フォーカス枠が維持されること。
- `masterdata build --profile development` の直後に `masterdata publish --profile production`（`--build` なし）が失敗し、`--build` 付きでは本番成果物が配置されること。未知フラグで非0終了すること。
- OS の `prefers-reduced-motion` 変更が `system` 設定時に即時・再起動後とも反映されること。
- マスター値のキーを `1 → 2 → 3` と変更しても参照関係が `[3, 2]` のまま維持されること。
- 仮想表で編集中にスクロールして全保存しても入力が保持され、検索フィルタ中に非表示行が `Delete` / `Backspace` で消えないこと。
- Rust 単体テスト、TS 単体テスト、.NET 8 実生成テスト、Playwright（Chromium / WebKit）回帰・新規再現テスト、および実機スクリーンショット確認を通過すること。

## Unresolved / safety

None。全項目は 2026-12-18 の Human 承認範囲内であり、実データ破棄・互換性破壊・公開リリースを含まない。

## Review / approval

Approval mode: Human
Objective / request basis: 2026-12-18 Human 承認（`fix/product-review-remediation` での全フェーズ一貫実施、`WEB-004` 保護維持、README 現行仕様整合、ダーク書式自動コントラスト補正、既存 YAML パーサー修正）。
