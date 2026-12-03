import * as vscode from "vscode";
import { WashFsError, type WashFileStat, type WashFileSystem, type WashFileType, type WashFsErrorCode } from "wash";

/** VS Codeのワークスペースフォルダーを、vscode.workspace.fs経由でWashFileSystemとして公開する。 */
export class WorkspaceFileSystem implements WashFileSystem {
  constructor(private readonly root: vscode.Uri, readonly readOnly = false) {}

  private uri(path: string): vscode.Uri {
    return path === "/" ? this.root : vscode.Uri.joinPath(this.root, path);
  }

  async stat(path: string): Promise<WashFileStat> {
    const stat = await call(() => vscode.workspace.fs.stat(this.uri(path)));
    return { type: toType(stat.type), size: stat.size, mtime: new Date(stat.mtime) };
  }

  readFile(path: string): Promise<Uint8Array> {
    return call(() => vscode.workspace.fs.readFile(this.uri(path)));
  }

  writeFile(path: string, data: Uint8Array): Promise<void> {
    return call(() => vscode.workspace.fs.writeFile(this.uri(path), data));
  }

  async readDirectory(path: string): Promise<[string, WashFileType][]> {
    const entries = await call(() => vscode.workspace.fs.readDirectory(this.uri(path)));
    return entries.map(([name, type]) => [name, toType(type)]);
  }

  createDirectory(path: string): Promise<void> {
    return call(() => vscode.workspace.fs.createDirectory(this.uri(path)));
  }

  delete(path: string, options: { recursive: boolean }): Promise<void> {
    return call(() => vscode.workspace.fs.delete(this.uri(path), { recursive: options.recursive, useTrash: false }));
  }

  rename(from: string, to: string): Promise<void> {
    return call(() => vscode.workspace.fs.rename(this.uri(from), this.uri(to), { overwrite: true }));
  }
}

/**
 * 開いているワークスペースフォルダーのマウント表を作る。
 * フォルダーが1つなら /workspace、複数なら /workspace/<フォルダー名> にマウントする。
 */
export function workspaceMounts(): Record<string, WashFileSystem> {
  const mode = vscode.workspace.getConfiguration("wash").get<string>("workspaceMount", "readWrite");
  if (mode === "disabled") return {};
  const readOnly = mode === "readOnly";
  const folders = vscode.workspace.workspaceFolders ?? [];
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
