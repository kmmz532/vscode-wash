// npm install の prepare で実行する開発環境の準備。
// 取得していないサブモジュールを取得し、このリポジトリと各サブモジュールでフックとgitの設定を有効にし、
// サブモジュールの依存を取得する。gitの管理下にない場合（配布物の展開先など）は何もしない。
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const run = (command, cwd = ".") => execSync(command, { cwd, stdio: "inherit" });
const read = (command, cwd = ".") => execSync(command, { cwd, encoding: "utf8" });

try {
  read("git rev-parse --git-dir");
} catch {
  process.exit(0);
}

const repositories = ["."];
collectSubmodules(".");

for (const directory of repositories) {
  // core.hooksPath：サブモジュールの記録を自動でコミットに含める。
  // push.recurseSubmodules：pushするときに、未pushのサブモジュールのコミットを先にpushする。
  // submodule.recurse：pullやcheckoutで、サブモジュールも記録されたコミットに合わせる。
  if (existsSync(join(directory, ".githooks"))) run("git config core.hooksPath .githooks", directory);
  run("git config push.recurseSubmodules on-demand", directory);
  run("git config submodule.recurse true", directory);
  if (directory !== "." && existsSync(join(directory, "package-lock.json")) && !existsSync(join(directory, "node_modules"))) {
    run("npm ci --no-audit --no-fund", directory);
  }
}

/**
 * サブモジュールを入れ子まで辿り、repositories に加える。取得していないものだけを初期化する。
 * 取得済みのサブモジュールは、開発中に記録より先へ進めている場合があるため、記録されたコミットへ戻さない。
 */
function collectSubmodules(directory) {
  if (!existsSync(join(directory, ".gitmodules"))) return;
  for (const line of read("git submodule status", directory).split("\n")) {
    const path = /^[-+ U][0-9a-f]+ (\S+)/.exec(line.trim() ? line : "")?.[1];
    if (!path) continue;
    if (line.startsWith("-")) run(`git submodule update --init -- "${path}"`, directory);
    const child = join(directory, path);
    attachToMain(child);
    repositories.push(child);
    collectSubmodules(child);
  }
}

/**
 * サブモジュールはブランチのない状態で取得されるため、そのままではコミットしてもpushできない。
 * origin/main と同じコミットにある場合だけ main ブランチへ切り替える。
 * ローカルの main にpushしていないコミットがある場合は、上書きしないよう何もしない。
 */
function attachToMain(directory) {
  const git = (command) => {
    try {
      return read(`git ${command}`, directory).trim();
    } catch {
      return undefined;
    }
  };
  if (git("symbolic-ref -q HEAD") !== undefined) return;
  const head = git("rev-parse HEAD");
  if (!head || head !== git("rev-parse --verify -q origin/main")) return;
  const local = git("rev-parse --verify -q refs/heads/main");
  if (local !== undefined && git(`merge-base --is-ancestor ${local} ${head}`) === undefined) return;
  run("git checkout -q -B main origin/main", directory);
}
