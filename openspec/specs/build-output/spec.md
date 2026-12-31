# build-output Specification

## Purpose

Build が作る C# のコードと MasterMemory のバイナリが、どの版のライブラリ向けで、どんな形かを決める。
生成を担う実装は2つある（Desktop と CLI が使う Rust、テスト用の TypeScript）ので、同じ形を作ることを両方のテストで確かめる。

## Requirements

### Requirement: Build は MasterMemory 4 と MessagePack for C# 4 向けに作る

Build が作る C# のコードとバイナリは、MasterMemory 4 と MessagePack for C# 4 を参照するプロジェクトで使えなければならない (MUST)。MasterMemory 3 向けには作らない。（要件: C6、合意: move-to-mastermemory-v4）

- Build のプロジェクトは、MasterMemory 4.0.0 と MessagePack 4.1.2 を参照する。
- 複合キーの検索は、キーの項目を1つずつ引数に渡す形で生成する（`FindByAAndB(a, b)`）。参照をたどるメソッドも、Build の読み戻しも同じ。
- Build は、作ったバイナリを読み戻し、選んだ全レコードが同じ値になることを確かめてから成功とする。

#### Scenario: 複合キーへの参照を持つ表を Build する

- **WHEN** 複合キーの表と、そのキーへの参照、重複を許す複合キーへの参照を持つプロジェクトを Build する
- **THEN** Build が成功し、参照をたどるメソッドは、キーの項目を1つずつ渡す形で生成されている
- **検証**: 自動 Build は複合キーへの参照を MasterMemory 4 の形で生成して読み戻す
- **検証**: 自動 テスト用の Build も複合キーへの参照を MasterMemory 4 の形で生成して読み戻す

#### Scenario: 配列と null 許容と入れ子の型を Build する

- **WHEN** Enum の配列、null 許容の Enum・構造体・ID・Flags、ID の配列、構造体の中の構造体と配列、飛び番のシリアライズ番号を持つ表を Build する
- **THEN** Build が成功し、全レコードを読み戻せる
- **検証**: 自動 Build は配列と null 許容と入れ子の型を読み戻す

### Requirement: バイナリは圧縮しない

Build は、バイナリの表を圧縮せずに書き出さなければならない (MUST)。読む側は、オプションなしの `new MemoryDatabase(bytes)` で読める。（要件: C6）

#### Scenario: オプションなしで読み戻す

- **WHEN** Build が、作ったバイナリを読み戻す
- **THEN** 圧縮の指定がない `MemoryDatabase` で、全レコードを読める
- **検証**: 自動 Build は複合キーへの参照を MasterMemory 4 の形で生成して読み戻す

### Requirement: シリアライズ番号は 0 から 65535

項目のシリアライズ番号は、0 以上 65535 以下で、同じ表や構造体の中で重複してはならない (MUST NOT)。外れたものは、検証でエラー（`KEY`）にする。画面の入力と、CLI の `--key`、`tx` の `key` も、同じ範囲だけを受け付ける。（要件: C2、C6）

番号を指定しない項目の追加（画面と CLI）は、いちばん大きい番号の次を振る。それが 65535 を超えるときは、空いているいちばん小さい番号を振る。

MessagePack for C# 4 が、65535 を超える番号をコンパイルエラーにするため。

#### Scenario: 65536 を付ける

- **WHEN** シリアライズ番号が 65536 の項目がある
- **THEN** 検証が、その項目の番号を `KEY` のエラーにする。65535 はエラーにしない
- **検証**: 自動 Rust の検証はシリアライズ番号の上限と予約した生成名を確かめる
- **検証**: 自動 TypeScript の検証はシリアライズ番号の上限と予約した生成名を確かめる

#### Scenario: 画面で 65536 を入力する

- **WHEN** 項目の番号の欄に 65536 を入力して確定する
- **THEN** エラーを表示し、番号は元のままにする。65535 は受け付ける
- **検証**: 自動 シリアライズ番号の入力は 65535 までを受け付ける

#### Scenario: CLI で 65536 を指定する

- **WHEN** `table column add` の `--key`、または `tx` の操作の `key` に、65536 や負の数を指定する
- **THEN** エラーで終わり、ファイルを書き換えない。65535 は受け付ける
- **検証**: 自動 CLI は 65535 を超えるシリアライズ番号を受け付けない

#### Scenario: 65535 を使っている表に項目を足す

- **WHEN** 番号 65535 の項目がある表や構造体に、番号を指定せずに項目を足す
- **THEN** 65536 ではなく、空いているいちばん小さい番号が振られ、検証エラーにならない
- **検証**: 自動 CLI は 65535 を超えるシリアライズ番号を受け付けない
- **検証**: 自動 項目の追加は上限を超える番号を振らない

### Requirement: ライブラリが作るクラスと同じ名前を使わせない

MasterMemory がルートの名前空間に作るクラスと、masterdata が作るクラスの名前は、表、型、マスター値の生成名に使えてはならない (MUST NOT)。大文字と小文字を区別せず、検証でエラー（`NAME`）にする。（要件: C6）

予約する名前: `MemoryDatabase`、`DatabaseBuilder`、`MasterMemoryTableFormatters`、`MasterValueDatabase`、`MemoryDatabaseMasterValueExtensions`、`MasterMemory.Options`。

#### Scenario: 予約した名前を付ける

- **WHEN** 型の名前が `MasterMemoryTableFormatters` である
- **THEN** 検証が `NAME` のエラーにする。MasterMemory 4 が作らない `MasterMemoryResolver` は、型の名前でもマスター値の名前でも、エラーにしない
- **検証**: 自動 Rust の検証はシリアライズ番号の上限と予約した生成名を確かめる
- **検証**: 自動 TypeScript の検証はシリアライズ番号の上限と予約した生成名を確かめる

### Requirement: 文字列の ID は、文字コードの順で比べる

文字列を元にした ID（`valueObject` で `underlying: string`）の `CompareTo` は、文字コードの順（Ordinal）で比べなければならない (MUST)。MasterMemory 4 が素の文字列のキーを比べる方法と同じにする。（要件: C6）

既定の比べ方はカルチャで変わる。Build した環境と使う環境でキーの並びがずれると、あるはずの行を引けない。同じと見なす文字列（`ab` と、間にソフトハイフンが入った `ab`）があると、Build の読み戻しが失敗する。

#### Scenario: カルチャで並びが変わる ID をキーにする

- **WHEN** 文字列の ID を含む複合キーに、`a`、`B`、`b`、`A`、`ab`、ソフトハイフン入りの `ab` を入れて Build する
- **THEN** Build が成功し、ID の `CompareTo` は `string.CompareOrdinal` で生成されている
- **検証**: 自動 Build は文字列の ID のキーを文字コードの順で並べる
- **検証**: 自動 テスト用の Build も文字列の ID のキーを文字コードの順で並べる

### Requirement: publish は、向け先が同じ Build だけを配る

CLI の `publish`（`--build` なし）は、最後の Build の記録（`.masterdata/latest-build.json`）にある向け先が `MasterMemory 4` でないとき、配らずにエラーにしなければならない (MUST)。向け先の記録がないものは、MasterMemory 3 向けに作っていた版の Build として扱う。（要件: C6）

#### Scenario: 向け先の記録がない Build を配ろうとする

- **WHEN** 最後の Build の記録に向け先がない状態で、`publish` を `--build` なしで実行する
- **THEN** エラーで終わり、何も配らない。`publish --build` は、作り直して配る
- **検証**: 自動 publish は別のライブラリ向けに作った Build を配らない
