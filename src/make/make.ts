// make コマンド。WashApiの公開された型だけを利用する。
import type { ExecResult, WashCommand, WashCommandContext } from "../api";
import { expand, MakeError, matchPattern, parseMakefile, type MakeHost, type Makefile, type Rule, type Variable } from "./makefile";

const USAGE = `Usage: make [options] [target] ...
Options:
  -B, --always-make      Unconditionally make all targets.
  -C DIR                 Change to DIR before doing anything.
  -f FILE                Read FILE as a makefile.
  -n, --dry-run          Print the recipes without running them.
  -s, --silent           Don't echo recipes.
  -k, --keep-going       Keep going when some targets can't be made.
  -h, --help             Print this message and exit.
`;

/** 組み込みのパターンルール。GNU makeの主な暗黙ルールに合わせる。 */
const BUILTIN_RULES: Rule[] = [
  { targets: ["%.o"], prerequisites: ["%.c"], recipe: ["$(CC) $(CPPFLAGS) $(CFLAGS) -c -o $@ $<"], pattern: true },
  { targets: ["%.o"], prerequisites: ["%.cpp"], recipe: ["$(CXX) $(CPPFLAGS) $(CXXFLAGS) -c -o $@ $<"], pattern: true },
  { targets: ["%.o"], prerequisites: ["%.cc"], recipe: ["$(CXX) $(CPPFLAGS) $(CXXFLAGS) -c -o $@ $<"], pattern: true },
  { targets: ["%"], prerequisites: ["%.o"], recipe: ["$(CC) $(LDFLAGS) $^ $(LDLIBS) -o $@"], pattern: true },
  { targets: ["%"], prerequisites: ["%.c"], recipe: ["$(CC) $(CPPFLAGS) $(CFLAGS) $(LDFLAGS) $^ $(LDLIBS) -o $@"], pattern: true },
  { targets: ["%"], prerequisites: ["%.cpp"], recipe: ["$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(LDFLAGS) $^ $(LDLIBS) -o $@"], pattern: true },
];

const DEFAULT_VARIABLES: Record<string, string> = { CC: "cc", CXX: "g++", MAKE: "make", RM: "rm -f" };

interface Options {
  file?: string;
  directory?: string;
  always: boolean;
  dryRun: boolean;
  silent: boolean;
  keepGoing: boolean;
  targets: string[];
  assignments: [string, string][];
}

class Failure extends Error {}

export function createMakeCommand(): WashCommand {
  return {
    name: "make",
    description: "Build targets from a Makefile",
    run: (args, ctx) => make(args, ctx),
    async complete(args, ctx) {
      const current = args.at(-1) ?? "";
      if (current.startsWith("-")) return [];
      try {
        const text = new TextDecoder().decode(await ctx.fs.readFile(await findMakefile(ctx, undefined)));
        // 補完ではシェルを実行しない。
        const host = { ...createHost(ctx, undefined, () => {}), shell: async () => "" };
        const makefile = await parseMakefile(text, defaultVariables(ctx, []), host);
        const names = makefile.rules.filter((rule) => !rule.pattern).flatMap((rule) => rule.targets);
        return [...new Set([...names, ...makefile.phony])].filter((name) => name.startsWith(current));
      } catch {
        return [];
      }
    },
  };
}

function parseOptions(args: string[]): Options | string {
  const options: Options = { always: false, dryRun: false, silent: false, keepGoing: false, targets: [], assignments: [] };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const value = () => {
      const next = args[++index];
      if (next === undefined) throw new MakeError(`make: option requires an argument -- '${arg.replace(/^-+/, "")}'`);
      return next;
    };
    if (arg === "-h" || arg === "--help") return USAGE;
    else if (arg === "-B" || arg === "--always-make") options.always = true;
    else if (arg === "-n" || arg === "--dry-run" || arg === "--just-print") options.dryRun = true;
    else if (arg === "-s" || arg === "--silent" || arg === "--quiet") options.silent = true;
    else if (arg === "-k" || arg === "--keep-going") options.keepGoing = true;
    else if (arg === "-f" || arg === "--file" || arg === "--makefile") options.file = value();
    else if (arg.startsWith("-f") && arg.length > 2) options.file = arg.slice(2);
    else if (arg === "-C" || arg === "--directory") options.directory = value();
    else if (arg.startsWith("-C") && arg.length > 2) options.directory = arg.slice(2);
    else if (/^-j\d*$/.test(arg) || arg === "--jobs") {
      // 並列実行には対応しない。指定は受け付けて順に実行する。
      if (arg === "--jobs" && /^\d+$/.test(args[index + 1] ?? "")) index++;
    } else if (arg.startsWith("-") && arg !== "-") throw new MakeError(`make: invalid option -- '${arg}'\n${USAGE}`);
    else if (/^[^\s=:#]+=/.test(arg)) {
      const equals = arg.indexOf("=");
      options.assignments.push([arg.slice(0, equals), arg.slice(equals + 1)]);
    } else options.targets.push(arg);
  }
  return options;
}

function join(directory: string | undefined, path: string): string {
  if (!directory || path.startsWith("/")) return path;
  return directory.replace(/\/+$/, "") + "/" + path;
}

async function exists(ctx: WashCommandContext, path: string): Promise<boolean> {
  return ctx.fs.stat(path).then(() => true, () => false);
}

async function findMakefile(ctx: WashCommandContext, directory: string | undefined): Promise<string> {
  for (const name of ["GNUmakefile", "makefile", "Makefile"]) {
    const path = join(directory, name);
    if (await exists(ctx, path)) return path;
  }
  throw new MakeError("make: *** No targets specified and no makefile found.  Stop.");
}

function defaultVariables(ctx: WashCommandContext, assignments: [string, string][]): Map<string, Variable> {
  const variables = new Map<string, Variable>();
  for (const [name, value] of Object.entries(DEFAULT_VARIABLES)) variables.set(name, { value, simple: true, origin: "default" });
  for (const [name, value] of Object.entries(ctx.env)) variables.set(name, { value, simple: true, origin: "environment" });
  for (const [name, value] of assignments) variables.set(name, { value, simple: true, origin: "command line" });
  return variables;
}

/** Makefileからのファイルとシェルの参照を、WashApiの fs と exec で行う。 */
function createHost(ctx: WashCommandContext, directory: string | undefined, log: (text: string) => void): MakeHost {
  return {
    wildcard: (pattern) => wildcard(ctx, directory, pattern),
    async shell(command) {
      const result = await ctx.exec(directory ? `cd ${quote(directory)} && { ${command}
}` : command, { signal: ctx.signal });
      if (result.stderr) log(result.stderr);
      return result.stdout;
    },
    async readFile(path) {
      try {
        return new TextDecoder().decode(await ctx.fs.readFile(join(directory, path)));
      } catch {
        return undefined;
      }
    },
    log,
  };
}

/** シェルのglobと同じく、*、?、[...] をパスの区切りごとに照合する。 */
async function wildcard(ctx: WashCommandContext, directory: string | undefined, pattern: string): Promise<string[]> {
  if (!/[*?[]/.test(pattern)) return await exists(ctx, join(directory, pattern)) ? [pattern] : [];
  const absolute = pattern.startsWith("/");
  let matches = [absolute ? "/" : ""];
  const parts = pattern.split("/").filter(Boolean);
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    const next: string[] = [];
    for (const base of matches) {
      const prefix = base === "" ? "" : base.endsWith("/") ? base : base + "/";
      if (!/[*?[]/.test(part)) {
        const path = prefix + part;
        if (await exists(ctx, join(directory, path))) next.push(path);
        continue;
      }
      const regex = globRegex(part);
      try {
        for (const [name, type] of await ctx.fs.readDirectory(join(directory, base || "."))) {
          if ((last || type === "directory") && regex.test(name) && (part.startsWith(".") || !name.startsWith("."))) next.push(prefix + name);
        }
      } catch {
        // 読めないディレクトリは一致なしとして扱う。
      }
    }
    matches = next;
  }
  return matches.sort();
}

function globRegex(part: string): RegExp {
  let source = "";
  for (let index = 0; index < part.length; index++) {
    const char = part[index];
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "[") {
      const end = part.indexOf("]", index + 2);
      if (end < 0) source += "\\[";
      else {
        source += "[" + part.slice(index + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
        index = end;
      }
    } else source += char.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

function quote(text: string): string {
  return `'${text.replace(/'/g, "'\\''")}'`;
}

async function make(args: string[], ctx: WashCommandContext): Promise<ExecResult> {
  let stdout = "";
  let stderr = "";
  // 端末に直接接続されていれば、レシピの結果を随時表示する。
  const out = (text: string) => ctx.terminal ? ctx.terminal.write(text) : void (stdout += text);
  const err = (text: string) => ctx.terminal ? ctx.terminal.write(text) : void (stderr += text);

  try {
    const options = parseOptions(args);
    if (typeof options === "string") return { stdout: options, stderr: "", exitCode: 0 };

    const variables = defaultVariables(ctx, options.assignments);

    const file = options.file ? join(options.directory, options.file) : await findMakefile(ctx, options.directory);
    let text: string;
    try {
      text = new TextDecoder().decode(await ctx.fs.readFile(file));
    } catch {
      throw new MakeError(`make: ${options.file ?? file}: No such file or directory\nmake: *** No rule to make target '${options.file ?? file}'.  Stop.`);
    }
    const makefile = await parseMakefile(text, variables, createHost(ctx, options.directory, out), options.file ?? file.slice(file.lastIndexOf("/") + 1));
    const targets = options.targets.length > 0 ? options.targets : makefile.defaultTarget ? [makefile.defaultTarget] : [];
    if (targets.length === 0) throw new MakeError("make: *** No targets.  Stop.");

    const builder = new Builder(makefile, options, ctx, out, err);
    let failed = false;
    for (const target of targets) {
      try {
        const ran = await builder.build(target, undefined);
        if (!ran.recipeRan && !failed) {
          const rules = builder.rulesFor(target);
          out(rules.some((rule) => rule.recipe.length > 0) || !rules.length
            ? `make: '${target}' is up to date.\n`
            : `make: Nothing to be done for '${target}'.\n`);
        }
      } catch (error) {
        if (!(error instanceof Failure) || !options.keepGoing) throw error;
        failed = true;
      }
    }
    if (failed || builder.failed) throw new Failure();
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    if (error instanceof MakeError) err(error.message.startsWith("make:") ? error.message + "\n" : `make: ${error.message}\n`);
    else if (!(error instanceof Failure) && !ctx.signal?.aborted) err(`make: ${error instanceof Error ? error.message : String(error)}\n`);
    return { stdout, stderr, exitCode: ctx.signal?.aborted ? 130 : 2 };
  }
}

interface BuildResult {
  /** ターゲットの更新時刻。存在しない場合や偽のターゲットは Infinity として扱い、依存元を必ず再構築させる。 */
  mtime: number;
  recipeRan: boolean;
}

class Builder {
  private readonly done = new Map<string, Promise<BuildResult>>();
  private readonly building = new Set<string>();
  failed = false;

  constructor(
    private readonly makefile: Makefile,
    private readonly options: Options,
    private readonly ctx: WashCommandContext,
    private readonly out: (text: string) => void,
    private readonly err: (text: string) => void,
  ) {}

  rulesFor(target: string): Rule[] {
    return this.makefile.rules.filter((rule) => !rule.pattern && rule.targets.includes(target));
  }

  private path(target: string): string {
    return join(this.options.directory, target);
  }

  private async mtime(target: string): Promise<number | undefined> {
    try {
      return (await this.ctx.fs.stat(this.path(target))).mtime.getTime();
    } catch {
      return undefined;
    }
  }

  build(target: string, parent: string | undefined): Promise<BuildResult> {
    if (this.building.has(target)) {
      this.err(`make: Circular ${parent} <- ${target} dependency dropped.\n`);
      return Promise.resolve({ mtime: 0, recipeRan: false });
    }
    let result = this.done.get(target);
    if (!result) {
      this.building.add(target);
      result = this.buildOnce(target, parent).finally(() => this.building.delete(target));
      this.done.set(target, result);
    }
    return result;
  }

  /** パターンルールから、前提を満たせるものを探す。ユーザーのルールを組み込みより優先する。 */
  private async findPatternRule(target: string): Promise<{ rule: Rule; stem: string; prerequisites: string[] } | undefined> {
    for (const rule of [...this.makefile.rules.filter((candidate) => candidate.pattern), ...BUILTIN_RULES]) {
      for (const pattern of rule.targets) {
        const stem = matchPattern(pattern, target);
        if (stem === undefined || stem === "") continue;
        const prerequisites = rule.prerequisites.map((prerequisite) => prerequisite.replace("%", stem));
        let ok = true;
        for (const prerequisite of prerequisites) {
          if (prerequisite === target) { ok = false; break; }
          if (this.rulesFor(prerequisite).length > 0 || await exists(this.ctx, this.path(prerequisite))) continue;
          ok = false;
          break;
        }
        if (ok) return { rule, stem, prerequisites };
      }
    }
    return undefined;
  }

  private async buildOnce(target: string, parent: string | undefined): Promise<BuildResult> {
    this.ctx.signal?.throwIfAborted();
    const rules = this.rulesFor(target);
    const prerequisites = [...new Set(rules.flatMap((rule) => rule.prerequisites))];
    let recipe = rules.find((rule) => rule.recipe.length > 0)?.recipe ?? [];
    let stem = "";
    if (recipe.length === 0 && !this.makefile.phony.has(target)) {
      const pattern = await this.findPatternRule(target);
      if (pattern && pattern.rule.recipe.length > 0) {
        recipe = pattern.rule.recipe;
        stem = pattern.stem;
        prerequisites.unshift(...pattern.prerequisites.filter((prerequisite) => !prerequisites.includes(prerequisite)));
      }
    }

    const own = await this.mtime(target);
    if (rules.length === 0 && recipe.length === 0) {
      if (own !== undefined) return { mtime: own, recipeRan: false };
      if (this.makefile.phony.has(target)) return { mtime: Infinity, recipeRan: false };
      throw new MakeError(parent
        ? `make: *** No rule to make target '${target}', needed by '${parent}'.  Stop.`
        : `make: *** No rule to make target '${target}'.  Stop.`);
    }

    const newer: string[] = [];
    let anyRan = false;
    for (const prerequisite of prerequisites) {
      try {
        const result = await this.build(prerequisite, target);
        anyRan ||= result.recipeRan;
        if (own === undefined || result.mtime > own) newer.push(prerequisite);
      } catch (error) {
        if (!(error instanceof Failure) || !this.options.keepGoing) throw error;
        this.failed = true;
        this.err(`make: Target '${target}' not remade because of errors.\n`);
        throw new Failure();
      }
    }

    const phony = this.makefile.phony.has(target);
    const outdated = phony || this.options.always || own === undefined || newer.length > 0;
    if (!outdated || recipe.length === 0) {
      return { mtime: phony ? Infinity : own ?? Infinity, recipeRan: anyRan };
    }

    const automatic = {
      "@": target,
      "<": prerequisites[0] ?? "",
      "^": prerequisites.join(" "),
      "?": (own === undefined ? prerequisites : newer).join(" "),
      "*": stem,
    };
    for (const line of recipe) await this.runLine(target, await expand(line, this.makefile, automatic));
    const after = await this.mtime(target);
    return { mtime: phony || after === undefined ? Infinity : after, recipeRan: true };
  }

  private async runLine(target: string, line: string): Promise<void> {
    let silent = this.options.silent;
    let ignore = false;
    let command = line;
    for (;;) {
      const prefix = /^\s*([@+-])/.exec(command);
      if (!prefix) break;
      if (prefix[1] === "@") silent = true;
      else if (prefix[1] === "-") ignore = true;
      command = command.slice(prefix[0].length);
    }
    command = command.trim();
    if (!command) return;
    if (!silent || this.options.dryRun) this.out(command + "\n");
    if (this.options.dryRun) return;

    const line_ = this.options.directory ? `cd ${quote(this.options.directory)} && { ${command}\n}` : command;
    const result = await this.ctx.exec(line_, { signal: this.ctx.signal });
    this.out(result.stdout);
    this.err(result.stderr);
    if (this.ctx.signal?.aborted) throw new Failure();
    if (result.exitCode !== 0) {
      if (ignore) {
        this.err(`make: [${target}] Error ${result.exitCode} (ignored)\n`);
        return;
      }
      this.err(`make: *** [${target}] Error ${result.exitCode}\n`);
      throw new Failure();
    }
  }
}

