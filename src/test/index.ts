import * as vscode from "vscode";
import { createJustBashShell } from "wash";
import type { WashApi } from "../extension";
import { workspaceMounts } from "../workspace-fs";

// VS Code for Webの拡張機能ホスト上で、Washのシェルとワークスペースのマウントが動くことを確認する。
export async function run(): Promise<void> {
  const shell = await createJustBashShell({ mounts: workspaceMounts(), cwd: "/workspace" });
  const checks: [string, string][] = [
    ["printf '#!/bin/bash\\necho custom\\n' > ~/bin/wash-demo && chmod +x ~/bin/wash-demo && wash-demo", "custom\n"],
    ["printf '#!/bin/bash\\necho override\\n' > ~/bin/ls && chmod +x ~/bin/ls && ls && rm ~/bin/ls", "override\n"],
    ["pwd", "/workspace\n"],
    ["echo hello | tr a-z A-Z", "HELLO\n"],
    ["rm -rf wash-test && mkdir -p wash-test/sub && cd wash-test", ""],
    ["echo 'あいう' > a.txt && echo more >> a.txt && cat a.txt", "あいう\nmore\n"],
    ["echo first > fresh.txt && cp fresh.txt sub/first.txt && cat sub/first.txt", "first\n"],
    ["rm fresh.txt sub/first.txt", ""],
    ["cp a.txt sub/b.txt && mv sub/b.txt sub/c.txt && ls sub", "c.txt\n"],
    ["wc -l < sub/c.txt", "2\n"],
    ["ls /workspace/wash-test", "a.txt\nsub\n"],
    ["cat missing.txt 2>&1 || echo failed", "cat: missing.txt: No such file or directory\nfailed\n"],
  ];
  for (const [line, expected] of checks) {
    const result = await shell.exec(line);
    if (result.exitCode !== 0 || result.stderr !== "" || result.stdout !== expected) {
      throw new Error(`${line}: ${JSON.stringify(result)}`);
    }
  }

  // シェルからの書き込みがVS Codeのワークスペースに反映されていることを確認する。
  const [firstFolder] = vscode.workspace.workspaceFolders!;
  const secondUri = vscode.Uri.joinPath(firstFolder.uri, "wash-test", "sub");
  const multi = workspaceMounts([
    { ...firstFolder, name: "first" },
    { uri: secondUri, name: "second folder", index: 1 },
  ]);
  const multiShell = await createJustBashShell({ mounts: multi, cwd: "/workspace" });
  const multiResult = await multiShell.exec("pwd && cat /workspace/first/wash-test/a.txt && ls '/workspace/second folder'");
  if (multiResult.exitCode !== 0 || multiResult.stdout !== "/workspace\n\u3042\u3044\u3046\nmore\nc.txt\n") {
    throw new Error(`Multi-folder mounts: ${JSON.stringify(multiResult)}`);
  }
  const withoutWorkspace = workspaceMounts([]);
  if (Object.keys(withoutWorkspace).length || (await createJustBashShell({ mounts: withoutWorkspace })).cwd !== "/home/user") {
    throw new Error("Wash must start at home when no workspace is open.");
  }
  const root = vscode.workspace.workspaceFolders![0].uri;
  for (let attempt = 0; attempt < 25; attempt++) {
    const line = `mkdir -p copy-${attempt}/sub && printf '%s' '${attempt}' > copy-${attempt}/source && cp copy-${attempt}/source copy-${attempt}/sub/dest && cat copy-${attempt}/sub/dest`;
    const result = await shell.exec(line);
    if (result.exitCode !== 0 || result.stderr || result.stdout !== String(attempt)) {
      throw new Error(`Immediate copy attempt ${attempt}: ${JSON.stringify(result)}`);
    }
  }
  const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "wash-test/a.txt")));
  if (text !== "あいう\nmore\n") throw new Error(`workspace content: ${JSON.stringify(text)}`);

  await shell.exec("cd /workspace && rm -r wash-test");
  if ((await shell.exec("ls /workspace")).stdout.includes("wash-test")) throw new Error("rm -r failed");

  // 他の拡張機能からコマンドを追加できることを確認する。
  const api = await vscode.extensions.getExtension<WashApi>("kmmz1127.vscode-wash")!.activate();
  const registration = api.registerCommand({
    name: "hello",
    run: async (args, ctx) => ({ stdout: `hello ${args[0]} ${ctx.stdin}`, stderr: "", exitCode: 0 }),
  });
  const alias = api.registerAlias("wash-invoke", () => aliasEnabled ? "hello world" : undefined);
  let aliasEnabled = true;
  try {
    await runInTerminal("printf input | wash-invoke", "hello world input");
    await runInTerminal("unalias wash-invoke && ! type wash-invoke >/dev/null 2>&1 && echo alias-removed", "alias-removed\r\n");
    aliasEnabled = false;
    await runInTerminal("! type wash-invoke >/dev/null 2>&1 && echo alias-disabled", "alias-disabled\r\n");
    await runInTerminal(
      "printf etc > /etc/wash-web-test && printf home > ~/wash-web-test && printf usr > /usr/bin/wash-web-test && echo stdin | hello world",
      "hello world stdin\r\n",
    );
    await runInTerminal(
      "cat /etc/wash-web-test ~/wash-web-test /usr/bin/wash-web-test && rm /etc/wash-web-test ~/wash-web-test /usr/bin/wash-web-test",
      "etchomeusr",
    );
  } finally {
    alias.dispose();
    registration.dispose();
  }
  const configuration = vscode.workspace.getConfiguration("wash");
  const previous = configuration.inspect<string>("workspaceMount")?.globalValue;
  try {
    await configuration.update("workspaceMount", "readOnly", vscode.ConfigurationTarget.Global);
    const readOnlyShell = await createJustBashShell({ mounts: workspaceMounts(), cwd: "/workspace" });
    try {
      const write = await readOnlyShell.exec("echo denied > wash-readonly-test");
      if (write.exitCode === 0) throw new Error("Read-only workspace allowed writing.");
      if (!write.stderr.includes("EROFS")) throw new Error(JSON.stringify(write));
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith("EROFS:"))) throw error;
    }

    await configuration.update("workspaceMount", "disabled", vscode.ConfigurationTarget.Global);
    if (Object.keys(workspaceMounts()).length !== 0) throw new Error("Disabled workspace was mounted.");
  } finally {
    await configuration.update("workspaceMount", previous, vscode.ConfigurationTarget.Global);
  }
  const script = `wash-mode-${Date.now()}`;
  await runInTerminal(
    `printf '#!/bin/bash\\necho persisted\\n' > ~/bin/${script} && chmod +x ~/bin/${script} && echo mode-ready`,
    "mode-ready\r\n",
  );
  await runInTerminal(
    `${script} && mv ~/bin/${script} ~/bin/${script}-moved && ${script}-moved`,
    "persisted\r\npersisted\r\n",
  );
  await runInTerminal(
    `chmod -x ~/bin/${script}-moved && test ! -x ~/bin/${script}-moved && chmod +x ~/bin/${script}-moved && rm ~/bin/${script}-moved && touch ~/bin/${script}-moved && test ! -x ~/bin/${script}-moved && rm ~/bin/${script}-moved && echo mode-clean`,
    "mode-clean\r\n",
  );
  console.log("WASH_WEB_OK");
}

export async function runInTerminal(command: string, expected: string | string[]): Promise<string> {
  let terminal: vscode.Terminal | undefined;
  let output: vscode.Disposable | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let opened: vscode.Disposable | undefined;
  try {
    const result = new Promise<string>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Registered command did not produce terminal output.")), 5000);
      opened = vscode.window.onDidOpenTerminal((candidate) => {
        if (candidate.name !== "Wash") return;
        const pty = (candidate.creationOptions as vscode.ExtensionTerminalOptions).pty;
        if (!pty?.handleInput) return;
        terminal = candidate;
        opened?.dispose();
        let submitted = false;
        output = pty.onDidWrite((data) => {
          if ([expected].flat().includes(data)) resolve(data);
          if (!submitted && data.endsWith("$ ")) {
            submitted = true;
            pty.handleInput!(command);
            pty.handleInput!("\r");
          }
        });
      });
    });
    const [actual] = await Promise.all([result, vscode.commands.executeCommand("wash.openTerminal")]);
    return actual;
  } finally {
    clearTimeout(timeout);
    opened?.dispose();
    output?.dispose();
    terminal?.dispose();
  }
}
