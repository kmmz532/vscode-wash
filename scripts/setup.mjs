// npm install の prepare で実行する開発環境の準備。
// サブモジュールを取得し、このリポジトリと各サブモジュールでフックとgitの設定を有効にし、
// サブモジュールの依存を取得する。gitの管理下にない場合（配布物の展開先など）は何もしない。
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const run = (command, cwd = ".") => execSync(command, { cwd, stdio: "inherit" });
const read = (command) => execSync(command, { encoding: "utf8" });

try {
  read("git rev-parse --git-dir");
} catch {
  process.exit(0);
}

if (existsSync(".gitmodules")) run("git submodule update --init --recursive");
const submodules = existsSync(".gitmodules")
  ? read('git submodule foreach --quiet --recursive "echo $displaypath"').split(/\r?\n/).filter(Boolean)
  : [];

for (const directory of [".", ...submodules]) {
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
