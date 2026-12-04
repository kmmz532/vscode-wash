// Makefileの解析と変数の展開。WashApiにもVS Codeにも依存しない。
// ファイルやシェルを参照する処理は MakeHost で受け取る。

export interface Rule {
  targets: string[];
  prerequisites: string[];
  recipe: string[];
  /** % を含むパターンルールのとき true。 */
  pattern: boolean;
}

export interface Variable {
  value: string;
  /** := で定義した変数は定義時に展開済みのため、参照時に再展開しない。 */
  simple: boolean;
  origin: "default" | "environment" | "file" | "command line" | "automatic";
}

/** Makefileの外部とのやり取り。パスはMakefileのディレクトリを基準とする。 */
export interface MakeHost {
  /** パターンに一致するパスを返す。 */
  wildcard(pattern: string): Promise<string[]>;
  /** コマンドを実行し、標準出力を返す。 */
  shell(command: string): Promise<string>;
  /** ファイルの内容を返す。存在しない場合は undefined。 */
  readFile(path: string): Promise<string | undefined>;
  /** $(info) と $(warning) の出力。 */
  log(text: string): void;
}

export interface Makefile {
  rules: Rule[];
  variables: Map<string, Variable>;
  phony: Set<string>;
  /** 最初の通常ルールの最初のターゲット。 */
  defaultTarget?: string;
  host: MakeHost;
}

export class MakeError extends Error {}

/** Makefileを解析する。variables には既定値、環境変数、コマンドラインの値を渡す。 */
export async function parseMakefile(text: string, variables: Map<string, Variable>, host: MakeHost, file = "Makefile"): Promise<Makefile> {
  const makefile: Makefile = { rules: [], variables, phony: new Set(), host };
  await parseInto(makefile, text, file, 0);
  return makefile;
}

interface Conditional {
  /** この分岐の行を読むとき true。 */
  active: boolean;
  /** いずれかの分岐を既に選んだとき true。 */
  taken: boolean;
  /** 外側の条件が有効なとき true。 */
  outer: boolean;
}

async function parseInto(makefile: Makefile, text: string, file: string, depth: number): Promise<void> {
  if (depth > 20) throw new MakeError(`${file}: *** too many nested includes.  Stop.`);
  const lines = joinContinuations(text.replace(/\r\n?/g, "\n").split("\n"));
  const conditionals: Conditional[] = [];
  const active = () => conditionals.every((conditional) => conditional.active);
  let current: Rule | undefined;
  const fail = (line: number, message: string) => new MakeError(`${file}:${line}: *** ${message}.  Stop.`);

  for (const [index, raw] of lines) {
    if (raw.startsWith("\t") && current) {
      if (active()) current.recipe.push(raw.slice(1));
      continue;
    }
    const line = stripComment(raw);
    const trimmed = line.trim();
    if (trimmed === "") continue;

    const directive = /^(ifeq|ifneq|ifdef|ifndef|else|endif)(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (directive) {
      const [, keyword, rest = ""] = directive;
      if (keyword === "endif") {
        if (!conditionals.pop()) throw fail(index, "extraneous 'endif'");
      } else if (keyword === "else") {
        const conditional = conditionals.at(-1);
        if (!conditional) throw fail(index, "extraneous 'else'");
        const nested = /^(ifeq|ifneq|ifdef|ifndef)\s+([\s\S]*)$/.exec(rest.trim());
        if (conditional.taken) conditional.active = false;
        else if (nested) {
          conditional.active = conditional.outer && await evaluateCondition(nested[1], nested[2], makefile, () => fail(index, "invalid syntax in conditional"));
          conditional.taken = conditional.active;
        } else {
          conditional.active = conditional.outer;
          conditional.taken = true;
        }
      } else {
        const outer = active();
        const result = outer && await evaluateCondition(keyword, rest, makefile, () => fail(index, "invalid syntax in conditional"));
        conditionals.push({ active: result, taken: result, outer });
      }
      current = undefined;
      continue;
    }
    if (!active()) continue;
    if (raw.startsWith("\t")) throw fail(index, "recipe commences before first target");

    const include = /^(-?include|sinclude)\s+([\s\S]*)$/.exec(trimmed);
    if (include) {
      current = undefined;
      const optional = include[1] !== "include";
      for (const path of words(await expand(include[2], makefile))) {
        const content = await makefile.host.readFile(path);
        if (content === undefined) {
          if (optional) continue;
          throw new MakeError(`${file}:${index}: ${path}: No such file or directory\nmake: *** No rule to make target '${path}'.  Stop.`);
        }
        await parseInto(makefile, content, path, depth + 1);
      }
      continue;
    }

    const assignment = /^\s*(?:export\s+|override\s+)*([^\s:#=+?!]+)\s*(:{1,3}=|\+=|\?=|!=|=)\s*(.*)$/.exec(line);
    if (assignment) {
      current = undefined;
      await assign(makefile, assignment[1], assignment[2], assignment[3]);
      continue;
    }
    if (/^export\s|^unexport\s|^vpath\b|^\.?VPATH\b/.test(trimmed)) {
      current = undefined;
      continue;
    }

    const colon = findRuleColon(line);
    if (colon < 0) {
      // $(info ...) など、展開すると空になる行は関数の呼び出しとして扱う。
      if ((await expand(line, makefile)).trim() === "") {
        current = undefined;
        continue;
      }
      throw fail(index, "missing separator");
    }
    const left = line.slice(0, colon);
    let right = line.slice(colon + (line[colon + 1] === ":" ? 2 : 1));
    let inline: string | undefined;
    const semicolon = right.indexOf(";");
    if (semicolon >= 0) {
      inline = right.slice(semicolon + 1).trimStart();
      right = right.slice(0, semicolon);
    }
    // order-only の前提（| より後）も通常の前提として扱う。
    const targets = words(await expand(left, makefile));
    const prerequisites = words((await expand(right, makefile)).replace("|", " "));
    if (targets.length === 0) throw fail(index, "missing target");

    if (targets[0] === ".PHONY") {
      for (const name of prerequisites) makefile.phony.add(name);
      current = undefined;
      continue;
    }
    if (targets.every((target) => /^\.[A-Z_]+$/.test(target))) {
      // .SUFFIXES や .DEFAULT など、対応しない特殊ターゲットは無視する。
      current = undefined;
      continue;
    }
    current = { targets, prerequisites, recipe: inline !== undefined ? [inline] : [], pattern: targets.some((target) => target.includes("%")) };
    makefile.rules.push(current);
    if (!makefile.defaultTarget && !current.pattern) makefile.defaultTarget = targets[0];
  }
  if (conditionals.length > 0) throw new MakeError(`${file}: *** missing 'endif'.  Stop.`);
}

async function evaluateCondition(keyword: string, text: string, makefile: Makefile, invalid: () => Error): Promise<boolean> {
  if (keyword === "ifdef" || keyword === "ifndef") {
    const name = (await expand(text.trim(), makefile)).trim();
    const defined = (makefile.variables.get(name)?.value ?? "") !== "";
    return keyword === "ifdef" ? defined : !defined;
  }
  let left: string;
  let right: string;
  const body = text.trim();
  if (body.startsWith("(")) {
    if (!body.endsWith(")")) throw invalid();
    const args = splitArgs(body.slice(1, -1));
    if (args.length !== 2) throw invalid();
    [left, right] = args;
  } else {
    const quoted = /^(["'])(.*?)\1\s+(["'])(.*?)\3$/.exec(body);
    if (!quoted) throw invalid();
    [left, right] = [quoted[2], quoted[4]];
  }
  const equal = (await expand(left, makefile)).trim() === (await expand(right, makefile)).trim();
  return keyword === "ifeq" ? equal : !equal;
}

function joinContinuations(lines: string[]): [number, string][] {
  const result: [number, string][] = [];
  for (let index = 0; index < lines.length; index++) {
    const start = index + 1;
    let line = lines[index];
    while (/(?:^|[^\\])(?:\\\\)*\\$/.test(line) && index + 1 < lines.length) {
      const next = lines[++index];
      // レシピの継続行はシェルへそのまま渡す。それ以外は空白1つに置き換える。
      line = line.startsWith("\t") ? line + "\n" + next.replace(/^\t/, "") : line.slice(0, -1).trimEnd() + " " + next.trimStart();
    }
    result.push([start, line]);
  }
  return result;
}

function stripComment(line: string): string {
  for (let index = 0; index < line.length; index++) {
    if (line[index] === "\\") index++;
    else if (line[index] === "#") return line.slice(0, index);
  }
  return line;
}

/** ルールの区切りの : の位置。$(...) の中の : は除く。 */
function findRuleColon(line: string): number {
  let depth = 0;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === "$" && (line[index + 1] === "(" || line[index + 1] === "{")) {
      depth++;
      index++;
    } else if ((char === ")" || char === "}") && depth > 0) {
      depth--;
    } else if (char === ":" && depth === 0) {
      return index;
    }
  }
  return -1;
}

async function assign(makefile: Makefile, rawName: string, operator: string, value: string): Promise<void> {
  const name = (await expand(rawName, makefile)).trim();
  const { variables } = makefile;
  const previous = variables.get(name);
  if (previous?.origin === "command line") return;
  value = value.trimEnd();
  if (operator === "?=") {
    if (!previous) variables.set(name, { value, simple: false, origin: "file" });
  } else if (operator === "+=") {
    if (!previous) variables.set(name, { value, simple: false, origin: "file" });
    else {
      const added = previous.simple ? await expand(value, makefile) : value;
      variables.set(name, { value: previous.value ? `${previous.value} ${added}` : added, simple: previous.simple, origin: "file" });
    }
  } else if (operator === "!=") {
    const output = await makefile.host.shell(await expand(value, makefile));
    variables.set(name, { value: shellOutput(output), simple: true, origin: "file" });
  } else if (operator.startsWith(":")) {
    variables.set(name, { value: await expand(value, makefile), simple: true, origin: "file" });
  } else {
    variables.set(name, { value, simple: false, origin: "file" });
  }
}

function shellOutput(output: string): string {
  return output.replace(/\r?\n$/, "").replace(/\r?\n/g, " ");
}

export function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** $(VAR)、${VAR}、$X、$$ と関数を展開する。automatic には $@ などの自動変数を渡す。 */
export async function expand(text: string, makefile: Makefile, automatic: Record<string, string> = {}, depth = 0): Promise<string> {
  if (depth > 100) throw new MakeError("*** Recursive variable references itself (eventually).  Stop.");
  if (!text.includes("$")) return text;
  let result = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char !== "$") {
      result += char;
      continue;
    }
    const next = text[index + 1];
    if (next === undefined) break;
    if (next === "$") {
      result += "$";
      index++;
      continue;
    }
    let reference: string;
    if (next === "(" || next === "{") {
      const close = next === "(" ? ")" : "}";
      let level = 1;
      let end = index + 2;
      for (; end < text.length && level > 0; end++) {
        if (text[end] === next) level++;
        else if (text[end] === close) level--;
      }
      if (level > 0) throw new MakeError("*** unterminated variable reference.  Stop.");
      reference = text.slice(index + 2, end - 1);
      index = end - 1;
    } else {
      reference = next;
      index++;
    }
    result += await resolve(reference, makefile, automatic, depth);
  }
  return result;
}

async function resolve(reference: string, makefile: Makefile, automatic: Record<string, string>, depth: number): Promise<string> {
  const call = /^([a-z-]+)\s+([\s\S]*)$/.exec(reference);
  if (call && FUNCTIONS[call[1]]) {
    const scope: Scope = {
      makefile,
      automatic,
      expand: (value, extra) => expand(value, makefile, extra ? { ...automatic, ...extra } : automatic, depth + 1),
    };
    return FUNCTIONS[call[1]](splitArgs(call[2]), scope);
  }
  if (call && /^(eval|file|guile|let|intcmp)$/.test(call[1])) {
    throw new MakeError(`*** unsupported function '${call[1]}'.  Stop.`);
  }
  const substitution = /^([^:]+):([^=]*)=([\s\S]*)$/.exec(reference);
  if (substitution) {
    const value = await lookup(await expand(substitution[1], makefile, automatic, depth + 1), makefile, automatic, depth);
    const from = substitution[2].includes("%") ? substitution[2] : "%" + substitution[2];
    const to = substitution[3].includes("%") ? substitution[3] : "%" + substitution[3];
    return words(value).map((word) => patsubst(from, to, word)).join(" ");
  }
  return lookup(await expand(reference, makefile, automatic, depth + 1), makefile, automatic, depth);
}

async function lookup(name: string, makefile: Makefile, automatic: Record<string, string>, depth: number): Promise<string> {
  if (name in automatic) return automatic[name];
  // $(@D) や $(<F) など、自動変数のディレクトリ部とファイル部。
  const part = /^([@<^?*])([DF])$/.exec(name);
  if (part && part[1] in automatic) {
    return words(automatic[part[1]]).map((word) => {
      const slash = word.lastIndexOf("/");
      return part[2] === "D" ? (slash < 0 ? "." : word.slice(0, slash) || "/") : word.slice(slash + 1);
    }).join(" ");
  }
  const variable = makefile.variables.get(name);
  if (!variable) return "";
  return variable.simple ? variable.value : expand(variable.value, makefile, automatic, depth + 1);
}

function splitArgs(text: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "(" || char === "{") depth++;
    else if (char === ")" || char === "}") depth--;
    else if (char === "," && depth === 0) {
      args.push(text.slice(start, index));
      start = index + 1;
    }
  }
  args.push(text.slice(start));
  return args;
}

/** % を1つ含むパターンに一致すれば、% に当たる部分（stem）を返す。 */
export function matchPattern(pattern: string, word: string): string | undefined {
  const percent = pattern.indexOf("%");
  if (percent < 0) return pattern === word ? "" : undefined;
  const prefix = pattern.slice(0, percent);
  const suffix = pattern.slice(percent + 1);
  if (word.length < prefix.length + suffix.length || !word.startsWith(prefix) || !word.endsWith(suffix)) return undefined;
  return word.slice(prefix.length, word.length - suffix.length);
}

function patsubst(from: string, to: string, word: string): string {
  const stem = matchPattern(from, word);
  return stem === undefined ? word : to.replace("%", stem);
}

/** パスの . と .. を解決する。 */
function normalize(path: string): string {
  const absolute = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !absolute) parts.push(part);
  }
  return (absolute ? "/" : "") + parts.join("/") || (absolute ? "/" : ".");
}

interface Scope {
  makefile: Makefile;
  automatic: Record<string, string>;
  /** 引数を展開する。extra で一時的な変数（foreach の変数、call の $(1) など）を与える。 */
  expand(text: string, extra?: Record<string, string>): Promise<string>;
}

type MakeFunction = (args: string[], scope: Scope) => Promise<string>;

const eachWord = (map: (word: string, arg: string) => string): MakeFunction =>
  async ([arg, text], { expand }) => {
    const value = (await expand(arg ?? "")).trim();
    return words(await expand(text ?? "")).map((word) => map(word, value)).join(" ");
  };

const filterBy = (keep: boolean): MakeFunction => async ([patterns, text], { expand }) => {
  const list = words(await expand(patterns ?? ""));
  return words(await expand(text ?? "")).filter((word) => list.some((pattern) => matchPattern(pattern, word) !== undefined) === keep).join(" ");
};

const FUNCTIONS: Record<string, MakeFunction> = {
  async subst([from, to, text], { expand }) {
    return (await expand(text ?? "")).split(await expand(from ?? "")).join(await expand(to ?? ""));
  },
  async patsubst([from, to, text], { expand }) {
    const [pattern, replacement] = [(await expand(from ?? "")).trim(), (await expand(to ?? "")).trim()];
    return words(await expand(text ?? "")).map((word) => patsubst(pattern, replacement, word)).join(" ");
  },
  strip: async ([text], { expand }) => words(await expand(text ?? "")).join(" "),
  async findstring([find, text], { expand }) {
    const needle = await expand(find ?? "");
    return (await expand(text ?? "")).includes(needle) ? needle : "";
  },
  filter: filterBy(true),
  "filter-out": filterBy(false),
  addprefix: eachWord((word, prefix) => prefix + word),
  addsuffix: eachWord((word, suffix) => word + suffix),
  basename: async ([text], { expand }) => words(await expand(text ?? "")).map((word) => word.replace(/\.[^./]*$/, "")).join(" "),
  suffix: async ([text], { expand }) => words(await expand(text ?? "")).map((word) => /\.[^./]*$/.exec(word)?.[0] ?? "").filter(Boolean).join(" "),
  notdir: async ([text], { expand }) => words(await expand(text ?? "")).map((word) => word.slice(word.lastIndexOf("/") + 1)).join(" "),
  dir: async ([text], { expand }) => words(await expand(text ?? "")).map((word) => word.slice(0, word.lastIndexOf("/") + 1) || "./").join(" "),
  abspath: async ([text], { expand }) => words(await expand(text ?? "")).map(normalize).join(" "),
  realpath: async ([text], { expand }) => words(await expand(text ?? "")).map(normalize).join(" "),
  async join([first, second], { expand }) {
    const [a, b] = [words(await expand(first ?? "")), words(await expand(second ?? ""))];
    return Array.from({ length: Math.max(a.length, b.length) }, (_, index) => (a[index] ?? "") + (b[index] ?? "")).join(" ");
  },
  sort: async ([text], { expand }) => [...new Set(words(await expand(text ?? "")))].sort().join(" "),
  word: async ([n, text], { expand }) => words(await expand(text ?? ""))[Number(await expand(n ?? "")) - 1] ?? "",
  async wordlist([start, end, text], { expand }) {
    const list = words(await expand(text ?? ""));
    return list.slice(Number(await expand(start ?? "")) - 1, Number(await expand(end ?? ""))).join(" ");
  },
  words: async ([text], { expand }) => String(words(await expand(text ?? "")).length),
  firstword: async ([text], { expand }) => words(await expand(text ?? ""))[0] ?? "",
  lastword: async ([text], { expand }) => words(await expand(text ?? "")).at(-1) ?? "",
  async if([condition, then, otherwise], { expand }) {
    return (await expand(condition ?? "")).trim() ? expand(then ?? "") : expand(otherwise ?? "");
  },
  async or(args, { expand }) {
    for (const arg of args) {
      const value = (await expand(arg)).trim();
      if (value) return value;
    }
    return "";
  },
  async and(args, { expand }) {
    let value = "";
    for (const arg of args) {
      value = (await expand(arg)).trim();
      if (!value) return "";
    }
    return value;
  },
  async foreach([name, list, text], { expand }) {
    const variable = (await expand(name ?? "")).trim();
    const results: string[] = [];
    for (const word of words(await expand(list ?? ""))) results.push(await expand(text ?? "", { [variable]: word }));
    return results.filter((result) => result !== "").join(" ");
  },
  async call([name, ...args], scope) {
    const variable = scope.makefile.variables.get((await scope.expand(name ?? "")).trim());
    if (!variable) return "";
    const params: Record<string, string> = { "0": (await scope.expand(name ?? "")).trim() };
    for (const [index, arg] of args.entries()) params[String(index + 1)] = await scope.expand(arg);
    // 呼び出し元の $(1) などが残らないよう、渡さなかった番号は空にする。
    for (let index = args.length + 1; index <= 9; index++) params[String(index)] ??= "";
    return scope.expand(variable.value, params);
  },
  async value([name], { makefile, expand }) {
    return makefile.variables.get((await expand(name ?? "")).trim())?.value ?? "";
  },
  async origin([name], { makefile, automatic, expand }) {
    const key = (await expand(name ?? "")).trim();
    if (key in automatic) return "automatic";
    return makefile.variables.get(key)?.origin ?? "undefined";
  },
  async wildcard([patterns], { makefile, expand }) {
    const results: string[] = [];
    for (const pattern of words(await expand(patterns ?? ""))) results.push(...await makefile.host.wildcard(pattern));
    return results.join(" ");
  },
  shell: async ([command], { makefile, expand }) => shellOutput(await makefile.host.shell(await expand(command ?? ""))),
  async info([text], { makefile, expand }) {
    makefile.host.log((await expand(text ?? "")) + "\n");
    return "";
  },
  async warning([text], { makefile, expand }) {
    makefile.host.log(`warning: ${await expand(text ?? "")}\n`);
    return "";
  },
  async error([text], { expand }) {
    throw new MakeError(`*** ${await expand(text ?? "")}.  Stop.`);
  },
};
