import * as vscode from "vscode";
import git, { type FsClient } from "isomorphic-git";
import type { WashApi } from "../extension";
import { runInTerminal } from "./index";

function workspaceClient(root: vscode.Uri, readOnly: boolean): FsClient {
  const fileSystem = vscode.workspace.fs;
  const uri = (path: string) => vscode.Uri.joinPath(root, path.replace(/^\/+/, ""));
  const writable = () => {
    if (readOnly) throw new Error("git status attempted to modify the workspace.");
  };
  async function fileOperation<T>(operation: () => Thenable<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
        throw Object.assign(new Error(error.message), { code: "ENOENT" });
      }
      throw error;
    }
  }
  const stat = async (path: string) => {
    const entry = await fileOperation(() => fileSystem.stat(uri(path)));
    const directory = Boolean(entry.type & vscode.FileType.Directory);
    if (entry.type & vscode.FileType.SymbolicLink) throw new Error(`Unsupported symbolic link: ${path}`);
    return {
      mode: directory ? 0o40755 : 0o100644,
      size: entry.size,
      mtimeMs: entry.mtime,
      ctimeMs: entry.ctime,
      uid: 0, gid: 0, ino: 0, dev: 0,
      isFile: () => !directory,
      isDirectory: () => directory,
      isSymbolicLink: () => false,
    };
  };
  return {
    promises: {
      async readFile(path: string, options?: string | { encoding?: string }) {
        const bytes = await fileOperation(() => fileSystem.readFile(uri(path)));
        const encoding = typeof options === "string" ? options : options?.encoding;
        return encoding ? new TextDecoder().decode(bytes) : bytes;
      },
      async writeFile(path: string, data: string | Uint8Array) {
        writable();
        const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
        await fileOperation(() => fileSystem.writeFile(uri(path), bytes));
      },
      async readdir(path: string) {
        const items = await fileOperation(() => fileSystem.readDirectory(uri(path)));
        return items.map(([name]) => name);
      },
      async mkdir(path: string) { writable(); await fileOperation(() => fileSystem.createDirectory(uri(path))); },
      async unlink(path: string) { writable(); await fileOperation(() => fileSystem.delete(uri(path))); },
      async rmdir(path: string) { writable(); await fileOperation(() => fileSystem.delete(uri(path))); },
      stat: (path: string) => stat(path),
      lstat: (path: string) => stat(path),
    },
  };
}

export async function run(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) throw new Error("Expected a workspace folder.");
  const name = `git-status-${Date.now()}`;
  const root = vscode.Uri.joinPath(folder.uri, name);
  const fs = workspaceClient(root, false);
  const statusFs = workspaceClient(root, true);
  const encode = (value: string) => new TextEncoder().encode(value);
  await vscode.workspace.fs.createDirectory(root);
  try {
    await git.init({ fs, dir: "/" });
    const tracked = vscode.Uri.joinPath(root, "tracked.txt");
    await vscode.workspace.fs.writeFile(tracked, encode("original"));
    await git.add({ fs, dir: "/", filepath: "tracked.txt" });
    await git.commit({ fs, dir: "/", message: "Fixture", author: { name: "Wash test", email: "test@example.invalid" } });
    await vscode.workspace.fs.writeFile(tracked, encode("modified"));
    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(root, "untracked.txt"), encode("new"));
    const api = await vscode.extensions.getExtension<WashApi>("kmmz1127.vscode-wash")!.activate();
    const registered = api.registerCommand({
      name: "git",
      async run(args, { cwd }) {
        if (args.join(" ") !== "status --short" || cwd !== "/workspace/" + name) {
          return { stdout: "", stderr: "git status --short requires the fixture repository.\n", exitCode: 1 };
        }
        const matrix = await git.statusMatrix({ fs: statusFs, dir: "/", refresh: false });
        const stdout = matrix.flatMap(([file, head, work, stage]) => {
          if (head === 1 && work === 2 && stage === 1) return [` M ${file}\n`];
          if (head === 0 && work === 2 && stage === 0) return [`?? ${file}\n`];
          return [];
        }).join("");
        return { stdout, stderr: "", exitCode: 0 };
      },
    });
    try {
      await runInTerminal(`cd ${name} && git status --short`, " M tracked.txt\r\n?? untracked.txt\r\n");
    } finally {
      registered.dispose();
    }
  } finally {
    await vscode.workspace.fs.delete(root, { recursive: true });
  }
  console.log("WASH_GIT_STATUS_OK");
}
