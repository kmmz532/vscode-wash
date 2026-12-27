import * as vscode from "vscode";
import { WashFsError, type WashFileSystem } from "wash";

export interface History {
  readonly limit: number;
  load(): Promise<string[]>;
  append(line: string): Promise<void>;
  clear(): Promise<void>;
}

const PATH = "/user/.wash_history";

/**
 * コマンド履歴。既定ではbashの ~/.bash_history と同じく ~/.wash_history に保存し、
 * 新しいターミナルは保存済みの履歴から始める。
 */
export class CommandHistory implements History {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly home: () => Promise<Pick<WashFileSystem, "readFile" | "writeFile">>) {}

  get limit(): number {
    return Math.max(0, Math.floor(config().get<number>("history.size", 1000)));
  }

  async load(): Promise<string[]> {
    if (!this.persistent()) return [];
    await this.pending;
    return this.trim(await this.read(await this.home()));
  }

  append(line: string): Promise<void> {
    if (!this.persistent()) return Promise.resolve();
    const result = this.pending.then(async () => {
      const home = await this.home();
      const lines = this.trim([...await this.read(home), line]);
      await home.writeFile(PATH, new TextEncoder().encode(lines.map((item) => item + "\n").join("")));
    });
    this.pending = result.catch(() => {});
    return result;
  }

  clear(): Promise<void> {
    if (!this.persistent()) return Promise.resolve();
    const result = this.pending.then(async () => {
      const home = await this.home();
      await home.writeFile(PATH, new Uint8Array());
    });
    this.pending = result.catch(() => {});
    return result;
  }

  private persistent(): boolean {
    return config().get<string>("history.persistence", "persistent") === "persistent";
  }

  private trim(lines: string[]): string[] {
    const size = this.limit;
    return size === 0 ? [] : lines.slice(-size);
  }

  private async read(home: Pick<WashFileSystem, "readFile">): Promise<string[]> {
    try {
      return new TextDecoder().decode(await home.readFile(PATH)).split("\n").filter((line) => line !== "");
    } catch (error) {
      if (error instanceof WashFsError && error.code === "ENOENT") return [];
      throw error;
    }
  }
}

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("wash");
}
