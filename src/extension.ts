import * as vscode from "vscode";
import { createJustBashShell, type WashCommand, type WashShell } from "wash";
import { CommandHistory } from "./history";
import { WashPty } from "./wash-pty";
import { WorkspaceFileSystem, workspaceMounts } from "./workspace-fs";

/** 他の拡張機能へ公開するAPI。vscode.extensions.getExtension("kmmz1127.vscode-wash").exports で取得する。 */
export interface WashApi {
  /** 以降に開くWashのターミナルで利用できるコマンドを追加する。 */
  registerCommand(command: WashCommand): vscode.Disposable;
  registerAlias(name: string, expansion: () => string | undefined): vscode.Disposable;
}

export function activate(context: vscode.ExtensionContext): WashApi {
  const commands = new Map<string, WashCommand>();
  const aliases = new Map<string, () => string | undefined>();
  const ptys = new WeakSet<vscode.Pseudoterminal>();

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

  const createShell = async (): Promise<WashShell> => {
    const workspace = workspaceMounts();
    const mounts = { ...workspace, ...await getPersistent() };
    const defaults: Record<string, string> = Object.create(null);
    for (const [name, expand] of aliases) {
      const expansion = expand();
      if (expansion) defaults[name] = expansion;
    }
    return createJustBashShell({
      mounts,
      commands: [...commands.values()],
      aliases: defaults,
      cwd: Object.keys(workspace).length > 0 ? "/workspace" : undefined,
    });
  };
  const createProfile = () => {
    const pty = new WashPty(createShell, history);
    ptys.add(pty);
    return new vscode.TerminalProfile({ name: "Wash", pty });
  };

  context.subscriptions.push(
    vscode.window.registerTerminalProfileProvider("wash.terminal", { provideTerminalProfile: createProfile }),
    // プロファイルから作成したターミナルはパネルが自動で表示されない場合があるため、明示的に表示する。
    vscode.window.onDidOpenTerminal((terminal) => {
      const options = terminal.creationOptions as vscode.ExtensionTerminalOptions;
      if (options.pty && ptys.has(options.pty)) terminal.show();
    }),
    vscode.commands.registerCommand("wash.openTerminal", () => {
      vscode.window.createTerminal(createProfile().options).show();
    }),
  );

  return {
    registerAlias(name, expansion) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_+-]*$/.test(name)) throw new Error(`Invalid alias name: ${name}`);
      if (aliases.has(name)) return new vscode.Disposable(() => {});
      aliases.set(name, expansion);
      return new vscode.Disposable(() => {
        if (aliases.get(name) === expansion) aliases.delete(name);
      });
    },
    registerCommand(command) {
      commands.set(command.name, command);
      return new vscode.Disposable(() => {
        if (commands.get(command.name) === command) commands.delete(command.name);
      });
    },
  };
}

export function deactivate() {}
