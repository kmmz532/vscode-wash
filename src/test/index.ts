import * as vscode from "vscode";
import { createJustBashShell } from "wash";
import type { WashApi } from "../extension";
import { workspaceMounts } from "../workspace-fs";

// VS Code for Webの拡張機能ホスト上で、Washのシェルとワークスペースのマウントが動くことを確認する。
export async function run(): Promise<void> {
  const shell = await createJustBashShell({ mounts: workspaceMounts(), cwd: "/workspace" });
  const checks: [string, string][] = [
    ["pwd", "/workspace\n"],
    ["echo hello | tr a-z A-Z", "HELLO\n"],
    ["rm -rf wash-test && mkdir -p wash-test/sub && cd wash-test", ""],
    ["echo 'あいう' > a.txt && echo more >> a.txt && cat a.txt", "あいう\nmore\n"],
    ["cp a.txt sub/b.txt && mv sub/b.txt sub/c.txt && ls sub", "c.txt\n"],
    ["wc -l < sub/c.txt", "2\n"],
    ["ls /workspace/wash-test", "a.txt\nsub\n"],
    ["cat missing.txt 2>&1 || echo failed", "cat: missing.txt: No such file or directory\nfailed\n"],
  ];
  for (const [line, expected] of checks) {
    const result = await shell.exec(line);
    if (result.stdout !== expected) {
      throw new Error(`${line}: ${JSON.stringify(result)}`);
    }
  }

  // シェルからの書き込みがVS Codeのワークスペースに反映されていることを確認する。
  const root = vscode.workspace.workspaceFolders![0].uri;
  const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "wash-test/a.txt")));
  if (text !== "あいう\nmore\n") throw new Error(`workspace content: ${JSON.stringify(text)}`);

  await shell.exec("cd /workspace && rm -r wash-test");
  if ((await shell.exec("ls /workspace")).stdout.includes("wash-test")) throw new Error("rm -r failed");

  // 他の拡張機能からコマンドを追加できることを確認する。
  const api = await vscode.extensions.getExtension<WashApi>("kmmz532.vscode-wash")!.activate();
  api.registerCommand({ name: "hello", run: async (args, ctx) => ({ stdout: `hello ${args[0]} ${ctx.stdin}`, stderr: "", exitCode: 0 }) });
  await vscode.commands.executeCommand("wash.openTerminal");
  console.log("WASH_WEB_OK");
}
