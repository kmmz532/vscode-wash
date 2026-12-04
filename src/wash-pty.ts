import * as vscode from "vscode";
import type { WashShell, WashTerminal } from "wash";
import type { History } from "./history";
import { charWidth, LineEditor, splitKeys } from "./line-editor";

/** WashShellをVS Codeのターミナルへ接続する。行編集と履歴はここで扱う。 */
export class WashPty implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;

  private shell?: WashShell;
  private failed = false;
  private entries: string[] = [];
  private readonly editor = new LineEditor((text) => this.write(text), () => this.entries);
  private pendingInput = "";
  private running?: AbortController;
  private terminalInput?: TerminalInput;
  private completing = false;

  constructor(
    private readonly createShell: () => Promise<WashShell>,
    private readonly history: History,
  ) {}

  async open(dimensions: vscode.TerminalDimensions | undefined): Promise<void> {
    if (dimensions) this.editor.columns = dimensions.columns;
    this.write("Wash (Web Unix-like Shell)\r\n");
    try {
      [this.shell, this.entries] = await Promise.all([this.createShell(), this.history.load()]);
    } catch (error) {
      this.failed = true;
      this.write(`wash: failed to start: ${String(error)}\r\nPress any key to close the terminal.\r\n`);
      return;
    }
    this.showPrompt();
    this.drain();
  }

  close(): void {
    this.running?.abort();
    this.terminalInput?.end();
  }

  setDimensions(dimensions: vscode.TerminalDimensions): void {
    this.editor.columns = dimensions.columns;
  }

  handleInput(data: string): void {
    if (this.failed) {
      this.closeEmitter.fire(1);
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
    if (this.running || this.completing || !this.shell) return;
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
        this.closeEmitter.fire(0);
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
        void this.history.append(line);
      }
      this.running = new AbortController();
      let output = "";
      const write = (text: string) => {
        if (text) output = text;
        this.write(toTerminal(text));
      };
      try {
        const input = new TerminalInput(write);
        this.terminalInput = input;
        const result = await this.shell!.exec(line, this.running.signal, input);
        write(result.stdout);
        write(result.stderr);
        if (result.exited) {
          this.closeEmitter.fire(result.exitCode);
          return;
        }
      } catch (error) {
        write(`wash: ${String(error)}\n`);
      } finally {
        this.pendingInput += this.terminalInput?.end() ?? "";
        this.terminalInput = undefined;
        this.running = undefined;
      }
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
      const { start, candidates } = await this.shell!.complete?.(text) ?? { start: 0, candidates: [] };
      const word = text.slice(start);
      const common = commonPrefix(candidates);
      if (candidates.length === 0) {
        this.write("\x07");
      } else if (candidates.length === 1 || common.length > word.length) {
        this.editor.replaceBeforeCursor(start, candidates.length === 1 ? candidates[0] : common);
      } else {
        this.editor.finish(this.promptText());
        const names = candidates.map((candidate) => candidate.trimEnd().replace(/^.*\/(?=.)/, ""));
        this.write(names.join("  ") + "\r\n");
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
    return `\x1b[32m${this.shell?.cwd ?? ""}\x1b[0m$ `;
  }

  private showPrompt(): void {
    this.editor.reset();
    this.editor.render(this.promptText());
  }

  private write(text: string): void {
    if (text) this.writeEmitter.fire(text);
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

// This is the structural contract passed to WashShell.exec for direct commands.
class TerminalInput implements WashTerminal {
  private chars: string[] = [];
  private eof = false;
  private readonly queued: string[] = [];
  private waiting?: (line: string | null) => void;
  /** プログラムが端末を読む前に届いた入力。読まれなければシェルへ戻す。 */
  private typeahead: string | undefined = "";

  constructor(readonly write: (text: string) => void) {}

  readLine(): Promise<string | null> {
    if (this.typeahead !== undefined) {
      const typed = this.typeahead;
      this.typeahead = undefined;
      this.accept(typed);
    }
    const next = this.queued.shift();
    if (next !== undefined) return Promise.resolve(next);
    if (this.eof) return Promise.resolve(null);
    return new Promise((resolve) => { this.waiting = resolve; });
  }

  accept(data: string): void {
    if (this.typeahead !== undefined) {
      this.typeahead += data;
      return;
    }
    for (const key of splitKeys(data)) {
      if (this.eof) return;
      if (key === "\r" || key === "\n") {
        const submitted = this.chars.join("") + "\n";
        this.chars = [];
        this.write("\n");
        this.submit(submitted);
      } else if (key === "\x04") {
        if (this.chars.length === 0) {
          this.end();
          return;
        }
        const submitted = this.chars.join("");
        this.chars = [];
        this.submit(submitted);
      } else if (key === "\x7f" || key === "\b") {
        const removed = this.chars.pop();
        if (removed) this.erase(charWidth(removed));
      } else if (key === "\x15") {
        this.erase(this.chars.reduce((width, char) => width + charWidth(char), 0));
        this.chars = [];
      } else if (!key.startsWith("\x1b") && key >= " ") {
        this.chars.push(key);
        this.write(key);
      }
    }
  }

  /** 入力を終える。プログラムが一度も読まなかった入力を返す。 */
  end(): string {
    this.eof = true;
    this.waiting?.(null);
    this.waiting = undefined;
    const unread = this.typeahead ?? "";
    this.typeahead = undefined;
    return unread;
  }

  private erase(width: number): void {
    if (width > 0) this.write("\b".repeat(width) + " ".repeat(width) + "\b".repeat(width));
  }

  private submit(line: string): void {
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = undefined;
      resolve(line);
    } else {
      this.queued.push(line);
    }
  }
}
