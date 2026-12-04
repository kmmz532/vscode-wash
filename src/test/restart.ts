import * as vscode from "vscode";
import { runInTerminal } from "./index";

export async function run(): Promise<void> {
  if (vscode.workspace.workspaceFolders?.length) throw new Error("Expected a workspace without folders.");
  await runInTerminal("pwd", "/home/user\r\n");
  const initialized = "restart-initialized\r\n";
  const verified = "restart-executed\r\n";
  const lost = "restart-mode-lost\r\n";
  const script = "~/bin/wash-restart-mode-check";
  const outcome = await runInTerminal(
    `if test -e ${script}; then ${script} || echo restart-mode-lost; else printf '#!/bin/bash\\necho restart-executed\\n' > ${script} && chmod +x ${script} && echo restart-initialized; fi`,
    [initialized, verified, lost],
  );
  if (outcome === initialized) {
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
    await new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The window did not reload.")), 10_000));
  }
  await runInTerminal(`rm ${script} && echo restart-clean`, "restart-clean\r\n");
  if (outcome !== verified) throw new Error("The script lost its execute permissions after the extension host restarted.");
  console.log("WASH_RESTART_OK");
}
