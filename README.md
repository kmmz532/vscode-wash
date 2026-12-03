# vscode-wash

[Wash（Web Unix-like Shell）](https://github.com/kmmz532/wash) をVS Code for the Webのターミナルで利用するための拡張機能。

## 機能

- ターミナルのプロファイル「Wash」、またはコマンド `Wash: Open Terminal` でWashのターミナルを開く。
- 開いているワークスペースフォルダーを /workspace にマウントする。フォルダーが複数ある場合は /workspace/<フォルダー名> にマウントする。
- 行編集、コマンド履歴（↑↓）、Ctrl+Cによる中断に対応する。

設定 `wash.workspaceMount` で、新しく開くターミナルのワークスペースアクセスを `readWrite`（既定）、`readOnly`、`disabled` から選べる。
`/etc`、`/home`、`/usr/bin` は拡張機能のストレージに保存し、新しいターミナルでも内容を引き継ぐ。`/tmp` はターミナルごとに作る。ファイルモード対応版のWashでは、永続領域の実行権限も保存する。`chmod +x ~/bin/script` で実行可能にすると、新しいターミナルから名前で起動でき、同じマウント内の名前変更でも権限を引き継ぐ。現在の固定依存を使う場合は `bash ~/bin/script` のようにパスを指定する。

## 他の拡張機能からコマンドを追加する

`activate` の戻り値として、コマンドを登録するAPIを公開する。登録したコマンドは、以降に開くターミナルで利用できる。

~~~ts
const api = await vscode.extensions.getExtension("kmmz532.vscode-wash")!.activate();
api.registerCommand({
  name: "hello",
  run: async (args, ctx) => ({ stdout: `hello ${args.join(" ")}\n`, stderr: "", exitCode: 0 }),
});
~~~

## 開発

| コマンド | 内容 |
|---|---|
| `npm run build` | 拡張機能をビルドする |
| `npm run web` | ブラウザでVS Code for the Webを起動し、拡張機能を読み込む |
| `npm run test:web` | VS Code for the Web上でテストをヘッドレス実行する |
| `npm run typecheck` | 型チェックを実行する |

デスクトップ版のVS Codeでは、F5で「Run Web Extension」を選択するとWeb拡張機能として起動できる。

just-bashのブラウザ版ビルドは `node:zlib` を参照するため、ビルド時に `src/shims/zlib.ts` へ置き換えている。gzip関連の機能は利用できない。

## 開発ドキュメント

- [要件定義](docs/requirements.md)
- [基本設計](docs/design.md)
- [タスク一覧](TASK.md)

## 配布物のライセンス

拡張の [LICENSE](LICENSE) と、ブラウザ用バンドルに含まれる依存の [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) をVSIXに同梱する。ローカルでVSIXを作る場合は `npm exec --package @vscode/vsce -- vsce package --no-dependencies` を実行する。依存コードはビルド済みバンドルに含まれる。
