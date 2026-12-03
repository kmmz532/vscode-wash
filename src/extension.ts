import * as vscode from "vscode";
import { createJustBashShell, type WashCommand, type WashShell } from "wash";
import { WashPty } from "./wash-pty";
import { WorkspaceFileSystem, workspaceMounts } from "./workspace-fs";

/** 他の拡張機能へ公開するAPI。vscode.extensions.getExtension("kmmz532.vscode-wash").exports で取得する。 */
export interface WashApi {
  /** 以降に開くWashのターミナルで利用できるコマンドを追加する。 */
  registerCommand(command: WashCommand): vscode.Disposable;
}

export function activate(context: vscode.ExtensionContext): WashApi {
  const commands = new Map<string, WashCommand>();
  const ptys = new WeakSet<vscode.Pseudoterminal>();

  const createShell = async (): Promise<WashShell> => {
    const workspace = workspaceMounts();
    const mounts = { ...workspace };
    const storageMounts = { "/etc": "etc", "/home": "home", "/usr/bin": "usr-bin" };
    await Promise.all(Object.entries(storageMounts).map(async ([mount, name]) => {
      const uri = vscode.Uri.joinPath(context.globalStorageUri, name);
      await vscode.workspace.fs.createDirectory(uri);
      mounts[mount] = new WorkspaceFileSystem(uri);
    }));
    return createJustBashShell({
      mounts,
      commands: [...commands.values()],
      cwd: Object.keys(workspace).length > 0 ? "/workspace" : undefined,
    });
  };
  const createProfile = () => {
    const pty = new WashPty(createShell);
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
    registerCommand(command) {
      commands.set(command.name, command);
      return new vscode.Disposable(() => {
        if (commands.get(command.name) === command) commands.delete(command.name);
      });
    },
  };
}

export function deactivate() {}
