# vscode-wash 基本設計

[要件定義](requirements.md) · [端末と配布の設計](terminal-and-release.md) · [WashApi 設計](api.md)

## 構成

- `src/extension.ts` はターミナルプロファイルと `wash.openTerminal` を登録し、ターミナルごとにWashシェルを生成する。登録コマンドはシェル生成時に渡す。`registerCommand` が返す `Disposable` で登録を解除する。
- `src/wash-pty.ts` の `WashPty` は入力、プロンプト、履歴、コマンド結果の表示を担当する。実行中のCtrl+Cを `AbortController` に通知する。
- `src/workspace-fs.ts` はVS CodeのURIと `workspace.fs` を `WashFileSystem` に変換する。書き込み可否は `wash.workspaceMount` の設定をもとに、新規ターミナルのマウントを作る時点で決定する。

## マウントと永続化

`/etc`、`/home`、`/usr/bin` は `globalStorageUri` 配下の別ディレクトリへ接続する。`/tmp` はWashのメモリ上に置く。ワークスペースがマウントされるときは `/workspace`、それ以外はWashのホームを初期ディレクトリにする。

現在、永続領域のシェルスクリプトは `bash ~/bin/script` のように明示的に実行できる。初回リリースでは、拡張ストレージ上の永続マウントでモード情報を保持する。新規ファイルは既定モードで開始し、名前変更時はモードを移動し、削除時はモードを消す。ワークスペース内のファイル権限を変更する機能はこの範囲から外す。

## 依存関係と検証

WashはnpmのGit依存として取得し、ロックファイルでコミットを固定する。現在の固定先は追加コマンドへの中断シグナル転送とファイルモードに対応している。依存を更新する際は、登録コマンド、読み取り専用、マウント無効、永続ファイルの読み直しを `npm run test:web` で確認する。Ctrl+Cの結合テストには、シグナル転送対応版と中断可能な外部コマンドを使う。
