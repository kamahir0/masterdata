# Current Objective

## Objective

2026-12-18のプロダクト包括レビュー（Codex・Antigravity両レビューの照合結果）で判明した重大バグ・データ安全性・Rust/CLI/C#生成・TS/Rustパリティ・性能・UI/UX・WCAG 2.2 AA・狭幅レイアウト・モーション・公開ドキュメント/スクリーンショットの課題を一貫して修正・検証する。

## Completion boundary

- `origin/main`（`94a25d9`）起点の `fix/product-review-remediation` ブランチで、データ安全・YAML/CLI/Build・TSコア/編集状態/性能・UI/UX/WCAG/モーション・README/公式スクリーンショットの修正を完了する。
- Human判断済み方針を反映する：`WEB-004` の外部変更保護境界は維持（復旧記録の自動削除を行わず案内を改善）、READMEは現行ブラウザ仕様に合わせて整合（サンプル体験はDesktop手順へ整理）、ダークモード動的書式は公式サンプル修正＋`color`省略時の自動コントラスト補正を採用、YAMLは既存Rustパーサーの修正で互換性を維持する。
- Rust単体テスト、TS単体テスト、.NET 8実コンパイル結合テスト、Playwright（Chromium / WebKit）回帰・再現テスト、実画面ビジュアル・コントラスト確認、クロスレビュー、`python3 tools/check_workspace.py`、`git diff --check` を通過し、commit / push まで完了する。

## Non-scope

- ブラウザ版への新規「サンプルで試す」機能追加。
- 既存YAMLパーサーの外部ライブラリへの全面置換、および破壊的なデータ形式・CLI契約変更。
- 正式なGitHub Release公開、コード署名、Unity Editor起動。
