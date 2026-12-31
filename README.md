# MasterData

テーブルデータと型定義を同一ワークスペースで編集し、型安全なC#コードとMasterMemoryバイナリを生成するマスターデータエディタ。Web API、業務システム、ゲーム等のC#プロジェクトに対応します。

デスクトップアプリ（macOS / Windows / Linux）、ブラウザ版（インストール不要）、および自動化向けのRust製CLIを提供します。

[![Deploy Browser to GitHub Pages](https://github.com/kamahir0/masterdata/actions/workflows/pages.yml/badge.svg)](https://github.com/kamahir0/masterdata/actions/workflows/pages.yml)
[![Workspace](https://github.com/kamahir0/masterdata/actions/workflows/workspace.yml/badge.svg)](https://github.com/kamahir0/masterdata/actions/workflows/workspace.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

👉 **[ブラウザ版を今すぐ開く（インストール不要）](https://kamahir0.github.io/masterdata/)**

---

## プレビュー

<p align="center">
  <img src="docs/images/screenshot-light.png" alt="MasterData Light Theme" width="48%">
  <img src="docs/images/screenshot-dark.png" alt="MasterData Dark Theme" width="48%">
</p>

---

## 特徴

- **マスター値**
  - 「新しいマスター値」で用途別の定義を作り、数値または文字列のキー・プロパティ名・型・値を項目ごとに編集できます。通常テーブルのセルからも参照できます。
  - C#では読み込み済みのデータベースから `var db = new MasterValueDatabase(database);` を作り、たとえば `db.BattleSettings.MaxPartySize` と読めます。
- **テーブルと型定義の統合管理**
  - レコード一覧とスキーマ・型定義（Enum / Flags / 構造体 / Value Object）を同一画面で編集可能。
  - 入力途中の未完成データやスキーマ不整合があっても、保存や別テーブルの作業を妨げません。
- **Gitで管理しやすいYAMLフォーマット**
  - データはプレーンなYAMLファイルとして `sources/` 配下に保存。
  - コメント、キー順序、改行コード（LF / CRLF）、64bit整数精度（`ulong`）、`$tags` を完全保持。
  - テーブル定義（スキーマ）とデータファイルの分離に対応し、チーム開発でのGit競合を最小化。
- **C#コードとMasterMemoryバイナリの自動生成（Desktop / CLI）**
  - 編集中のデータからC#クラスと高速バイナリ（MasterMemory）を直接ビルド・検証。
  - プロジェクト設定の「C#の名前空間」でルートとフォルダ階層の反映を選べます。たとえばルートが `PjName` のとき、`Battle/Tutorial/Enemy` の `Tutorial` をOFFにすると、配下の型は `PjName.Battle` に生成されます。既存プロジェクトの既定は `Masterdata.Generated` です。
  - 生成物は指定した出力先（C#プロジェクト、APIサーバー、Unity等）へ配置できます。
- **競合検知と安全なファイル保存**
  - 外部でのファイル変更や競合を事前に検知し、誤った上書きを防止。
  - 複数ファイルの一括保存時も自動バックアップにより安全に更新します。
- **CLIによる自動化対応**
  - Rust製の単体CLI（`masterdata`）を同梱。
  - CIパイプラインやAIエージェントから、プロジェクト検査、検証、一括編集、コード生成を実行できます。

---

## クイックスタート

1. **[ブラウザ版を開く](https://kamahir0.github.io/masterdata/)** （推奨: Google Chrome / Microsoft Edge）
2. スタート画面で **「新しく作る」**（空のフォルダを選択）または **「プロジェクトを開く」**（リポジトリ同梱の `samples/Adventure` など `masterdata.toml` を含むローカルフォルダを選択）をクリック。
3. テーブルのレコード編集や、新しい列・型・マスター値の追加をメモリ上で即座に試せます。
4. Cmd+Z / Ctrl+Z でいつでもUndo / Redoでき、「保存」を押すまでディスクは書き換わりません。
5. ワンクリックでサンプルプロジェクトを試したい場合は、**Desktop版** のスタート画面にある **「サンプルで試す」** をご利用ください。

---

## 利用方法

MasterDataは目的に応じて3つの形態で利用できます。

### 1. デスクトップアプリ（Desktop版）

完全なローカル環境でデータ編集からC# / MasterMemoryバイナリのビルド・Publishまで行える標準エディタです。

- **ダウンロード**: [GitHub Releases](https://github.com/kamahir0/masterdata/releases) より、お使いのOSに合ったインストーラーまたは実行ファイルをダウンロードしてください。
  - macOS: `.dmg` または `.app`（Apple Silicon / Intel）
  - Windows: `.exe`（インストーラー）
  - Linux: `.AppImage` または `.deb`
- **プロジェクトを開く / サンプルで試す**: ブラウザ版と同じく `masterdata.toml` が直下にあるフォルダを選択できます。初回確認にはスタート画面の **「サンプルで試す」** から同梱サンプルをワンクリックで開けます。
- **Build / Publish機能の要件**:
  - 通常のデータ編集・保存に特別な環境は不要です。
  - C#コード生成およびMasterMemoryバイナリ生成（Build / Publish）を実行する場合は、環境に **[.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0)** 以降がインストールされている必要があります。
  - 生成したC#コードとバイナリを使うプロジェクトには、**[MasterMemory](https://github.com/Cysharp/MasterMemory) 4** と **[MessagePack for C#](https://github.com/Cysharp/MessagePack-CSharp) 4** が必要です。MasterMemory 3では使えません。
  - 生成するC#コードは、C# 11以降の書き方を使います。C# 9が既定の環境（Unity 2022.3、Unity 6など）では、そのままではコンパイルできません。
  - バイナリは圧縮していません。`new MemoryDatabase(bytes)` でそのまま読めます。

> [!NOTE]
> **未署名アプリの初回起動について**
>
> 本プロジェクトの公式配布バイナリはオープンソースのコミュニティビルドであり、商用証明書によるコード署名を行っていません。初回起動時は各OSのセキュリティ機構に従って起動してください。
>
> - **macOS**: 「開発元を検証できないため開けません」と表示された場合、Finderで `MasterData.app` を **右クリック（またはControl+クリック）して「開く」** を選択してください。次回以降は通常起動できます（またはターミナルで `xattr -d com.apple.quarantine /Applications/MasterData.app`）。
> - **Windows**: Microsoft Defender SmartScreenで警告が表示された場合、**「詳細情報」をクリックし、「実行」** を選択してください。
> - **Linux**: AppImageの場合は `chmod +x MasterData-*.AppImage` で実行権限を付与して起動してください。

---

### 2. ブラウザ版（Web版）

サーバーへのファイル送信を一切行わず、お使いのPC上のローカルフォルダをブラウザから直接安全に編集できます。

- **URL**: **https://kamahir0.github.io/masterdata/**
- **対応環境**: デスクトップ版 Chromium系ブラウザ（Google Chrome, Microsoft Edge等、File System Access API 対応環境）
- **使い方**:
  1. サイトを開き、「プロジェクトを開く」でローカルの `masterdata.toml` があるフォルダを選択。
  2. フォルダへのアクセス権限を許可します。
  3. 編集後、**保存（Cmd/Ctrl+S）** または **すべて保存（Cmd/Ctrl+Shift+S）** でローカルファイルへ直接書き込まれます。
- **制約事項**:
  - ブラウザのサンドボックス制約上、.NET SDKを必要とするBuild / Publish機能はブラウザ版では提供されません（データ編集・検証・保存に専念します）。Build / PublishにはDesktop版またはCLIをご利用ください。

---

### 3. CLI（コマンドラインツール）

AIエージェント（Claude Code等）による自律編集や、CIパイプラインでのデータ検証・ビルド自動化に最適なRust製ネイティブCLIです。

- **入手方法**: [GitHub Releases](https://github.com/kamahir0/masterdata/releases) の `masterdata-<target>.tar.gz` をダウンロード、またはソースからビルド（`cargo build --bin masterdata`）。
- **リポジトリ内からの実行**: `npm run cli -- <command>` または `npx tsx cli/main.ts <command>`

```sh
# プロジェクトの構造とテーブル概要を表示
masterdata inspect --project samples/Adventure

# スキーマ・型・キー重複・参照整合性を一括検証
masterdata validate --project samples/Adventure

# テーブル定義の作成
masterdata table create Monster --pk id

# 列の追加（MessagePackキー番号は自動採番）
masterdata table column add Monster hp int

# 定義・参照・レコードを跨ぐ横断リネーム
masterdata rename table OldMonster NewMonster

# 複数の編集操作を単一セッションで一括・安全に適用
masterdata tx --file operations.json

# C#コードとMasterMemoryバイナリの生成・検証
masterdata build --project samples/Adventure

# 成功した成果物を設定された出力先へ安全に配置
masterdata publish --project samples/Adventure
```

詳細なCLIコマンド仕様は [CLI Authoring and Automation](docs/specs/cli.md) を参照してください。

---

### 表示専用の関数列と書式

データタブの「表示設定」から、JavaScriptで関数列やテーブル書式を追加できます。例えば `weight` が `uint` のドロップテーブルでは、関数列 `dropRate` に次の本体を入力します。

```js
const total = table.sumBy("poolId", row.poolId, "weight");
if (row.poolId == null || typeof total !== "bigint" || total <= 0n) {
  return { text: "—" };
}
const percent = Number((row.weight * 10000n + total / 2n) / total) / 100;
return { text: percent + "%", style: { bold: percent >= 50 } };
```

デスクトップ版の「サンプルで試す」では、エクスプローラーの `drop/drop` を開くと、ドロップ率の関数列と偶数行の背景色を確認できます。偶数行の例はテーブル全体のレコード順を使います。各セルで全行を検索するため、小規模なサンプル向けです。

ファイルや検索結果を絞り込んでいても、分母は同じプールに属する全レコードの合計です。書式ルールは通常列と関数列に適用でき、例えば `return column.name === "dropRate" ? { color: "#186747" } : null;` と書けます。関数列のスタイルに、上から順にルールの指定を重ねます。

保存先は、対象スキーマと同じ場所の付随ファイル（例 `items.yaml.view`）です。設定だけの編集・保存で正本YAMLの内容は変わりません。このファイルをスキーマと一緒にGit管理すると、共同編集者にも同じ表示を共有できます。関数は表を表示するときに専用VM内で実行され、CLI、C#生成、MasterMemoryの出力には含まれません。[関数の引数・戻り値とエラー処理](docs/specs/display-evaluation.md)

## プロジェクト構成

MasterDataプロジェクトは以下の構造で管理されます。

```text
my-project-data/
├── masterdata.toml         # プロジェクト設定（名前、出力プロファイル、Publish先）
├── sources/                # YAMLデータソース
│   ├── items/
│   │   ├── item.yaml       # テーブル定義およびレコード
│   │   └── item_data.yaml  # 分離データファイル（大量データ分割用）
│   └── types/
│       ├── rarity.yaml     # Enum型定義
│       └── stats.yaml      # Custom構造体型定義
└── .masterdata/            # 自動管理トランザクション・バックアップ（Git除外推奨）
```

- **`masterdata.toml`**: プロジェクトのルートを定義。出力プロファイル（開発用・本番用のタグ絞り込み）やPublish先ディレクトリを設定します。
- **`sources/`**: YAML形式でテーブルや型を定義。フォルダ階層は自由に整理できます。

---

## 開発・コントリビューション

リポジトリの開発やローカルビルドに参加する方は以下を参照してください。

### 必要環境

- **Node.js**: 22.20以降（v24推奨）
- **npm**
- **Rust**: 1.80以降（Tauri v2前提環境）
- **.NET SDK**: 8.0以降（Build / Publish機能のテストに必要）
- 各OSの [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/)

### クイックセットアップ

```sh
# 依存関係のインストール
npm ci

# 型チェックと静的Webビルド
npm run build:web

# デスクトップ版のホットリロード開発起動
npm start

# 単体テスト・結合テストの実行（.NET Buildテスト含む）
npm test

# ネイティブIPC・ホスト通信テスト
npm run build && npm run test:native

# Playwrightによる実UI回帰テスト
npm run test:ui

# コミット前の検査（要件・仕様・変更記録の対応、ビルド、単体テスト。macOS / Linux）
npm run verify

# 本番用デスクトップアプリのパッケージング
npm run pack:release
```

`npm ci` は、このリポジトリの git フックを `.githooks` に向けます（macOS / Linux で、このフォルダが git リポジトリの一番上のときだけ）。以後、コミットのたびに `npm run verify` と同じ検査が動きます。Windows では入りません。`git worktree` で作った作業フォルダにも効くので、その中でも `npm ci` を行ってください。

### 設計・仕様ドキュメント

詳細な設計・仕様については以下のドキュメントを参照してください：

| ドキュメント | 内容 |
| --- | --- |
| [REQUIREMENTS.md](REQUIREMENTS.md) | 要件。この製品がずっと守ること |
| [進め方](docs/workflow.md) | 変更の流れ、テストの基準、変更記録の残し方（お願い駆動開発） |
| [Product Direction](docs/product/direction.md) | 製品の方向性、設計思想、解決する課題 |
| [Desktop Authoring](docs/specs/desktop.md) | デスクトップ版の編集モデル、保存、Build / Publish、標準UI |
| [Browser Authoring](docs/specs/browser.md) | ブラウザ版のファイルシステム連携、トランザクション安全保存、復旧規律 |
| [CLI Authoring and Automation](docs/specs/cli.md) | CLIのAIファースト操作体系、AST保持編集、横断リネーム仕様 |
| [Distribution & Release](docs/specs/distribution.md) | 公開ドキュメント、スクリーンショット、配布・リリース仕様 |
| [Architecture Decision Records](docs/adr/) | 主要な技術選定とアーキテクチャ判断の理由 |

---

## License

本プロジェクトは [MIT License](LICENSE) のもとで公開されています。
