import * as vscode from "vscode";
import type { ExecResult, WashShell } from "wash";

/** WashShellをVS Codeのターミナルへ接続する。行編集と履歴はここで扱う。 */
export class WashPty implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;

  private shell?: WashShell & { exec(line: string, signal: AbortSignal, terminal: TerminalInput): Promise<ExecResult> };
  private line = "";
  private cursor = 0;
  private readonly history: string[] = [];
  private historyIndex = 0;
  private running?: AbortController;
  private terminalInput?: TerminalInput;

  constructor(private readonly createShell: () => Promise<WashShell>) {}

  async open(): Promise<void> {
    this.write("Wash (Web Unix-like Shell)\r\n");
    try {
      this.shell = await this.createShell();
    } catch (error) {
      this.write(`wash: failed to start: ${String(error)}\r\n`);
      this.closeEmitter.fire(1);
      return;
    }
    this.prompt();
  }

  close(): void {
    this.running?.abort();
    this.terminalInput?.end();
  }

  handleInput(data: string): void {
    if (!this.shell) return;
    if (this.running) {
      if (data === "\x03") {
        this.running.abort();
        this.terminalInput?.end();
      } else {
        this.terminalInput?.accept(data);
      }
      return;
    }
    switch (data) {
      case "\r":
        void this.submit();
        return;
      case "\x7f":
        if (this.cursor > 0) {
          this.line = this.line.slice(0, this.cursor - 1) + this.line.slice(this.cursor);
          this.cursor--;
          this.redraw();
        }
        return;
      case "\x03":
        this.write("^C\r\n");
        this.line = "";
        this.cursor = 0;
        this.prompt();
        return;
      case "\x1b[A":
        this.recall(-1);
        return;
      case "\x1b[B":
        this.recall(1);
        return;
      case "\x1b[D":
        if (this.cursor > 0) this.cursor--, this.redraw();
        return;
      case "\x1b[C":
        if (this.cursor < this.line.length) this.cursor++, this.redraw();
        return;
    }
    if (data.startsWith("\x1b")) return;
    const text = data.replace(/[\x00-\x1f]/g, "");
    this.line = this.line.slice(0, this.cursor) + text + this.line.slice(this.cursor);
    this.cursor += text.length;
    this.redraw();
  }

  private async submit(): Promise<void> {
    const line = this.line;
    this.line = "";
    this.cursor = 0;
    this.write("\r\n");
    if (line.trim() !== "") {
      this.history.push(line);
      this.historyIndex = this.history.length;
      if (/^\s*exit\s*$/.test(line)) {
        this.closeEmitter.fire(0);
        return;
      }
      this.running = new AbortController();
      try {
        const input = new TerminalInput((text) => this.write(toTerminal(text)));
        this.terminalInput = input;
        const result = await this.shell!.exec(line, this.running.signal, input);
        this.write(toTerminal(result.stdout));
        this.write(toTerminal(result.stderr));
      } catch (error) {
        this.write(`wash: ${String(error)}\r\n`);
      } finally {
        this.terminalInput?.end();
        this.terminalInput = undefined;
        this.running = undefined;
      }
    }
    this.prompt();
  }

  private recall(delta: number): void {
    const index = this.historyIndex + delta;
    if (index < 0 || index > this.history.length) return;
    this.historyIndex = index;
    this.line = this.history[index] ?? "";
    this.cursor = this.line.length;
    this.redraw();
  }

  private promptText(): string {
    return `\x1b[32m${this.shell?.cwd ?? ""}\x1b[0m$ `;
  }

  private prompt(): void {
    this.write(this.promptText());
  }

  private redraw(): void {
    const back = this.line.length - this.cursor;
    this.write(`\r\x1b[K${this.promptText()}${this.line}${back > 0 ? `\x1b[${back}D` : ""}`);
  }

  private write(text: string): void {
    if (text) this.writeEmitter.fire(text);
  }
}

function toTerminal(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

// This is the structural contract passed to WashShell.exec for direct commands.
class TerminalInput {
  private line = "";
  private eof = false;
  private readonly queued: string[] = [];
  private waiting?: (line: string | null) => void;

  constructor(readonly write: (text: string) => void) {}

  readLine(): Promise<string | null> {
    const next = this.queued.shift();
    if (next !== undefined) return Promise.resolve(next);
    if (this.eof) return Promise.resolve(null);
    return new Promise((resolve) => { this.waiting = resolve; });
  }

  accept(data: string): void {
    if (this.eof || data.startsWith("\x1b")) return;
    for (const key of data.replace(/\r\n/g, "\n")) {
      if (key === "\r" || key === "\n") {
        const submitted = this.line + "\n";
        this.line = "";
        this.write("\n");
        this.submit(submitted);
      } else if (key === "\x04") {
        if (!this.line) {
          this.end();
          return;
        }
        const submitted = this.line;
        this.line = "";
        this.submit(submitted);
      } else if (key === "\x7f" && this.line) {
        this.line = Array.from(this.line).slice(0, -1).join("");
        this.write("\b \b");
      } else if (key >= " " && key !== "\x7f") {
        this.line += key;
        this.write(key);
      }
    }
  }

  end(): void {
    this.eof = true;
    this.waiting?.(null);
    this.waiting = undefined;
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
