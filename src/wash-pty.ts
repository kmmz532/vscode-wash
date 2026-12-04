import * as vscode from "vscode";
import type { WashShell } from "wash";
import { LineEditor, splitKeys, TerminalLineInput } from "wash/terminal";
import type { History } from "./history";

/** WashShellをVS Codeのターミナルへ接続する。行編集と履歴はここで扱う。 */
export class WashPty implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;

  private shell?: WashShell;
  private closed = false;
  private failed = false;
  private entries: string[] = [];
  private readonly editor = new LineEditor((text) => this.write(text), () => this.entries);
  private pendingInput = "";
  private running?: AbortController;
  private terminalInput?: TerminalLineInput;
  private releaseShell?: () => void;
  private completing = false;

  constructor(
    private readonly createShell: () => Promise<{ shell: WashShell; dispose(): void }>,
    private readonly history: History,
  ) {}

  private dimensions?: vscode.TerminalDimensions;

  async open(dimensions: vscode.TerminalDimensions | undefined): Promise<void> {
    if (this.closed) return;
    if (dimensions) this.setDimensions(dimensions);
    this.write("Wash (Web Unix-like Shell)\r\n");
    try {
      const history = this.history.load().catch(() => []);
      const created = await this.createShell();
      if (this.closed) {
        created.dispose();
        return;
      }
      this.releaseShell = created.dispose;
      this.entries = await history;
      if (this.closed) return;
      this.shell = created.shell;
    } catch (error) {
      if (this.closed) return;
      this.failed = true;
      this.write(`wash: failed to start: ${String(error)}\r\nPress any key to close the terminal.\r\n`);
      return;
    }
    this.showPrompt();
    this.drain();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pendingInput = "";
    this.running?.abort();
    this.terminalInput?.end();
    this.releaseShell?.();
    this.releaseShell = undefined;
    this.shell = undefined;
  }

  invalidateWorkspace(): void {
    if (this.closed) return;
    this.close();
    this.writeEmitter.fire("\r\nWash: Workspace folders changed. Open a new Wash terminal to continue.\r\n");
  }

  /** ターミナルを閉じる。登録コマンドの反映対象からも外す。 */
  private exit(code: number): void {
    this.close();
    this.closeEmitter.fire(code);
  }

  setDimensions(dimensions: vscode.TerminalDimensions): void {
    this.dimensions = dimensions;
    this.editor.columns = dimensions.columns;
    if (this.terminalInput) {
      this.terminalInput.columns = dimensions.columns;
      this.terminalInput.rows = dimensions.rows;
    }
  }

  handleInput(data: string): void {
    if (this.closed) return;
    if (this.failed) {
      this.exit(1);
      return;
    }
    if (this.running) {
      if (data.includes("\x03")) {
        this.running.abort();
        this.terminalInput?.end();
      } else {
        this.terminalInput?.accept(data);
      }
      return;
    }
    this.pendingInput += data;
    this.drain();
  }

  /** 溜まった入力を処理する。行が確定したら実行し、残りは実行後に処理する。 */
  private drain(): void {
    if (this.closed || this.running || this.completing || !this.shell) return;
    const keys = splitKeys(this.pendingInput);
    this.pendingInput = "";
    let edited = false;
    for (let index = 0; index < keys.length; index++) {
      const result = this.editor.key(keys[index]);
      if (result === "edited") {
        edited = true;
        continue;
      }
      if (result === "ignored") continue;
      if (edited) this.editor.render(this.promptText());
      edited = false;
      if (result === "submit" || result === "complete") {
        this.pendingInput = keys.slice(index + 1).join("") + this.pendingInput;
        void (result === "submit" ? this.submit() : this.complete());
        return;
      }
      if (result === "interrupt") {
        this.editor.finish(this.promptText());
        this.write("^C\r\n");
        this.showPrompt();
      } else if (result === "eof") {
        this.write("\r\n");
        this.exit(0);
        return;
      } else if (result === "clear") {
        this.write("\x1b[2J\x1b[3J\x1b[H");
        this.editor.screenCleared();
        this.editor.render(this.promptText());
      }
    }
    if (edited) this.editor.render(this.promptText());
  }

  private async submit(): Promise<void> {
    const line = this.editor.text;
    this.editor.finish(this.promptText());
    if (line.trim() !== "") {
      if (!line.startsWith(" ") && this.entries.at(-1) !== line) {
        this.entries.push(line);
        this.entries.splice(0, Math.max(0, this.entries.length - this.history.limit));
        void this.history.append(line).catch(() => {});
      }
      this.running = new AbortController();
      let output = "";
      const write = (text: string) => {
        if (this.closed) return;
        if (text) output = text;
        this.write(toTerminal(text));
      };
      try {
        const input = new TerminalLineInput(write, {
          holdTypeahead: true, columns: this.dimensions?.columns, rows: this.dimensions?.rows,
        });
        this.terminalInput = input;
        const result = await this.shell!.exec(line, this.running.signal, input);
        if (this.closed) return;
        write(result.stdout);
        write(result.stderr);
        if (result.exited) {
          this.exit(result.exitCode);
          return;
        }
      } catch (error) {
        write(`wash: ${String(error)}\n`);
      } finally {
        const typeahead = this.terminalInput?.end() ?? "";
        if (!this.closed) this.pendingInput += typeahead;
        this.terminalInput = undefined;
        this.running = undefined;
      }
      if (this.closed) return;
      // 改行で終わらない出力の後でも、プロンプトを行頭から表示する。
      if (output && !output.endsWith("\n")) this.write("\r\n");
    }
    this.showPrompt();
    this.drain();
  }

  /** Tabキーの補完。候補が1つなら確定し、複数なら共通部分まで補うか一覧を表示する。 */
  private async complete(): Promise<void> {
    this.completing = true;
    try {
      const text = this.editor.beforeCursor;
      const { start, candidates, descriptions } = await this.shell!.complete?.(text) ?? { start: 0, candidates: [] };
      if (this.closed) return;
      const word = text.slice(start);
      const common = commonPrefix(candidates);
      if (candidates.length === 0) {
        this.write("\x07");
      } else if (candidates.length === 1 || common.length > word.length) {
        this.editor.replaceBeforeCursor(start, candidates.length === 1 ? candidates[0] : common);
      } else {
        this.editor.finish(this.promptText());
        const names = candidates.map((candidate) => candidate.trimEnd().replace(/^.*\/(?=.)/, ""));
        if (descriptions) {
          // 説明のあるコマンドを含むときは、1行に1つずつ説明と並べて表示する。
          const width = Math.max(...names.map((name) => name.length));
          this.write(names.map((name) => descriptions[name] ? `${name.padEnd(width)}  ${descriptions[name]}` : name).join("\r\n") + "\r\n");
        } else {
          this.write(names.join("  ") + "\r\n");
        }
      }
    } catch {
      this.write("\x07");
    } finally {
      this.completing = false;
    }
    this.editor.render(this.promptText());
    this.drain();
  }

  private promptText(): string {
    return `\x1b[32m${displayPath(this.shell?.cwd ?? "", this.shell?.home)}\x1b[0m$ `;
  }

  private showPrompt(): void {
    this.editor.reset();
    this.editor.render(this.promptText());
  }

  private write(text: string): void {
    if (text && !this.closed) this.writeEmitter.fire(text);
  }
}

function commonPrefix(values: string[]): string {
  if (values.length === 0) return "";
  let prefix = values[0];
  for (const value of values) {
    while (!value.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  return prefix;
}

function toTerminal(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

/** bashと同じく、ホームディレクトリとその配下を ~ で表す。 */
export function displayPath(cwd: string, home: string | undefined): string {
  if (!home || home === "/") return cwd;
  if (cwd === home) return "~";
  return cwd.startsWith(home + "/") ? "~" + cwd.slice(home.length) : cwd;
}
