# vscode-wash 基本設計

[要件定義](requirements.md) · [端末と配布の設計](terminal-and-release.md) · [WashApi 設計](api.md)

## 構成

- `src/extension.ts` はターミナルプロファイルと `wash.openTerminal` を登録し、ターミナルごとにWashシェルを生成する。登録コマンドはシェル生成時に渡す。`registerCommand` が返す `Disposable` で登録を解除する。
- `src/wash-pty.ts` の `WashPty` は入力、プロンプト、履歴、コマンド結果の表示を担当する。実行中のCtrl+Cを `AbortController` に通知する。
- `src/workspace-fs.ts` はVS CodeのURIと `workspace.fs` を `WashFileSystem` に変換する。書き込み可否は `wash.workspaceMount` の設定をもとに、新規ターミナルのマウントを作る時点で決定する。

## マウントと永続化

`/etc`、`/home`、`/usr/bin` は `globalStorageUri` 配下の別ディレクトリへ接続する。`/tmp` はWashのメモリ上に置く。ワークスペースがマウントされるときは `/workspace`、それ以外はWashのホームを初期ディレクトリにする。

現在、永続領域のシェルスクリプトは `bash ~/bin/script` のように明示的に実行できる。初回リリースでは、拡張ストレージ上の永続マウントでモード情報を保持する。新規ファイルは既定モードで開始し、名前変更時はモードを移動し、削除時はモードを消す。ワークスペース内のファイル権限を変更する機能はこの範囲から外す。

## 依存関係と開発の流れ

Washはサブモジュール `wash` として取得し、npmを介さずにソースを直接参照する。型チェックは `tsconfig.json` の `paths`、ビルドはesbuildの `--alias:wash=./wash/src` で `wash` と `wash/terminal` を解決する。Washの依存は `wash` 側で取得する。Like-Cも同じ方法で `vscode-wash/wash` を参照する。

開発ではLike-Cのリポジトリを開き、入れ子の `vscode-wash` と `vscode-wash/wash` を直接編集する。Washの変更はnpmの再インストールなしにビルドへ反映される。

`npm install` の `prepare` で `scripts/setup.mjs` が次の準備を行う。

- 取得していないサブモジュールを初期化する。取得済みのサブモジュールは、記録より先へ進めている場合があるため、記録されたコミットへ戻さない。
- ブランチのない状態のサブモジュールを `main` に戻す。ローカルの `main` がないか、現在のコミットの祖先である場合だけ、`main` を早送りして切り替える。親のcheckoutとpullの後にも、`post-checkout`・`post-merge` フックから同じ処理を実行する。
- `core.hooksPath` を `.githooks` に設定する。`pre-commit` フックが、新しいコミットを持つサブモジュールの記録を親のコミットに含める。サブモジュールにコミットしていない変更がある場合はコミットを止める。
- `push.recurseSubmodules` を `on-demand` に設定し、親をpushするときに未pushのサブモジュールのコミットを先にpushする。
- `submodule.recurse` を有効にし、pullやcheckoutでサブモジュールも記録されたコミットに合わせる。

変更は内側のリポジトリから順にコミットし、最も外側のリポジトリでpushする。タグはリリース時にのみ作成し、作成後は付け直さない。依存を更新する際は、登録コマンド、読み取り専用、マウント無効、永続ファイルの読み直しを `npm run test:web` で確認する。
