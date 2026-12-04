# vscode-wash タスク

## 初回リリースの必須タスク

利用者が配布物をインストールし、Web版VS CodeでWashを起動して、ワークスペースを操作できることをリリース条件とする。

- [x] Washを中断シグナル対応版（`v0.0.1`、`778722a`）に更新して固定する。クリーン環境での依存の取得とビルドは、CIの項目で確認する。
- [x] 対話コマンドの入力待ち中は、同じWashターミナルからキー入力とCtrl+Dをプログラムに届ける。プログラムの途中出力を表示し、終了後はシェルの入力に戻す。パイプまたはリダイレクトが指定された場合は、その入力を使う。
- [x] Ctrl+Cで外部拡張のコマンドを中断し、次のコマンドを実行できることをWebテストで確認する。
- [x] 1フォルダー・複数フォルダー・フォルダーなしで起動を確認する。読み取り専用では変更を拒否し、無効時はマウントを作らないことも回帰テストに含める。`src/test/index.ts`（1フォルダー、複数フォルダー、読み取り専用、無効）と `src/test/restart.ts`（フォルダーなし）で確認し、CIで実行する。
  - [x] Chromium で各マウント構成のシェルと、作成直後のコピーを 25 回検証した。
- [x] `npm audit --omit=dev` の4件（高1、中3）をブラウザ配布物と照合した。指摘は `just-bash` がNode向けに参照する `guarded-fetch` と `undici` の依存経路にあり、VSIXには両パッケージを同梱していない。
- [x] `npm ci`、型チェック、ビルド、`npm run test:web` を実行するCIワークフローを追加する。
- [x] GitHub Actionsの新規チェックアウトでCIが通ることを確認する。サブモジュールを含む新規チェックアウトで成功した。 [GitHub Actions](https://github.com/kmmz532/vscode-wash/actions/runs/47284798964)
- [x] `kmmz1127.vscode-wash` 0.0.1のVSIXを作成し、拡張本体、MITライセンス、`THIRD_PARTY_NOTICES` が同梱されることを確認した。展開した配布物でChromiumのWebテストが通ることも確認した。
- [x] 配布先をVS Code Marketplace、Open VSX、GitHub Releasesの3か所とし、`npm run release`（`scripts/publish.mjs`）で同じVSIXを公開する。
- [ ] 初回版のバージョンを確定して公開する。Like-Cが `extensionDependencies` で本拡張を参照するため、Like-Cより先に公開する。
- [ ] クリーンなVS Code for the Web環境に配布物をインストールし、Washの起動、UTF-8ファイルの読み書き、設定と履歴、外部拡張からのコマンド登録を確認する。
- [x] READMEを英語・日本語で整備し、起動、マウント、永続化、対話入力、拡張API、ライセンスを記載する。
- [ ] 配布先の確定後、READMEに公開インストール先を掲載する。

- [x] ローカルの最新Washを使い、拡張ストレージで `chmod +x` が別ターミナルと同じマウント内の名前変更後に有効であること、`chmod -x`、削除・再作成で権限が残らないことをChromiumで確認した。
- [x] ファイルモード対応版のWash `1370906` を固定し、通常のWebテストで別ターミナルからの実行・名前変更・削除後の権限を確認した。
- [x] 拡張ホストを再起動した後の実行で、保存した実行権限を確認する。

## 追加コマンド

- [x] `git` をWashApiでコマンドを登録する別の拡張機能 [wash-git](https://github.com/kmmz532/wash-git) として作成した。`isomorphic-git` を使用し、`init`/`status`/`add`/`rm`/`restore`/`reset`/`commit`/`log`/`diff`/`branch`/`switch`/`checkout`/`config` に対応する。リモート操作には対応しない。`extensionDependencies` で本拡張を指定するため、Extension Packは使用しない。
  - [x] VS Code for the Webに本拡張と `wash-git` を読み込み、Washのターミナルから `git` を実行できることを確認した。`wash-git` のCIで `npm run test:web` として実行する。
- [x] `make` を `vscode-wash` に同梱する。実装は本体と別のディレクトリに置き、公開しているWashApiのみを利用する。内部モジュールのimportはESLintの `no-restricted-imports` で禁止し、必要な機能が不足する場合はWashApiに追加する。既存実装を候補に、Makefileの依存関係と更新判定、レシピからWashのコマンドを呼ぶ方法を確認する。Like-Cの複数ソースビルド対応後に、C/C++のサンプルで動作を試す。
  - [x] `src/make/` に実装し、WashApiの `registerCommand` で登録する。変数（`=`、`:=`、`?=`、`+=`、コマンドライン指定）、置換参照、主な文字列関数、明示ルール、パターンルール、`.PHONY`、更新時刻による判定、`@`・`-` 接頭辞、`-f`・`-C`・`-n`・`-B`・`-s`・`-k` に対応した。C/C++の組み込みルールは `$(CC)`（既定は `cc`）と `$(CXX)`（既定は `g++`）を使用する。
  - [x] `wildcard`、`shell`、`foreach`、`call`、`info`・`warning`・`error` などの関数と、`!=`、`include`・`-include`、条件分岐（`ifeq`・`ifneq`・`ifdef`・`ifndef`・`else if`）、`$(@D)` などの自動変数に対応した。`eval` と `file` は未対応とし、使用した場合はエラーにする。
  - [x] 内部モジュールのimportを禁止する。typescript-eslintがTypeScript 7に対応しないため、ESLintの代わりに `scripts/check-imports.mjs` で `src/make/` のimportを確認し、`npm run typecheck` で実行する。
  - [x] Like-Cの複数ソースビルドで、C/C++のMakefileを試した。`cc`・`g++` の別名で分割コンパイルとリンクを行い、2回目は再構築しないことをLike-CのWebテストで確認する。

- [x] `registerCommand` が同名のコマンドを上書きし、`registerAlias` が無視する動作の違いを、どちらかに統一する。
- [x] 外部の拡張機能が互換性を判断できるように、`WashApi` に `version` を追加する。
- [x] `isomorphic-git` の接続を試した `src/test/git-status.ts` と開発用の依存を削除した。`git` の確認は `wash-git` で行う。

## 実装・確認済み

- [x] VS CodeのターミナルプロファイルとコマンドからWashを起動する。
- [x] ワークスペースをマウントし、読み書き・読み取り専用・無効を設定できるようにする。
- [x] `/etc`、`/home`、`/usr/bin` のファイルを複数のターミナルで共有する。
- [x] `registerCommand` で登録したコマンドを実際のWashターミナルで実行するテストを追加する。

## 初回リリースに追加した改善

- [x] `ls; exit` のように、`exit` を他のコマンドと組み合わせた行でもターミナルを閉じる。
- [x] Tabキーによるコマンド名・パスの補完を追加する。
- [x] Washの `base64`・`hex` 読み込み修正、`exit` の検出、補完を含む `v0.0.1`（`a146fc7`）へ更新する。

## WashApiの整備（[設計](docs/api.md)）

- [x] WashApiの設計を [docs/api.md](docs/api.md) にまとめ、初回リリースの版を1とする。
- [x] washへ移した行編集と入力処理を使用する。
- [x] `WashCommand` の `description` と `complete`、`WashCommandContext` の `toUri` を追加する。
- [x] 登録と解除を、開いているターミナルの次の入力行から反映する。
- [x] `WashApi` と関連する型を、`vscode` だけに依存する `src/api.ts` として公開する。
- [x] Washをサブモジュールとして参照し、開発中はコミットやタグの指定を不要にする。リリース時に `v0.0.1` タグを作成し、以後は付け直さない。
