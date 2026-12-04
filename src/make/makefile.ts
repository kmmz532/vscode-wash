// Makefileの解析と変数の展開。WashApiにもVS Codeにも依存しない。

export interface Rule {
  targets: string[];
  prerequisites: string[];
  recipe: string[];
  /** % を含むパターンルールのとき true。 */
  pattern: boolean;
}

export interface Makefile {
  rules: Rule[];
  variables: Map<string, Variable>;
  phony: Set<string>;
  /** 最初の通常ルールの最初のターゲット。 */
  defaultTarget?: string;
}

export interface Variable {
  value: string;
  /** := で定義した変数は定義時に展開済みのため、参照時に再展開しない。 */
  simple: boolean;
  /** コマンドラインで指定した変数は、Makefileの定義で上書きしない。 */
  override?: boolean;
}

export class MakeError extends Error {}

/** Makefileを解析する。variables には、コマンドラインと環境変数の値を渡す。 */
export function parseMakefile(text: string, variables: Map<string, Variable>, file = "Makefile"): Makefile {
  const makefile: Makefile = { rules: [], variables, phony: new Set() };
  const lines = joinContinuations(text.replace(/\r\n?/g, "\n").split("\n"));
  let current: Rule | undefined;

  for (const [index, raw] of lines) {
    if (raw.startsWith("\t")) {
      if (!current) {
        if (raw.trim() === "") continue;
        throw new MakeError(`${file}:${index}: *** recipe commences before first target.  Stop.`);
      }
      current.recipe.push(raw.slice(1));
      continue;
    }
    const line = stripComment(raw);
    if (line.trim() === "") continue;

    const assignment = /^\s*(?:export\s+|override\s+)?([^\s:#=+?!]+)\s*(:{1,3}=|\+=|\?=|=)\s*(.*)$/.exec(line);
    if (assignment) {
      current = undefined;
      assign(makefile.variables, assignment[1], assignment[2], assignment[3]);
      continue;
    }

    const colon = findRuleColon(line);
    if (colon < 0) throw new MakeError(`${file}:${index}: *** missing separator.  Stop.`);
    let [left, right] = [line.slice(0, colon), line.slice(colon + 1)];
    let inline: string | undefined;
    const semicolon = right.indexOf(";");
    if (semicolon >= 0) {
      inline = right.slice(semicolon + 1).trimStart();
      right = right.slice(0, semicolon);
    }
    const targets = words(expand(left, makefile.variables));
    const prerequisites = words(expand(right, makefile.variables));
    if (targets.length === 0) throw new MakeError(`${file}:${index}: *** missing target.  Stop.`);

    if (targets[0] === ".PHONY") {
      for (const name of prerequisites) makefile.phony.add(name);
      current = undefined;
      continue;
    }
    if (targets.every((target) => target.startsWith(".") && !target.includes("/") && target === target.toUpperCase())) {
      // .SUFFIXES や .DEFAULT など、対応しない特殊ターゲットは無視する。
      current = undefined;
      continue;
    }
    current = { targets, prerequisites, recipe: inline !== undefined ? [inline] : [], pattern: targets.some((target) => target.includes("%")) };
    makefile.rules.push(current);
    if (!makefile.defaultTarget && !current.pattern) makefile.defaultTarget = targets[0];
  }
  return makefile;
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

/** ルールの区切りの : の位置。$(...) の中の : とWindowsのドライブ名は除く。 */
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

function assign(variables: Map<string, Variable>, name: string, operator: string, value: string): void {
  const previous = variables.get(name);
  if (previous?.override) return;
  value = value.trimEnd();
  if (operator === "?=") {
    if (!previous) variables.set(name, { value, simple: false });
  } else if (operator === "+=") {
    if (!previous) variables.set(name, { value, simple: false });
    else {
      const added = previous.simple ? expand(value, variables) : value;
      variables.set(name, { value: previous.value ? `${previous.value} ${added}` : added, simple: previous.simple });
    }
  } else if (operator.startsWith(":")) {
    variables.set(name, { value: expand(value, variables), simple: true });
  } else {
    variables.set(name, { value, simple: false });
  }
}

export function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** $(VAR)、${VAR}、$X、$$ と、主な関数を展開する。automatic には $@ などの自動変数を渡す。 */
export function expand(text: string, variables: Map<string, Variable>, automatic: Record<string, string> = {}, depth = 0): string {
  if (depth > 50) throw new MakeError("*** Recursive variable references itself (eventually).  Stop.");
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
    result += reference_(reference, variables, automatic, depth);
  }
  return result;
}

function reference_(reference: string, variables: Map<string, Variable>, automatic: Record<string, string>, depth: number): string {
  const call = /^([a-z]+)\s+([\s\S]*)$/.exec(reference);
  if (call && FUNCTIONS[call[1]]) {
    return FUNCTIONS[call[1]](splitArgs(call[2]), (value) => expand(value, variables, automatic, depth + 1));
  }
  if (call && UNSUPPORTED.has(call[1])) throw new MakeError(`*** unsupported function '${call[1]}'.  Stop.`);
  const substitution = /^([^:]+):([^=]*)=([\s\S]*)$/.exec(reference);
  if (substitution) {
    const value = lookup(substitution[1], variables, automatic, depth);
    const from = substitution[2].includes("%") ? substitution[2] : "%" + substitution[2];
    const to = substitution[3].includes("%") ? substitution[3] : "%" + substitution[3];
    return words(value).map((word) => patsubst(from, to, word)).join(" ");
  }
  return lookup(expand(reference, variables, automatic, depth + 1), variables, automatic, depth);
}

function lookup(name: string, variables: Map<string, Variable>, automatic: Record<string, string>, depth: number): string {
  if (name in automatic) return automatic[name];
  const variable = variables.get(name);
  if (!variable) return "";
  return variable.simple ? variable.value : expand(variable.value, variables, automatic, depth + 1);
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

const UNSUPPORTED = new Set(["wildcard", "shell", "foreach", "call", "eval", "origin", "value", "info", "warning", "error", "realpath", "abspath", "join", "findstring", "or", "and", "file", "flavor", "guile", "let", "intcmp", "suffix"]);

const FUNCTIONS: Record<string, (args: string[], expand: (text: string) => string) => string> = {
  subst: ([from, to, text], e) => e(text ?? "").split(e(from ?? "")).join(e(to ?? "")),
  patsubst: ([from, to, text], e) => words(e(text ?? "")).map((word) => patsubst(e(from ?? "").trim(), e(to ?? "").trim(), word)).join(" "),
  strip: ([text], e) => words(e(text ?? "")).join(" "),
  filter: ([patterns, text], e) => {
    const list = words(e(patterns ?? ""));
    return words(e(text ?? "")).filter((word) => list.some((pattern) => matchPattern(pattern, word) !== undefined)).join(" ");
  },
  "filter-out": ([patterns, text], e) => {
    const list = words(e(patterns ?? ""));
    return words(e(text ?? "")).filter((word) => !list.some((pattern) => matchPattern(pattern, word) !== undefined)).join(" ");
  },
  addprefix: ([prefix, text], e) => words(e(text ?? "")).map((word) => e(prefix ?? "").trim() + word).join(" "),
  addsuffix: ([suffix, text], e) => words(e(text ?? "")).map((word) => word + e(suffix ?? "").trim()).join(" "),
  basename: ([text], e) => words(e(text ?? "")).map((word) => word.replace(/\.[^./]*$/, "")).join(" "),
  notdir: ([text], e) => words(e(text ?? "")).map((word) => word.slice(word.lastIndexOf("/") + 1)).join(" "),
  dir: ([text], e) => words(e(text ?? "")).map((word) => word.slice(0, word.lastIndexOf("/") + 1) || "./").join(" "),
  sort: ([text], e) => [...new Set(words(e(text ?? "")))].sort().join(" "),
  word: ([n, text], e) => words(e(text ?? ""))[Number(e(n ?? "")) - 1] ?? "",
  words: ([text], e) => String(words(e(text ?? "")).length),
  firstword: ([text], e) => words(e(text ?? ""))[0] ?? "",
  lastword: ([text], e) => words(e(text ?? "")).at(-1) ?? "",
  if: ([condition, then, otherwise], e) => e(condition ?? "").trim() ? e(then ?? "") : e(otherwise ?? ""),
};
