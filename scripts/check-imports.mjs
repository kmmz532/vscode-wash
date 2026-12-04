// 同梱のコマンドが、外部の拡張機能と同じくWashApiの型だけを参照していることを確認する。
// src/make/ からは、同じディレクトリのファイルと ../api の型だけをimportできる。
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const directories = ["src/make"];
const allowed = (specifier) => specifier.startsWith("./") || specifier === "../api";

let failed = false;
for (const directory of directories) {
  for (const name of readdirSync(join(root, directory))) {
    if (!name.endsWith(".ts")) continue;
    const path = join(directory, name);
    const source = readFileSync(join(root, path), "utf8");
    for (const match of source.matchAll(/^\s*(import|export)\b([^;]*?)\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm)) {
      const specifier = match[3] ?? match[4] ?? match[5];
      const typeOnly = /^\s*(import|export)\s+type\b/.test(match[0]);
      if (!allowed(specifier) || (specifier === "../api" && !typeOnly)) {
        console.error(`${path}: '${specifier}' cannot be imported. Use only the WashApi types from '../api'.`);
        failed = true;
      }
    }
  }
}
if (failed) process.exit(1);
