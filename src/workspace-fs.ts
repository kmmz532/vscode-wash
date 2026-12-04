import * as vscode from "vscode";
import { WashFsError, type WashFileStat, type WashFileSystem, type WashFileType, type WashFsErrorCode } from "wash";

interface ModeStorage {
  state: vscode.Memento;
  key: string;
}

function isAtOrBelow(path: string, root: string): boolean {
  return path === root || path.startsWith(root === "/" ? root : root + "/");
}

/** VS Codeのワークスペースフォルダーを、vscode.workspace.fs経由でWashFileSystemとして公開する。 */
export class WorkspaceFileSystem implements WashFileSystem {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly root: vscode.Uri,
    readonly readOnly = false,
    private readonly modes?: ModeStorage,
  ) {}

  private ordered<T>(run: () => Promise<T>): Promise<T> {
    if (!this.modes) return run();
    const result = this.pending.then(run);
    this.pending = result.catch(() => {});
    return result;
  }

  private async updateModes(update: (modes: Map<string, number>) => boolean): Promise<void> {
    if (!this.modes) return;
    const { state, key } = this.modes;
    const entries = new Map(state.get<[string, number][]>(key, []));
    if (update(entries)) await state.update(key, [...entries]);
  }

  private uri(path: string): vscode.Uri {
    return path === "/" ? this.root : vscode.Uri.joinPath(this.root, path);
  }

  stat(path: string): Promise<WashFileStat & { mode?: number }> {
    return this.ordered(async () => {
      const stat = await call(() => vscode.workspace.fs.stat(this.uri(path)));
      const mode = this.modes?.state.get<[string, number][]>(this.modes.key, []).find(([item]) => item === path)?.[1];
      return { type: toType(stat.type), size: stat.size, mtime: new Date(stat.mtime), mode };
    });
  }

  chmod(path: string, mode: number): Promise<void> {
    return this.ordered(async () => {
      await call(() => vscode.workspace.fs.stat(this.uri(path)));
      await this.updateModes((entries) => {
        const permissions = mode & 0o777;
        if (entries.get(path) === permissions) return false;
        entries.set(path, permissions);
        return true;
      });
    });
  }

  readFile(path: string): Promise<Uint8Array> {
    return call(() => vscode.workspace.fs.readFile(this.uri(path)));
  }

  writeFile(path: string, data: Uint8Array): Promise<void> {
    return this.ordered(() => call(() => vscode.workspace.fs.writeFile(this.uri(path), data)));
  }

  async readDirectory(path: string): Promise<[string, WashFileType][]> {
    const entries = await call(() => vscode.workspace.fs.readDirectory(this.uri(path)));
    return entries.map(([name, type]) => [name, toType(type)]);
  }

  createDirectory(path: string): Promise<void> {
    return this.ordered(() => this.createDirectoryWithParents(path));
  }

  private async createDirectoryWithParents(path: string): Promise<void> {
    const create = () => call(() => vscode.workspace.fs.createDirectory(this.uri(path)));
    try {
      await create();
    } catch (error) {
      const slash = path.lastIndexOf("/");
      if (!(error instanceof WashFsError) || error.code !== "ENOENT" || slash <= 0) throw error;
      await this.createDirectoryWithParents(path.slice(0, slash));
      await create();
    }
  }

  delete(path: string, options: { recursive: boolean }): Promise<void> {
    return this.ordered(async () => {
      await call(() => vscode.workspace.fs.delete(this.uri(path), { recursive: options.recursive, useTrash: false }));
      await this.updateModes((entries) => {
        let changed = false;
        for (const entry of entries.keys()) {
          if (isAtOrBelow(entry, path)) changed = entries.delete(entry) || changed;
        }
        return changed;
      });
    });
  }

  rename(from: string, to: string): Promise<void> {
    return this.ordered(async () => {
      await call(() => vscode.workspace.fs.rename(this.uri(from), this.uri(to), { overwrite: true }));
      await this.updateModes((entries) => {
        const moved = [...entries].filter(([entry]) => isAtOrBelow(entry, from));
        let changed = moved.length > 0;
        for (const entry of entries.keys()) {
          if (isAtOrBelow(entry, from) || isAtOrBelow(entry, to)) changed = entries.delete(entry) || changed;
        }
        for (const [entry, mode] of moved) entries.set(to + entry.slice(from.length), mode);
        return changed;
      });
    });
  }
}

/**
 * 開いているワークスペースフォルダーのマウント表を作る。
 * フォルダーが1つなら /workspace、複数なら /workspace/<フォルダー名> にマウントする。
 */
export function workspaceMounts(
  folders: readonly vscode.WorkspaceFolder[] = vscode.workspace.workspaceFolders ?? [],
): Record<string, WashFileSystem> {
  const mode = vscode.workspace.getConfiguration("wash").get<string>("workspaceMount", "readWrite");
  if (mode === "disabled") return {};
  const readOnly = mode === "readOnly";
  if (folders.length === 1) return { "/workspace": new WorkspaceFileSystem(folders[0].uri, readOnly) };
  return Object.fromEntries(folders.map((folder) => [`/workspace/${folder.name}`, new WorkspaceFileSystem(folder.uri, readOnly)]));
}

function toType(type: vscode.FileType): WashFileType {
  return type & vscode.FileType.Directory ? "directory" : "file";
}

const ERROR_CODES: Record<string, WashFsErrorCode> = {
  FileNotFound: "ENOENT",
  FileExists: "EEXIST",
  FileNotADirectory: "ENOTDIR",
  FileIsADirectory: "EISDIR",
  NoPermissions: "EACCES",
};

async function call<T>(run: () => Thenable<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const code = error instanceof vscode.FileSystemError ? ERROR_CODES[error.code] : undefined;
    throw new WashFsError(code ?? "EIO", error instanceof Error ? error.message : String(error));
  }
}
