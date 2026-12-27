# Wash for VS Code

[English](README.md) | [日本語](README.ja.md)

[Wash](https://github.com/kmmz532/wash) をVSCode for Webのターミナルで使うための拡張機能です。ブラウザでシェルコマンドを実行し、ワークスペースのファイルを操作できます。

- https://marketplace.visualstudio.com/items?itemName=kmmz1127.vscode-wash
- https://open-vsx.org/extension/kmmz1127/vscode-wash

<img width="802" height="385" alt="image" src="https://github.com/user-attachments/assets/61e1453d-6003-4e20-8713-ae253983ca0f" />

## 使い方

拡張IDは `kmmz1127.vscode-wash` です。ローカルビルドを試す場合は [開発環境での起動](#開発環境での起動) を参照してください。

1. VSCode for Webでフォルダーを開きます。
2. コマンドパレットから **Wash: Open Terminal** を実行するか、ターミナルプロファイルの **Wash** を選びます。
3. `pwd` で現在のディレクトリを確認できます。`ls`、`cat`、`grep --help` も使えます。

↑↓でコマンド履歴を呼び出せます。Home、End、Delete、Ctrl+A、Ctrl+E、Ctrl+U、Ctrl+K、Ctrl+W、Ctrl+Lでコマンド行を編集できます。Tabキーでコマンド名とパスを補完できます。複数行を貼り付けると、1行ずつ順に実行します。`exit` でターミナルを閉じます。`make; exit` のように他のコマンドと組み合わせた行でも閉じます。空の行でCtrl+Dを押した場合も閉じます。中断に対応するコマンドはCtrl+Cで停止できます。対話入力に対応するコマンドでは、Ctrl+Dで入力の終了を伝えられます。

## 同梱の `make`

`make` コマンドを同梱しています。`Makefile`（または `makefile`、`GNUmakefile`）を読み、前提より古いターゲットを作り直します。

- 変数（`=`、`:=`、`?=`、`+=`、`!=`、コマンドラインでの指定）、置換参照、`wildcard`・`patsubst`・`foreach`・`call`・`shell` などの関数
- 明示ルール、パターンルール、`.PHONY`、`include`、条件分岐（`ifeq`、`ifneq`、`ifdef`、`ifndef`）
- `$(CC)`（既定は `cc`）と `$(CXX)`（既定は `g++`）を使用するC/C++の組み込みルール
- オプション `-f`、`-C`、`-n`、`-B`、`-s`、`-k`。`-j` は受け付けますが、レシピは1つずつ実行します

`eval` と `file` には対応していません。[Like-C](https://github.com/kmmz532/vscode-like-c)を導入すると、`cc` と `g++` でC/C++をWebAssemblyにコンパイルできます。

## Git

Washで `git` を使うには、[Wash Git](https://github.com/kmmz532/wash-git)を導入します。ローカルのリポジトリを操作でき、リモート操作には対応していません。

## マウントと保存先

| パス | 動作 |
| --- | --- |
| `/workspace` | 1フォルダーの場合は、そのフォルダーをマウントしてここから起動する。複数の場合は `/workspace/<フォルダー名>` にマウントする。 |
| `/etc`、`/home`、`/usr/bin` | 拡張ストレージに保存し、新しいターミナルでも内容を引き継ぐ。 |
| `/tmp` | ターミナルごとに作る。 |

ワークスペースのマウントがなければホームディレクトリから起動します。シェルスクリプトを名前で起動するには、`~/bin` に置いて `chmod +x ~/bin/script` を実行します。拡張ストレージに実行権限を保存し、同じ永続マウント内で名前を変更しても引き継ぎます。

## 設定

VS Codeの設定で `wash.workspaceMount` を変更できます。変更は新しく開くターミナルから適用されます。

| 値 | ワークスペースへのアクセス |
| --- | --- |
| `readWrite`（既定） | 読み書きできる。 |
| `readOnly` | 読み取りのみできる。 |
| `disabled` | ワークスペースをマウントしない。 |

`wash.history.persistence` でコマンド履歴の保存方法を変更できます。既定の `persistent` では、bashの `~/.bash_history` と同様に履歴を `~/.wash_history` に保存し、新しいターミナルで復元します。`session` では、ターミナルを開いている間だけ履歴を保持します。保存する件数は `wash.history.size` で指定します（既定は1000件）。空白で始まるコマンドと、直前と同じコマンドは履歴に追加しません。保存済みの履歴はコマンドパレットの **Wash: Clear Command History** から、確認後にまとめて削除できます。

## 他の拡張機能からコマンドを追加する

[Wash プラグインの作り方](docs/api.md#wash-プラグインを作る)では、Web 拡張の設定からコマンドの登録、ビルド、動作確認までを説明します。

`kmmz1127.vscode-wash` を有効化し、`registerCommand` を呼び出します。登録したコマンドと別名は、開いているターミナルを含め、次の入力行から使えます。型の定義は、`vscode` 以外に依存しない [src/api.ts](src/api.ts) にあります。

- コマンド名と別名に使える文字は英数字、`_`、`+`、`-` です。同じ名前が登録済みの場合、`registerCommand` と `registerAlias` はエラーを投げます。
- コマンドは実行コンテキストの `fs` でWashのパス空間のファイルを操作し、`exec` で同じシェルに1行を実行させられます。
- `ctx.toUri(path)` で、Washのパスを `vscode.Uri` に変換できます。診断の表示などに使用します。`/tmp` などメモリ上のパスでは `undefined` を返します。
- コマンドに `description` を設定すると、補完候補の一覧に表示されます。`complete(args, ctx)` を設定すると、入力中の単語の補完候補を返せます。
- `api.version` でAPIの版を確認できます。現在の版は `1` です。版の方針は [docs/api.md](docs/api.md) を参照してください。

```ts
const wash = vscode.extensions.getExtension("kmmz1127.vscode-wash");
if (wash) {
  const api = await wash.activate();
  context.subscriptions.push(api.registerCommand({
    name: "hello",
    run: async (args: string[]) => ({
      stdout: `hello ${args.join(" ")}\n`,
      stderr: "",
      exitCode: 0,
    }),
  }));
}
```

## 制約

- ブラウザ版はgzip関連のコマンドを提供していません。
- 対話入力には、各コマンドがWashの端末入出力APIを利用する必要があります。Like-Cなど、プログラム独自のブラウザ要件がある場合もあります。

## 開発環境での起動

```sh
npm ci
npm run web
```

ローカルで確認するには `npm run typecheck` と `npm run test:web` を実行します。デスクトップ版VS Codeでは **Run Web Extension** からWeb拡張ホストを起動できます。公開前のVSIXは `npm exec --package @vscode/vsce -- vsce package --no-dependencies` で作成でき、ビルド済みバンドルとライセンス通知が含まれます。

[要件定義](docs/requirements.md)、[基本設計](docs/design.md)、[リリースタスク](TASK.md)も参照してください。

## 不具合報告と機能リクエスト

ブラウザのバージョン、実行したコマンド、短い再現手順を添えて報告してください。[vscode-wash Issues](https://github.com/kmmz532/vscode-wash/issues)

## ライセンス

[MIT](LICENSE)。バンドルに含まれる依存のライセンスは [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) を参照してください。
