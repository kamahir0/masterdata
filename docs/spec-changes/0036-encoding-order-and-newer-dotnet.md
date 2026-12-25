# 文字コード・設定の並び順・新しい.NETでのBuild

Status: Applied

## Basis / scope

- **Human request（2026-12-25）**: コードレビューで再現した次の不具合を、`fix/dotnet10-toml-order-encoding` ブランチで直す。
  - .NET 10 SDKだけの環境でBuildが失敗する。
  - Desktop / CLIが `masterdata.toml` のprofilesをアルファベット順に並べ替える。
  - Desktop / CLIがBOM付きYAMLの最初のkeyを読めない。
  - UTF-8でないfileがあると、fileの名前を示さずに読込が失敗する。
- **Human Decision（2026-12-25）**:
  - `masterdata.toml` は並び順だけを直す。手編集commentとlayoutを保存で保持しない点は [DATA-002](../specs/desktop.md) のまま変えない。
  - UTF-8として読めないfileがあるときは、Projectを開かず、対象fileと理由を示す（Browserと同じ）。壊れたsourceとして扱い編集を続けられるようにする案は採らない。
- **Canonical owner**: [Desktop Authoring](../specs/desktop.md)、[CLI Authoring and Automation](../specs/cli.md)。

## Behavior / Agent Decision

1. **Buildの.NET**: Build用の一時projectは引き続き `net8.0` を対象にする。.NET 8のruntimeがなく、より新しいmajorだけがある環境では、そのruntimeで実行する。.NET 8があればそれを使う。
   - Agent Decision: `RollForward` は常に最新を使う `LatestMajor` ではなく `Major` にする。.NET 8がある既存環境の実行runtimeを変えない。
2. **設定の並び順**: Desktop / CLIは `masterdata.toml` のprofilesと各項目を、fileに書かれた順で読む。設定を変えて保存するときも既存項目の順を保ち、新しいprofileと項目は末尾へ追加する。新規作成時の順はBrowserと同じ `name`、`publish`、`profiles`。
3. **BOM**: YAML sourceとCLIの入力payloadは、先頭のUTF-8 BOMを内容に含めず読む。未変更fileは書き換えない。編集したfileはBOMなしで保存する。
   - Agent Decision: GUIの保存は既にBOMなしで書くので、CLIの保存も同じにする。BOMを保持するには両方の実装の変更が要るため、今回は対象にしない。
4. **UTF-8でないfile**: `masterdata.toml`、`sources/` のYAML、表示定義がUTF-8として読めないとき、Desktop / CLIは読込を中止し、対象のpathと「UTF-8として読み込めません」という理由を示す。fileは変更しない。

## Acceptance / validation

- .NET 10 SDKとruntimeだけを見せた環境で `masterdata build` が成功する。回帰は、Buildが出力する `Builder.runtimeconfig.json` の `rollForward` をテストで確認する。
- profilesを `production`、`development` の順に書いた設定を `inspect` と `config set` に通しても、順が変わらない。
- BOMとCRLFを持つschemaを `validate` と `inspect` で読める。`record add` の後、そのfileはBOMなし・CRLFのままになる。
- Shift_JISのYAMLがあると `inspect`、`validate`、`record add` が非0終了し、stderrに対象pathが出て、どのfileも変わらない。

## Unresolved / safety

- `masterdata.toml` のcommentとarrayの書式は、設定変更の保存で保持しない（DATA-002のまま）。arrayの書式がDesktop / CLIとBrowserで異なる点も変えていない。
- BrowserはUTF-8として読めないfileのpathを示すが、理由はBrowserのerror文のままで、Desktop / CLIの文言と揃えていない。
- 実データの破棄、file形式の互換性破壊、公開releaseを含まない。

## Review / approval

Approval mode: Human（Human Decisionの2点）、Agent-autonomous（それ以外）
Objective / request basis: 2026-12-25 Human request。Blocking・未決事項・Human gateなし。
