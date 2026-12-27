import * as vscode from "vscode";
import { createJustBashShell, WashFsError } from "wash";
import type { WashApi } from "../api";
import { LineEditor, splitKeys } from "wash/terminal";
import { displayPath, WashPty } from "../wash-pty";
import { workspaceMounts } from "../workspace-fs";
import { CommandHistory } from "../history";

// VS Code for Webの拡張機能ホスト上で、Washのシェルとワークスペースのマウントが動くことを確認する。
export async function run(): Promise<void> {
  // プロンプトでは、bashと同じくホームディレクトリ以下を ~ で表す。
  for (const [cwd, home, expected] of [
    ["/home/user", "/home/user", "~"], ["/home/user/bin", "/home/user", "~/bin"],
    ["/home/username", "/home/user", "/home/username"], ["/workspace", "/home/user", "/workspace"], ["/x", undefined, "/x"],
  ] as const) {
    const actual = displayPath(cwd, home);
    if (actual !== expected) throw new Error(`displayPath(${cwd}, ${home}): ${actual}`);
  }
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
  const plusAlias = api.registerAlias("hello++", () => "hello plus");
  let aliasEnabled = true;
  try {
    if (api.version !== 1) throw new Error(`WashApi version: ${api.version}`);
    for (const register of [
      () => api.registerCommand({ name: "hello", run: async () => ({ stdout: "", stderr: "", exitCode: 0 }) }),
      () => api.registerAlias("wash-invoke", () => "true"),
      () => api.registerCommand({ name: "bad name", run: async () => ({ stdout: "", stderr: "", exitCode: 0 }) }),
    ]) {
      let rejected = false;
      try { register().dispose(); } catch { rejected = true; }
      if (!rejected) throw new Error("A duplicate or invalid registration was accepted.");
    }
    // 同梱のmakeが、依存関係に沿ってレシピを実行し、更新が不要なら再実行しないことを確認する。
    await runInTerminal(
      "mkdir -p /tmp/make-test && cd /tmp/make-test && printf 'out.txt: in.txt\\n\\tcp in.txt out.txt\\n' > Makefile && echo data > in.txt && make >/dev/null && make | grep -q 'is up to date' && cat out.txt",
      "data\r\n",
    );
    await runInTerminal("hello++", "hello plus ");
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
    plusAlias.dispose();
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

  // 貼り付けた複数行は順に実行し、履歴は新しいターミナルへ引き継ぐ。
  await runInTerminal("echo paste-1\recho paste-2", "paste-2\r\n");
  await runInTerminal("\x1b[A", "paste-2\r\n");
  // Tabキーでコマンド名を補完し、続けて入力した文字はその後に処理する。
  await runInTerminal("ech\ttab-complete", "tab-complete\r\n");
  await testOpenTerminalRegistration(api);
  await testHistory();
  await testTerminalInvalidation();
  testLineEditor();
  console.log("WASH_WEB_OK");
}

async function testHistory(): Promise<void> {
  const session = await openWashTerminal();
  const config = vscode.workspace.getConfiguration("wash");
  const oldSize = config.inspect<number>("history.size")?.globalValue;
  try {
    await config.update("history.size", 1, vscode.ConfigurationTarget.Global);
    await session.run("echo history-first", "history-first\r\n");
    await session.run("echo history-last", "history-last\r\n");
    await session.run("\x1b[A\x1b[A", "history-last\r\n");
  } finally {
    session.dispose();
    await config.update("history.size", oldSize, vscode.ConfigurationTarget.Global);
  }

  let contents = "previous\n";
  let readFails = true;
  const history = new CommandHistory(async () => ({
    async readFile() {
      if (readFails) throw new WashFsError("EIO", "Temporary history read error");
      return new TextEncoder().encode(contents);
    },
    async writeFile(_path, bytes) { contents = new TextDecoder().decode(bytes); },
  }));
  await history.append("discarded").catch(() => {});
  if (contents !== "previous\n") throw new Error("History was overwritten after a read error.");
  readFails = false;
  await history.append("new");
  if ((await history.load()).join(",") !== "previous,new") throw new Error("History append did not recover.");
  await history.clear();
  if (contents !== "" || (await history.load()).length !== 0) throw new Error("History clear did not remove saved commands.");
}

async function testTerminalInvalidation(): Promise<void> {
  let disposed = 0;
  let signal: AbortSignal | undefined;
  let finish!: () => void;
  const completed = new Promise<void>((resolve) => { finish = resolve; });
  const pty = new WashPty(async () => ({
    shell: {
      cwd: "/workspace",
      async exec(_line, abortSignal) {
        if (signal) throw new Error("A command ran in the invalidated terminal.");
        signal = abortSignal;
        await completed;
        return { stdout: "late output", stderr: "", exitCode: 0, exited: true };
      },
    },
    dispose() { disposed++; },
  }), {
    limit: 1000,
    async load() { throw new Error("History unavailable"); },
    async append() { throw new Error("History is read-only"); },
    async clear() { throw new Error("History is read-only"); },
  });
  let output = "";
  let terminalClosed = false;
  const outputListener = pty.onDidWrite((text) => { output += text; });
  const closeListener = pty.onDidClose(() => { terminalClosed = true; });
  try {
    await pty.open(undefined);
    pty.handleInput("first\rsecond\r");
    if (!signal) throw new Error("The terminal did not start with unavailable history.");
    pty.invalidateWorkspace();
    const notice = output;
    if (!signal.aborted || !notice.includes("Workspace folders changed")) {
      throw new Error("Invalidating the terminal did not interrupt and notify.");
    }
    finish();
    await completed;
    await Promise.resolve();
    if (terminalClosed || output !== notice) throw new Error("A stale command changed the terminal after invalidation.");
  } finally {
    pty.close();
    outputListener.dispose();
    closeListener.dispose();
  }
  if (disposed !== 1) throw new Error(`The terminal released its shell ${disposed} times.`);
}

/** 開いているターミナルに、登録・解除、toUri、補完の委譲が反映されることを確認する。 */
async function testOpenTerminalRegistration(api: WashApi): Promise<void> {
  const session = await openWashTerminal();
  const root = vscode.workspace.workspaceFolders![0].uri;
  try {
    const registration = api.registerCommand({
      name: "late-cmd",
      description: "Registered after the terminal opened",
      async complete(args) {
        return ["alpha", "beta"].filter((item) => item.startsWith(args.at(-1) ?? ""));
      },
      async run(args, ctx) {
        const uri = ctx.toUri("x.txt")?.toString() === vscode.Uri.joinPath(root, "x.txt").toString();
        return { stdout: `late:${args.join(",")}:${uri}:${ctx.toUri("/tmp/x") === undefined}\n`, stderr: "", exitCode: 0 };
      },
    });
    await session.run("late-cmd one", "late:one:true:true\r\n");
    await session.run("late-cmd al\t", "late:alpha:true:true\r\n");
    registration.dispose();
    await session.run("late-cmd", "late-cmd: command not found");
  } finally {
    session.dispose();
  }
}

const emptyPrompt = /\$ (?:\r\x1b\[\d+C)?$/;

/** Washのターミナルを開いたまま、1行ずつ入力して出力を待つ。 */
async function openWashTerminal(): Promise<{ run(input: string, expected: string): Promise<void>; dispose(): void }> {
  let terminal: vscode.Terminal | undefined;
  let output = "";
  let listener: vscode.Disposable | undefined;
  let waiting: { text: string; resolve(): void } | undefined;
  const check = () => {
    if (waiting && output.includes(waiting.text)) {
      const { resolve } = waiting;
      waiting = undefined;
      resolve();
    }
  };
  const wait = (text: string, label: string) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${JSON.stringify(label)}: ${JSON.stringify(output)}`)), 5000);
    waiting = { text, resolve: () => { clearTimeout(timer); resolve(); } };
    check();
  });
  let pty: vscode.Pseudoterminal | undefined;
  const prompt = new Promise<void>((resolve) => {
    const opened = vscode.window.onDidOpenTerminal((candidate) => {
      if (candidate.name !== "Wash") return;
      opened.dispose();
      terminal = candidate;
      pty = (candidate.creationOptions as vscode.ExtensionTerminalOptions).pty;
      listener = pty.onDidWrite((data) => {
        output += data;
        if (emptyPrompt.test(data)) resolve();
        check();
      });
    });
  });
  await Promise.all([prompt, vscode.commands.executeCommand("wash.openTerminal")]);
  return {
    async run(input, expected) {
      output = "";
      pty!.handleInput!(input);
      pty!.handleInput!("\r");
      await wait(expected, input);
    },
    dispose() {
      listener?.dispose();
      terminal?.dispose();
    },
  };
}

function testLineEditor(): void {
  const history = ["first", "second"];
  let output = "";
  const editor = new LineEditor((text) => { output = text; }, () => history);
  const type = (data: string) => splitKeys(data).map((key) => editor.key(key));
  const expect = (actual: unknown, expected: unknown, label: string) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`LineEditor ${label}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
    }
  };

  editor.reset();
  type("abc\x01x\x05d");
  expect(editor.text, "xabcd", "Ctrl+A/Ctrl+E");
  type("\x1b[H\x1b[3~\x1b[F\x7f");
  expect(editor.text, "abc", "Home/Delete/End/Backspace");
  type(" def\x17");
  expect(editor.text, "abc ", "Ctrl+W");
  type("\x01\x0b");
  expect(editor.text, "", "Ctrl+K");
  type("ab\x15");
  expect(editor.text, "", "Ctrl+U");
  expect(type("\x04"), ["eof"], "Ctrl+D on an empty line");
  type("draft\x1b[A\x1b[A");
  expect(editor.text, "first", "history up");
  type("\x1b[B\x1b[B");
  expect(editor.text, "draft", "history restores the draft");
  expect(splitKeys("a\r\nb\x1b[Dc😀"), ["a", "\r", "b", "\x1b[D", "c", "😀"], "splitKeys");

  // 全角文字は2マス、絵文字はBackspace 1回で消える。
  editor.reset();
  type("あい\x1b[D");
  editor.render("$ ");
  expect(output, "\r\x1b[J$ あい\r\x1b[4C", "wide characters");
  type("\x1b[C😀\x7f");
  expect(editor.text, "あい", "surrogate pairs");

  // 折り返した行では、上の行へ戻ってから書き直す。
  editor.columns = 10;
  editor.reset();
  type("abcdefghijkl");
  editor.render("$ ");
  expect(output, "\r\x1b[J$ abcdefghijkl\r\x1b[4C", "wrapped line");
  type("\x01");
  editor.render("$ ");
  expect(output, "\x1b[1A\r\x1b[J$ abcdefghijkl\x1b[1A\r\x1b[2C", "cursor on the first row");
}

export async function runInTerminal(command: string, expected: string | string[]): Promise<string> {
  let terminal: vscode.Terminal | undefined;
  let output: vscode.Disposable | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let opened: vscode.Disposable | undefined;
  let seen: string[] = [];
  try {
    const result = new Promise<string>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(`Registered command did not produce terminal output: ${JSON.stringify(command)} ${JSON.stringify(seen)}`)), 5000);
      opened = vscode.window.onDidOpenTerminal((candidate) => {
        if (candidate.name !== "Wash") return;
        const pty = (candidate.creationOptions as vscode.ExtensionTerminalOptions).pty;
        if (!pty?.handleInput) return;
        terminal = candidate;
        opened?.dispose();
        let submitted = false;
        output?.dispose();
        output = pty.onDidWrite((data) => {
          seen.push(data);
          if ([expected].flat().includes(data)) resolve(data);
          if (!submitted && data.includes("$ ")) {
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
