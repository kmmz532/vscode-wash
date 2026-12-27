import * as vscode from "vscode";
import { createJustBashShell, type WashCommand as ShellCommand, type WashCommandContext as ShellCommandContext, type WashShell } from "wash";
import type { WashApi, WashCommand, WashCommandContext } from "./api";
import { CommandHistory } from "./history";
import { createMakeCommand } from "./make/make";
import { WashPty } from "./wash-pty";
import { WorkspaceFileSystem, workspaceMounts } from "./workspace-fs";

export type { WashApi, WashCommand, WashCommandContext } from "./api";

/** 現在のWashApiの版。初回リリースは1。版の方針は docs/api.md を参照。 */
export const WASH_API_VERSION = 1;
const NAME = /^[a-zA-Z_][a-zA-Z0-9_+-]*$/;

/** 開いているシェル1つ分。登録と解除を反映するために、解除用の関数を持つ。 */
interface OpenShell {
  shell: WashShell;
  mounts: Record<string, WorkspaceFileSystem>;
  commands: Map<WashCommand, () => void>;
  aliases: Map<string, Promise<() => void>>;
}

export function activate(context: vscode.ExtensionContext): WashApi {
  const commands = new Map<string, WashCommand>();
  const aliases = new Map<string, () => string | undefined>();
  const ptys = new WeakMap<vscode.Pseudoterminal, WashPty>();
  const shells = new Set<OpenShell>();

  let persistent: Promise<Record<string, WorkspaceFileSystem>> | undefined;
  const loadPersistent = async () => {
    const mounts = { "/etc": "etc", "/home": "home", "/usr/bin": "usr-bin" };
    const entries = await Promise.all(Object.entries(mounts).map(async ([mount, name]) => {
      const uri = vscode.Uri.joinPath(context.globalStorageUri, name);
      await vscode.workspace.fs.createDirectory(uri);
      return [mount, new WorkspaceFileSystem(uri, false, { state: context.globalState, key: `wash.modes.${name}` })] as const;
    }));
    return Object.fromEntries(entries);
  };

  const getPersistent = () => persistent ??= loadPersistent().catch((error) => {
    persistent = undefined;
    throw error;
  });
  const history = new CommandHistory(async () => (await getPersistent())["/home"]);

  /** WashApiのコマンドを、シェルのマウント表から toUri を作れるコマンドに変換する。 */
  const adapt = (command: WashCommand, mounts: Record<string, WorkspaceFileSystem>): ShellCommand => {
    const withUri = (ctx: ShellCommandContext): WashCommandContext => ({ ...ctx, toUri: (path) => toUri(mounts, ctx.cwd, path) });
    return {
      name: command.name,
      description: command.description,
      run: (args, ctx) => command.run(args, withUri(ctx)),
      ...(command.complete ? { complete: (args: string[], ctx: ShellCommandContext) => command.complete!(args, withUri(ctx)) } : {}),
    };
  };

  const addCommand = (open: OpenShell, command: WashCommand) => {
    open.commands.set(command, open.shell.registerCommand!(adapt(command, open.mounts)));
  };
  const addAlias = (open: OpenShell, name: string, expand: () => string | undefined) => {
    const expansion = expand();
    if (expansion && open.shell.addDefaultAlias) open.aliases.set(name, open.shell.addDefaultAlias(name, expansion));
  };

  /** ターミナル用のシェルを作り、登録済みのコマンドと別名を加える。dispose で以後の反映対象から外す。 */
  const createShell = async (): Promise<{ shell: WashShell; dispose(): void }> => {
    const workspace = workspaceMounts();
    const mounts = { ...workspace, ...await getPersistent() };
    const shell = await createJustBashShell({ mounts, cwd: Object.keys(workspace).length > 0 ? "/workspace" : undefined });
    const open: OpenShell = { shell, mounts, commands: new Map(), aliases: new Map() };
    for (const command of commands.values()) addCommand(open, command);
    for (const [name, expand] of aliases) addAlias(open, name, expand);
    await Promise.all(open.aliases.values());
    shells.add(open);
    return { shell, dispose: () => shells.delete(open) };
  };

  const createProfile = () => {
    const pty = new WashPty(createShell, history);
    ptys.set(pty, pty);
    return new vscode.TerminalProfile({ name: "Wash", pty });
  };

  context.subscriptions.push(
    vscode.window.registerTerminalProfileProvider("wash.terminal", { provideTerminalProfile: createProfile }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      for (const terminal of vscode.window.terminals) {
        const { pty } = terminal.creationOptions as vscode.ExtensionTerminalOptions;
        if (pty) ptys.get(pty)?.invalidateWorkspace();
      }
    }),
    // プロファイルから作成したターミナルはパネルが自動で表示されない場合があるため、明示的に表示する。
    vscode.window.onDidOpenTerminal((terminal) => {
      const options = terminal.creationOptions as vscode.ExtensionTerminalOptions;
      if (options.pty && ptys.has(options.pty)) terminal.show();
    }),
    vscode.commands.registerCommand("wash.openTerminal", () => {
      vscode.window.createTerminal(createProfile().options).show();
    }),
    vscode.commands.registerCommand("wash.clearHistory", async () => {
      const choice = await vscode.window.showWarningMessage(
        "保存済みのWashコマンド履歴をすべて削除しますか？",
        { modal: true },
        "履歴を削除",
      );
      if (choice !== "履歴を削除") return;
      await history.clear();
      void vscode.window.showInformationMessage("Washのコマンド履歴を削除しました。");
    }),
  );

  const api: WashApi = {
    version: WASH_API_VERSION,
    registerAlias(name, expansion) {
      if (!NAME.test(name)) throw new Error(`Invalid alias name: ${name}`);
      if (aliases.has(name)) throw new Error(`Alias is already registered: ${name}`);
      aliases.set(name, expansion);
      for (const open of shells) addAlias(open, name, expansion);
      return new vscode.Disposable(() => {
        if (aliases.get(name) !== expansion) return;
        aliases.delete(name);
        for (const open of shells) {
          void open.aliases.get(name)?.then((remove) => remove());
          open.aliases.delete(name);
        }
      });
    },
    registerCommand(command) {
      if (!NAME.test(command.name)) throw new Error(`Invalid command name: ${command.name}`);
      if (commands.has(command.name)) throw new Error(`Command is already registered: ${command.name}`);
      commands.set(command.name, command);
      for (const open of shells) addCommand(open, command);
      return new vscode.Disposable(() => {
        if (commands.get(command.name) !== command) return;
        commands.delete(command.name);
        for (const open of shells) {
          open.commands.get(command)?.();
          open.commands.delete(command);
        }
      });
    },
  };
  // 同梱のコマンドも、外部の拡張機能と同じくWashApiで登録する。
  context.subscriptions.push(api.registerCommand(createMakeCommand()));
  return api;
}

/** Washのパスを、それを含むマウントのURIへ変換する。最も長く一致するマウントを使う。 */
function toUri(mounts: Record<string, WorkspaceFileSystem>, cwd: string, path: string): vscode.Uri | undefined {
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${cwd}/${path}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  const absolute = "/" + parts.join("/");
  const mount = Object.keys(mounts)
    .filter((point) => absolute === point || absolute.startsWith(point + "/"))
    .sort((a, b) => b.length - a.length)[0];
  if (mount === undefined) return undefined;
  const relative = absolute.slice(mount.length).split("/").filter(Boolean);
  return relative.length ? vscode.Uri.joinPath(mounts[mount].root, ...relative) : mounts[mount].root;
}

export function deactivate() {}
