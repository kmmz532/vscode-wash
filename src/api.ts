// WashApiの型。外部の拡張機能が参照できるよう、vscode以外に依存しない形で定義する。
// 仕様は docs/api.md を参照。
import type * as vscode from "vscode";

/** 他の拡張機能へ公開するAPI。vscode.extensions.getExtension("kmmz1127.vscode-wash") の activate() で取得する。 */
export interface WashApi {
  /** APIの版。機能を追加するたびに1つ増やす。 */
  readonly version: number;
  /** コマンドを登録する。開いているターミナルにも次の入力行から反映する。名前が重複または不正な場合はエラーを投げる。 */
  registerCommand(command: WashCommand): vscode.Disposable;
  /**
   * 既定の別名を登録する。expansion が undefined を返す間は無効とする。名前が重複または不正な場合はエラーを投げる。
   * 同名の別名やコマンドがターミナルに既にある場合、そのターミナルには別名を作らない。
   */
  registerAlias(name: string, expansion: () => string | undefined): vscode.Disposable;
}

export interface WashCommand {
  name: string;
  run(args: string[], ctx: WashCommandContext): Promise<ExecResult>;
  /** 1行の説明。補完候補の一覧に表示する。 */
  description?: string;
  /**
   * 引数の補完候補を返す。args の最後の要素は入力中の単語で、空文字列の場合もある。
   * 候補の引用符付けと区切りの空白はWashが付ける。/ で終わる候補には空白を付けない。
   * エラーまたは1秒以内に応答しない場合、Washはパスの補完に切り替える。
   */
  complete?(args: string[], ctx: WashCommandContext): Promise<string[]>;
}

export interface WashCommandContext {
  /** Washのパス空間のファイルシステム。相対パスは cwd を基準とし、読み取り専用のマウントへの変更を拒否する。 */
  fs: WashFileSystem;
  /** 同じシェルで1行を実行する。cd や export の結果は呼び出し元へ引き継がない。 */
  exec(line: string, options?: { stdin?: string; signal?: AbortSignal }): Promise<ExecResult>;
  /**
   * Washのパスを vscode.Uri に変換する。相対パスは cwd を基準とする。
   * メモリ上のパスやマウントが無効な場合は undefined を返す。ファイルの変更には fs を使用する。
   */
  toUri(path: string): vscode.Uri | undefined;
  cwd: string;
  env: Record<string, string>;
  /** パイプ・リダイレクトの入力。端末に直接接続されている場合は空。 */
  stdin: string;
  /** 端末に直接接続されている場合の入出力。 */
  terminal?: WashTerminal;
  signal?: AbortSignal;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface WashTerminal {
  /** 1行を読む。改行を含む。EOFでは null を返す。 */
  readLine(): Promise<string | null>;
  write(text: string): void;
  /** 端末の列数。不明な場合は undefined。 */
  readonly columns?: number;
  /** 端末の行数。不明な場合は undefined。 */
  readonly rows?: number;
}

export type WashFileType = "file" | "directory";

export interface WashFileStat {
  type: WashFileType;
  size: number;
  mtime: Date;
  mode?: number;
  identity?: string;
}

export type WashFsErrorCode = "ENOENT" | "EEXIST" | "ENOTDIR" | "EISDIR" | "EACCES" | "EROFS" | "ENOTEMPTY" | "EIO";

/** ファイル操作が投げるエラー。code で原因を判別する。 */
export interface WashFsError extends Error {
  readonly code: WashFsErrorCode;
}

export interface WashFileSystem {
  readonly readOnly?: boolean;
  stat(path: string): Promise<WashFileStat>;
  chmod?(path: string, mode: number): Promise<void>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  readDirectory(path: string): Promise<[name: string, type: WashFileType][]>;
  createDirectory(path: string): Promise<void>;
  delete(path: string, options: { recursive: boolean }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}
