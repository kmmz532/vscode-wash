# WashApi 設計

[基本設計](design.md) · [要件定義](requirements.md)

WashApiは、他の拡張機能がWashにコマンドと別名を追加するためのAPIである。本書は初回リリースの版1を定める。

## Wash プラグインを作る

VS Code 拡張から Wash ターミナルにコマンドを追加する例です。自分のアプリにシェルを組み込む場合は、[Wash 本体のコマンド追加ガイド](https://github.com/kmmz532/wash/blob/main/docs/shell-io-and-mounts.md#追加コマンドを作る)を参照してください。

### 1. 拡張機能を設定する

新しい VS Code Web 拡張の `package.json` に次の項目を追加します。起動後にプラグインが有効化され、Wash にコマンドを登録します。Wash の機能が必須のプラグインでは、`extensionDependencies` を宣言するとインストール時に Wash も取得されます。 [VS Code の Web 拡張ガイド](https://code.visualstudio.com/api/extension-guides/web-extensions)

```json
{
  "browser": "./dist/extension.js",
  "activationEvents": ["onStartupFinished"],
  "extensionDependencies": ["kmmz1127.vscode-wash"]
}
```

### 2. コマンドと別名を登録する

使う Wash のリリースに対応する [`src/api.ts`](../src/api.ts) をプラグインの `src/wash-api.ts` にコピーし、型だけを参照します。実行時の API は有効化した Wash 拡張から受け取ります。

```ts
import * as vscode from "vscode";
import type { WashApi } from "./wash-api";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const wash = vscode.extensions.getExtension<WashApi>("kmmz1127.vscode-wash");
  const api = await wash?.activate();
  if (!api || api.version < 1) {
    throw new Error("Wash API version 1 or later is required.");
  }

  context.subscriptions.push(api.registerCommand({
    name: "wash-hello",
    description: "Greet someone by argument or standard input",
    async run(args, ctx) {
      const name = args.join(" ") || ctx.stdin.trim() || "Wash";
      return { stdout: `Hello, ${name}!\n`, stderr: "", exitCode: 0 };
    },
    async complete(args) {
      const prefix = args.at(-1) ?? "";
      return ["Ada", "Grace"].filter((name) => name.startsWith(prefix));
    },
  }));

  context.subscriptions.push(api.registerAlias("wash-hi", () => "wash-hello"));
}
```

`context.subscriptions` に登録の戻り値を入れると、拡張の無効化時に登録が解除されます。Wash 連携が任意なら `extensionDependencies` を外し、Wash が見つかったときだけ登録します。

### 3. ビルドして試す

Web 拡張としてビルドします。esbuild を使う場合は次のコマンドで、マニフェストの `browser` が指すファイルを作れます。

```sh
npm install -D esbuild
npx esbuild src/extension.ts --bundle --platform=browser --format=cjs --external:vscode --outfile=dist/extension.js
```

型チェックに使う `@types/vscode` は、プラグインの `engines.vscode` に合わせます。

Wash をソースからビルドして一緒に試す場合は、プラグインのルートから次のように起動できます。`../vscode-wash` はビルド済みの Wash 拡張があるフォルダーに置き換えてください。

```sh
npx @vscode/test-web --extensionDevelopmentPath=. --extensionPath=../vscode-wash .
```

開発ホストのコマンドパレットから **Wash: Open Terminal** を実行します。

```sh
wash-hello Ada
printf 'Grace' | wash-hello
wash-hi
```

順に `Hello, Ada!`、`Hello, Grace!`、`Hello, Wash!` が表示されます。`wash-hello G` の後で Tab を押すと `Grace` が補完されます。ファイル操作には `ctx.fs` を使い、時間のかかる処理には `ctx.signal` を渡してください。

既存のプラグインでは [Wash Git の登録コード](https://github.com/kmmz532/wash-git/blob/main/src/extension.ts)も参考になります。

## 責任分担

| 対象 | 責任 | VS Codeへの依存 |
| --- | --- | --- |
| wash | シェル、ファイルシステムの抽象、補完、行編集とキー入力の処理 | なし |
| vscode-wash | ターミナル、マウント、設定、履歴、WashApiの提供 | あり |
| WashApiを利用する拡張機能（Like-C、`wash-git` など） | コマンドの実装と登録 | 登録部分のみ |

利用側の拡張機能は、マウントの構成やvscode-washの設定を直接参照しない。パスの変換、読み取り専用の判定、ファイル操作はWashApiを通じて行う。

行編集、キー入力の分解、文字幅の計算は、washが公開する。vscode-washのプロンプトと実行中プログラムへの入力、Like-Cの実行用ターミナルは、いずれもこの実装を使用する。

## 取得方法

```ts
const extension = vscode.extensions.getExtension<WashApi>("kmmz1127.vscode-wash");
const api = await extension?.activate();
```

Wash を必須とする拡張は `package.json` の `extensionDependencies` に `kmmz1127.vscode-wash` を指定する。

## 版

`api.version` は整数で、初回リリースは `1` とする。以降は機能を追加するたびに1つ増やし、利用側は版の値で機能の有無を判断する。

```ts
if (api.version >= 2) {
  // 版2で追加された機能を使用する
}
```

`WashTerminal` など、vscode-washやほかのホストが実装し、コマンドが利用する型へのメンバー追加は、任意のメンバーで行う。必須のメンバーを追加すると、追加前のホストの実装が型チェックを通らなくなるためである。コマンドは任意のメンバーの有無を確かめてから利用する。

互換性のない変更は行わない。やむを得ず変更する場合は、旧来の動作を少なくとも1つの版のあいだ残し、READMEで廃止を予告する。

## API

### WashApi

| メンバー | 内容 |
| --- | --- |
| `version` | APIの版 |
| `registerCommand(command)` | コマンドを登録する。返り値の `Disposable` で解除する。名前が重複または不正な場合はエラーを投げる |
| `registerAlias(name, expansion)` | 既定の別名を登録する。`expansion` が `undefined` を返す間は無効とする。名前が重複または不正な場合はエラーを投げる。同名の別名やコマンドがターミナルに既にある場合、そのターミナルには別名を作らない |

名前には `^[a-zA-Z_][a-zA-Z0-9_+-]*$` に一致する文字列を使用する。

### WashCommand

| メンバー | 内容 |
| --- | --- |
| `name` | コマンド名 |
| `run(args, ctx)` | コマンドを実行し、`stdout`、`stderr`、`exitCode` を返す |
| `description?` | 1行の説明。`help` と補完候補の一覧に表示する |
| `complete?(args, ctx)` | 引数の補完候補を返す |

`complete` の `args` には、コマンド名より後の単語を渡す。最後の要素は入力中の単語で、空文字列の場合もある。返り値は、最後の単語を置き換える候補の配列とする。候補の引用符付けと区切りの空白はWashが付ける。`/` で終わる候補には空白を付けない。`ctx` は `run` と同じだが、`stdin` は空、`terminal` は未設定とする。

`complete` がエラーを投げた場合や1秒以内に応答しない場合、Washはパスの補完に切り替える。

### WashCommandContext

| メンバー | 内容 |
| --- | --- |
| `cwd`、`env`、`stdin`、`signal` | 作業ディレクトリ、環境変数、パイプ・リダイレクトの入力、中断シグナル |
| `terminal?` | 端末に直接接続されている場合の入出力。`readLine()`、`write(text)`、端末の列数と行数（`columns?`、`rows?`）を持つ |
| `fs` | Washのパス空間のファイルシステム。相対パスは `cwd` を基準とし、読み取り専用のマウントへの変更を拒否する |
| `exec(line, options?)` | 同じシェルで1行を実行する。`cd` や `export` の結果は呼び出し元へ引き継がない |
| `toUri(path)` | Washのパスを `vscode.Uri` に変換する |

`toUri` はワークスペースと拡張ストレージのマウント配下のパスを `vscode.Uri` に変換する。`/tmp` などメモリ上のパス、マウントが無効な場合は `undefined` を返す。返り値は診断の表示やエディターで開く用途に使用し、ファイルの変更には `fs` を使用する。`fs` を使用すれば、読み取り専用の設定が守られる。

## 登録の反映

登録と解除は、開いているターミナルにも反映する。反映は次の入力行から有効になり、実行中のコマンドには影響しない。

- コマンドを解除すると、その名前は `command not found` になる。
- 既定の別名は、そのターミナルで同名の別名・コマンドがない場合に追加する。利用者が `unalias` で解除した別名は、そのターミナルでは再追加しない。

## 型の配布

vscode-washは `src/api.ts` に `WashApi` と関連する型を収める。このファイルは `vscode` の型だけに依存し、利用側が `wash` に依存しなくても型を参照できるようにする。vscode-wash自身もこの型で実装するため、公開する型と実装のずれは型チェックで検出できる。利用側はnpmのGit依存で取得するか、ファイルを複製して使用する。

## 利用例：Like-C

| 用途 | 現在の実装 | WashApiでの実装 |
| --- | --- | --- |
| ソースの読み込み | Washのパスを自前でURIに変換し、`workspace.fs` で読む | `ctx.toUri` で得たURIから読む。保存前のエディターの内容を使えるよう、`workspace.fs` を使用する |
| 成果物の保存 | `workspace.fs` で書き、読み取り専用は設定を直接参照して判定する | `ctx.fs` で書く。`/tmp` にも保存できる |
| 診断の表示 | 自前で変換したURIを使う | `ctx.toUri` で得たURIを使う |
| 実行用ターミナルの入力 | 行編集を複製して持つ | washの行編集を使う |
| 別名 | `gcc`、`g++` | `gcc`、`g++`、`cc`。一般的なMakefileの `$(CC)` が動くようにする |

## 初回リリースで扱わないもの

- 実行用ターミナルをWashApiから作る機能（`runInTerminal`）。行編集をwashに移すことで、利用側が自前で作る負担は小さくなるため、需要を見て判断する。
- 環境変数の既定値の登録。必要になった時点で `registerEnvironment` として検討する。
- 端末に直接接続されていない場合の逐次出力。just-bashが途中出力を受け取る手段を持たないため対応しない。
