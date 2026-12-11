#!/usr/bin/env node
// ==============================================================================
// scan-repo.mjs — 扫描真实代码库，产出结构化事实（facts.json）
//
// 设计意图（v5.0 核心变更）：
//   v4.x 让 AI 手工填写 67 个占位符 + 109 处 AI-INSERT 标记。
//   v5.0 把「能代码里读出来的」全部交给本脚本，AI 只处理真正需要判断的部分。
//
// 输出：.sop/scan.json
// 用法：node scripts/scan-repo.mjs [--json] [--out <path>]
// ==============================================================================

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "fs";
import { join, relative, extname, basename, dirname } from "path";
import {
  collectColorDebt,
  repeatColorRanking,
  globToRegExp,
  makeColorAllowChecker,
  CI_CANDIDATES,
  expandCiFiles,
  detectGateInvocation,
} from "./lib/scan-lib.mjs";

const cwd = process.cwd();
const argv = process.argv.slice(2);
const jsonOnly = argv.includes("--json");
const outIdx = argv.indexOf("--out");
const outPath = outIdx >= 0 ? argv[outIdx + 1] : join(cwd, ".sop", "scan.json");

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", ".next", ".nuxt", ".turbo",
  "coverage", ".sop", ".workbuddy", ".codebuddy", "public", "assets", "static",
  "__tests__", "__mocks__", "__snapshots__", ".vite", ".cache", "vendor",
]);

const CODE_EXT = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".vue", ".svelte", ".mjs", ".cjs",
]);
const STYLE_EXT = new Set([".css", ".scss", ".less", ".sass"]);

const facts = {
  meta: {
    scannedAt: new Date().toISOString(),
    tool: "scan-repo.mjs",
    version: "5.1",
    root: cwd,
  },
  package: {},
  framework: {},
  router: {},
  state: {},
  style: {},
  tokens: {},
  uiLibrary: {},
  api: {},
  auth: {},
  layers: {},
  enforcement: {},
  commands: {},
  ci: {},
  codeStyle: {},
  debt: {},
  scanScope: {},
  repo: {},
};

// ── 工具函数 ────────────────────────────────────────────────────────────────
function readText(p) {
  try { return readFileSync(p, "utf8"); } catch { return ""; }
}
function readJSON(p) {
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
}
function walk(dir, acc = [], depth = 0) {
  if (depth > 6) return acc;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".codebuddy" && e.name !== ".github") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, acc, depth + 1);
    } else if (e.isFile()) {
      acc.push(full);
    }
  }
  return acc;
}
function rel(p) { return relative(cwd, p).replace(/\\/g, "/"); }
function countFiles(dir, pred) {
  if (!existsSync(dir)) return 0;
  return walk(dir).filter(pred).length;
}

// ── 1. package.json ─────────────────────────────────────────────────────────
const pkgPath = join(cwd, "package.json");
const pkg = readJSON(pkgPath);
if (!pkg) {
  console.error("❌ 找不到 package.json，scan-repo 只支持 Node 系前端项目。");
  process.exit(2);
}
facts.package = {
  name: pkg.name || basename(cwd),
  version: pkg.version || "",
  type: pkg.type || "",
  private: !!pkg.private,
  deps: Object.keys(pkg.dependencies || {}),
  devDeps: Object.keys(pkg.devDependencies || {}),
  workspaces: pkg.workspaces || null,
};

// ── 2. 构建工具与框架 ───────────────────────────────────────────────────────
// 依赖**对象**：版本号在这里，facts.package.deps 只是包名列表。
// 带 scope 的包名本身含 "@"，不能用 split("@")（会切错位置）。
const depVersionMap = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
// 精确匹配包名。不能只靠 startsWith —— "react-router" 以 "react" 开头，
// 前缀匹配会让查 react 时先命中 react-router，取到错的版本。
const has = (n) => Object.prototype.hasOwnProperty.call(depVersionMap, n);
const ver = (n) => {
  const raw = depVersionMap[n];
  if (!raw) return "";
  const m = String(raw).replace(/^[\^~>=<\s]+/, "").match(/^(\d+)/);
  return m ? m[1] : "";
};

let fw = { category: "unknown", name: "", version: "", buildTool: "" };
if (has("next")) fw = { category: "React", name: "Next.js", version: ver("next"), buildTool: "next" };
else if (has("nuxt")) fw = { category: "Vue", name: "Nuxt", version: ver("nuxt"), buildTool: "nuxt" };
else if (has("react")) fw = { category: "React", name: "React", version: ver("react"), buildTool: "" };
else if (has("vue")) fw = { category: "Vue", name: "Vue", version: ver("vue"), buildTool: "" };
else if (has("@tarojs/taro")) fw = { category: "React", name: "Taro", version: ver("@tarojs/taro"), buildTool: "taro" };
else if (has("svelte")) fw = { category: "Svelte", name: "Svelte", version: ver("svelte"), buildTool: "" };
else if (has("@angular/core")) fw = { category: "Angular", name: "Angular", version: ver("@angular/core"), buildTool: "" };
else if (has("solid-js")) fw = { category: "Solid", name: "Solid", version: ver("solid-js"), buildTool: "" };

if (has("vite")) fw.buildTool = fw.buildTool || "vite";
else if (has("webpack")) fw.buildTool = fw.buildTool || "webpack";
else if (has("turbopack")) fw.buildTool = fw.buildTool || "turbopack";
else if (has("@tarojs/cli")) fw.buildTool = fw.buildTool || "taro";
else if (has("rspack")) fw.buildTool = fw.buildTool || "rspack";

facts.framework = fw;
facts.router = {
  mechanism: "",
  library: "",
  version: "",
  dirs: [],
};
if (has("react-router") || has("react-router-dom")) {
  facts.router = { mechanism: "react-router", library: "react-router", version: ver("react-router"), dirs: [] };
} else if (has("vue-router")) {
  facts.router = { mechanism: "vue-router", library: "vue-router", version: ver("vue-router"), dirs: [] };
} else if (fw.name === "Next.js") {
  facts.router = { mechanism: "next-app|next-pages", library: "next", version: fw.version, dirs: [] };
}

// ── 3. 状态管理 ─────────────────────────────────────────────────────────────
const stateLibs = [
  ["redux", "redux"], ["@reduxjs/toolkit", "redux-toolkit"], ["pinia", "pinia"],
  ["zustand", "zustand"], ["mobx", "mobx"], ["recoil", "recoil"], ["jotai", "jotai"],
  ["valtio", "valtio"], ["@tanstack/react-query", "react-query"], ["swr", "swr"],
];
const foundState = stateLibs.filter(([d]) => has(d)).map(([, n]) => n);
facts.state = {
  libraries: foundState,
  primary: foundState[0] || "",
  dirs: [],
};

// ── 4. 样式方案与 token 层 ─────────────────────────────────────────────────
let styleSolution = "";
if (has("tailwindcss")) styleSolution = "tailwind";
else if (has("styled-components")) styleSolution = "styled-components";
else if (has("@emotion/react")) styleSolution = "emotion";
else if (has("sass")) styleSolution = "scss";
else if (has("less")) styleSolution = "less";

const allFiles = walk(cwd);
const codeFiles = allFiles.filter((f) => CODE_EXT.has(extname(f)));
const styleFiles = allFiles.filter((f) => STYLE_EXT.has(extname(f)));

facts.style = {
  solution: styleSolution,
  cssModules: codeFiles.some((f) => /\.module\.(css|scss|less)$/.test(f)),
  styleFileCount: styleFiles.length,
  styleDirs: [...new Set(styleFiles.map((f) => relative(join(cwd, "src"), f).split(/[\\/]/).slice(0, 2).join("/")).filter((d) => d && !d.startsWith("..")))],
};

// token 源：CSS 变量 / tailwind config / theme 文件
const tokenCandidates = [
  { file: "tailwind.config.js", kind: "tailwind-config" },
  { file: "tailwind.config.ts", kind: "tailwind-config" },
  { file: "tailwind.config.cjs", kind: "tailwind-config" },
  { file: "src/styles/theme.ts", kind: "theme-ts" },
  { file: "src/theme.ts", kind: "theme-ts" },
  { file: "src/styles/tokens.ts", kind: "tokens-ts" },
  { file: "src/tokens.ts", kind: "tokens-ts" },
  { file: "src/styles/variables.css", kind: "css-vars" },
  { file: "src/styles/globals.css", kind: "css-vars" },
  { file: "src/index.css", kind: "css-vars" },
];
const tokenSrc = tokenCandidates.find((c) => existsSync(join(cwd, c.file)));

// CSS 变量定义（--color-xxx / --spacing-xxx）
const cssVarNames = new Set();
for (const f of styleFiles.slice(0, 200)) {
  const t = readText(f);
  for (const m of t.matchAll(/(--[a-z0-9-]+)\s*:/g)) cssVarNames.add(m[1]);
}

facts.tokens = {
  hasTokenLayer: !!tokenSrc || cssVarNames.size > 0,
  source: tokenSrc ? tokenSrc.file : (cssVarNames.size ? "CSS 变量（分散定义）" : ""),
  sourceKind: tokenSrc ? tokenSrc.kind : (cssVarNames.size ? "css-vars" : "none"),
  varCount: cssVarNames.size,
  sampleVars: [...cssVarNames].slice(0, 20),
  mappedToUtility: styleSolution === "tailwind" || styleSolution === "styled-components" || styleSolution === "emotion",
  darkModeSwitch: "",
};
// 深色模式：检查 .dark 类 / prefers-color-scheme / data-theme
for (const f of styleFiles.slice(0, 120)) {
  const t = readText(f);
  if (/prefers-color-scheme/.test(t)) { facts.tokens.darkModeSwitch = "prefers-color-scheme"; break; }
  if (/\.dark\b|\[data-theme=['"]?dark/.test(t)) { facts.tokens.darkModeSwitch = "class / data attribute"; break; }
}

// ── 5. UI 组件库 ────────────────────────────────────────────────────────────
const uiLibs = [
  ["antd", "Ant Design"], ["antd-mobile", "Ant Design Mobile"], ["element-plus", "Element Plus"],
  ["naive-ui", "Naive UI"], ["taro-ui", "Taro UI"], ["@mui/material", "MUI"],
  ["@chakra-ui/react", "Chakra UI"], ["vuetify", "Vuetify"], ["radix-ui", "Radix"],
  ["@radix-ui/react-dialog", "Radix"], ["shadcn", "shadcn/ui"], ["@mantine/core", "Mantine"],
];
const foundUi = uiLibs.filter(([d]) => has(d)).map(([, n]) => n);
facts.uiLibrary = {
  libraries: foundUi,
  primary: foundUi[0] || "",
  version: foundUi[0] ? ver(uiLibs.find(([d]) => has(d))[0]) : "",
  // 区分「成品组件库」与「无样式底层原语」——
  // 对 Radix / Ark UI 这类说"优先用已有组件"是错的建议：它们只提供行为，不含样式。
  kind: /radix|ark-ui|headlessui|react-aria/i.test(foundUi[0] || "")
    ? "primitive"
    : foundUi[0] ? "library" : "",
};

// ── 6. API 层 ───────────────────────────────────────────────────────────────
const apiLibs = ["axios", "umi-request", "@tanstack/react-query", "swr", "ky", "got"];
const foundApi = apiLibs.filter((d) => has(d));
const apiDirs = ["src/api", "src/services", "src/service", "src/request", "src/requests", "api", "services"]
  .filter((d) => existsSync(join(cwd, d)));
facts.api = {
  libraries: foundApi,
  wrapperFiles: apiDirs.flatMap((d) =>
    readdirSync(join(cwd, d)).filter((f) => /\.(ts|js)$/.test(f)).map((f) => `${d}/${f}`)
  ).slice(0, 10),
  baseUrl: (readText(join(cwd, "src", "api", "request.ts")) + readText(join(cwd, "src", "utils", "request.ts"))).match(/baseURL\s*[:=]\s*['"]([^'"]+)/)?.[1] || "",
};

// ── 7. 认证鉴权 ─────────────────────────────────────────────────────────────
let authSignals = [];
for (const f of codeFiles.slice(0, 400)) {
  const t = readText(f);
  if (/\btoken\b/i.test(t) && /Authorization|jwt|JWT/i.test(t)) authSignals.push(rel(f));
  if (/beforeEach\s*\(/.test(t) && /login|auth/i.test(t)) authSignals.push(rel(f));
}
facts.auth = {
  hasAuth: authSignals.length > 0,
  signals: [...new Set(authSignals)].slice(0, 6),
  mechanism: "",
};
if (/JWT|jwt/i.test(codeFiles.slice(0, 200).map((f) => readText(f)).join("\n"))) facts.auth.mechanism = "JWT";

// ── 8. 分层与目录归属 ───────────────────────────────────────────────────────
const LAYER_CANDIDATES = [
  { key: "page", label: "展示层", dirs: ["src/pages", "src/views", "src/app", "pages", "app"] },
  { key: "component", label: "组件层", dirs: ["src/components", "src/ui", "components", "src/widgets"] },
  { key: "hook", label: "逻辑层", dirs: ["src/hooks", "src/composables", "hooks", "src/use"] },
  { key: "service", label: "业务层", dirs: ["src/services", "src/service", "src/store", "src/stores", "src/models"] },
  { key: "api", label: "数据层", dirs: ["src/api", "src/request", "src/requests", "api"] },
  { key: "utils", label: "工具层", dirs: ["src/utils", "src/lib", "src/helpers", "utils", "lib"] },
  { key: "type", label: "类型层", dirs: ["src/types", "src/interfaces", "types", "typings"] },
  { key: "const", label: "常量层", dirs: ["src/consts", "src/constants", "consts", "constants"] },
  { key: "style", label: "样式层", dirs: ["src/styles", "src/assets", "styles"] },
  { key: "test", label: "测试层", dirs: ["src/__tests__", "tests", "test", "e2e"] },
];
facts.layers = {};
for (const l of LAYER_CANDIDATES) {
  const found = l.dirs.filter((d) => existsSync(join(cwd, d)));
  if (found.length) facts.layers[l.key] = { label: l.label, dirs: found, fileCount: countFiles(join(cwd, found[0]), (f) => CODE_EXT.has(extname(f))) };
}
const srcRoot = ["src", "app", "."].find((d) => existsSync(join(cwd, d)) && d !== ".");
facts.layers.root = srcRoot;

// ── 9. 现有强制层（含文件名变体覆盖）────────────────────────────────────────
function findConfig(names, keyword) {
  for (const n of names) {
    const p = join(cwd, n);
    if (!existsSync(p)) continue;
    const t = readText(p);
    if (!keyword || keyword.test(t)) return { file: n, matched: !!keyword };
  }
  return null;
}
const eslintCfg = findConfig(
  ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml", ".eslintrc.yaml"],
  /no-restricted-imports|import\/no-restricted-paths|boundaries|zones/
);
const depCruiser = findConfig(
  [".dependency-cruiser.json", ".dependency-cruiser.js", ".dependency-cruiser.cjs", "dependency-cruiser.config.js", "dependency-cruiser.config.cjs", ".dependency-cruiser.mjs"],
  /forbidden|path|/
);
const stylelint = findConfig(
  [".stylelintrc", ".stylelintrc.json", ".stylelintrc.js", ".stylelintrc.cjs", ".stylelintrc.yml", "stylelint.config.js", "stylelint.config.cjs", "stylelint.config.mjs", ".stylelintrc.yaml"],
  /color-no-hex|declaration-property-value-disallowed-list|stylelint-config/,
);
facts.enforcement = {
  eslintBoundaries: eslintCfg ? { file: eslintCfg.file, hasBoundaryRule: eslintCfg.matched } : null,
  dependencyCruiser: depCruiser ? { file: depCruiser.file } : null,
  stylelint: stylelint ? { file: stylelint.file } : null,
  hasAny: !!(eslintCfg || depCruiser || stylelint),
  // 已知缺口（v4.x 未覆盖）：.cjs 变体、config.cjs 形式
  scannedNames: 40,
};

// ── 10. 命令 ────────────────────────────────────────────────────────────────
const scripts = pkg.scripts || {};
function pickScript(...keys) {
  for (const k of keys) {
    for (const [name, cmd] of Object.entries(scripts)) {
      if (name === k) return cmd;
    }
  }
  return "";
}
facts.commands = {
  build: pickScript("build", "build:prod", "build:sit", "build:dev"),
  dev: pickScript("dev", "start", "serve", "dev:h5", "dev:weapp"),
  lint: pickScript("lint", "lint:js", "eslint"),
  typecheck: pickScript("typecheck", "tsc", "type-check"),
  test: pickScript("test", "test:unit", "jest", "vitest"),
  coverage: pickScript("coverage", "test:coverage"),
  all: scripts,
};

// ── 11. CI ──────────────────────────────────────────────────────────────────
// 与门禁共用 scan-lib 的同一套判定：这里的 hasSopCheck 会渲染进 debt.mdc，
// 门禁的 [CI] 告警也基于同一事实。两处各写一套必然分叉，
// 分叉后账本说「已接入」、门禁说「没接入」，用户不知道该信谁。
const ciFiles = expandCiFiles(CI_CANDIDATES, {
  exists: (p) => existsSync(join(cwd, p)),
  listDir: (p) => readdirSync(join(cwd, p)),
}).map((f) => ({ ...f, text: readText(join(cwd, f.path)) }));
const ciInfo = detectGateInvocation(ciFiles, scripts);
facts.ci = {
  detected: [...new Set(ciFiles.map((f) => f.name))],
  files: ciFiles.map((f) => f.path),
  hasSopCheck: ciInfo.invoked,
  via: ciInfo.via,
  how: ciInfo.how,
  gateScripts: ciInfo.gateScriptKeys,
};

// ── 12. 硬编码色值存量 ──────────────────────────────────────────────────────
// 与 sop-check 门禁共用 scan-lib 的扫描逻辑，保证「基线数字」与「门禁数字」同口径。
// 口径不一致的基线比没有基线更糟：它会让人误判「已经修好了」。
//
// 以下三项必须与门禁完全一致，否则基线会虚高：
//   1. ignore 规则（测试文件、构建产物不该算进基线）
//   2. srcDirs（门禁只扫 src/，不是整个仓库）
//   3. 正则细节（console 不含 error；any 含 Array<any>）
const projectCfg = readJSON(join(cwd, "sop.config.json")) || {};
const ignoreGlobs = Array.isArray(projectCfg.ignore)
  ? projectCfg.ignore
  : ["**/*.test.*", "**/*.spec.*", "**/dist/**", "**/build/**", "**/node_modules/**"];
const ignoreRes = ignoreGlobs.map(globToRegExp);
const isIgnored = (relPath) => ignoreRes.some((re) => re.test(relPath));

// 门禁只扫 srcDirs（默认 src）。扫描同样限定在该范围。
const srcDirs = Array.isArray(projectCfg.srcDirs) && projectCfg.srcDirs.length
  ? projectCfg.srcDirs
  : ["src"];
const inSrcScope = (relPath) =>
  srcDirs.some((d) => relPath === d || relPath.startsWith(d + "/"));

const scopedCodeFiles = codeFiles.filter((f) => {
  const r = rel(f);
  return inSrcScope(r) && !isIgnored(r);
});
const scopedStyleFiles = styleFiles.filter((f) => {
  const r = rel(f);
  return inSrcScope(r) && !isIgnored(r);
});

// ── 扫描范围守卫 ────────────────────────────────────────────────────────────
//
// 「一个文件都没扫到」与「扫到了但没有违规」产生的数字**都是 0**，
// 但它们是两件完全不同的事。
//
// 旧实现没有任何守卫：srcDirs 配错（src → app）时本脚本静默产出全 0 的 facts，
// gen-rules 照抄进 debt.mdc —— 而全 0 时 renderDebtSections 返回**空串**，
// gen-rules 又是 `if (debtNumbers) push`，于是账本里**连区块都没有**。
// 读者看到一份没有「代码熵」章节的账本，只会认为这块是干净的。
// 这正是 kit 反复强调的「漏项比数字错更危险：数字错读者会怀疑，漏项读者根本不知道」。
//
// 门禁侧（sop-check.mjs）已同步修好，两处口径必须一致——
// 扫描器的结论会渲染进账本，门禁的结论决定放不放行。
const scanEmpty = scopedCodeFiles.length === 0 && scopedStyleFiles.length === 0;
facts.scanScope = {
  srcDirs,
  codeFiles: scopedCodeFiles.length,
  styleFiles: scopedStyleFiles.length,
  empty: scanEmpty,
  noCodeFiles: scopedCodeFiles.length === 0,
};

const colorAllowChecker = makeColorAllowChecker({
  paths: projectCfg.colorAllowPaths || [],
  values: projectCfg.colorAllowValues || [],
  legacy: projectCfg.colorAllowPatterns || [],
});

const colorDebt = collectColorDebt(
  scopedCodeFiles.filter((f) => !/tailwind\.config/.test(f)).map((p) => ({ p, rel: rel(p) })),
  scopedStyleFiles.map((p) => ({ p, rel: rel(p) })),
  (relPath, val) => isIgnored(relPath) || colorAllowChecker(relPath, val),
  readText,
);

facts.debt = {
  styleColorCount: colorDebt.style.length,
  codeColorCount: colorDebt.code.length,
  tailwindArbitraryCount: colorDebt.code.length,
  totalColorCount: colorDebt.total,
  repeatColors: repeatColorRanking(colorDebt.byValue, 10),
  sampleHits: [...colorDebt.style, ...colorDebt.code].slice(0, 8),
  // console / any / 超长文件：与门禁同口径
//   console —— 门禁只计 log|debug|info|warn（不含 error，error 属合理日志）
//   any    —— 门禁正则含 Array<any> 分支
consoleCount: (() => {
    let n = 0;
    for (const f of scopedCodeFiles) {
      const t = readText(f);
      n += (t.match(/console\.(log|debug|info|warn)\s*\(/g) || []).length;
    }
    return n;
  })(),
  // any 按「行」计数（与门禁一致：门禁用 .test() 逐行判定，每行最多计 1 次）。
  // 同一行出现两处 any 只算一处——门禁报的是 file:line 列表，基线必须同口径。
  anyCount: (() => {
    let n = 0;
    const re = /:\s*any\b|\bas\s+any\b|<any>|Array<any>/i;
    for (const f of scopedCodeFiles) {
      const t = readText(f);
      for (const line of t.split(/\r?\n/)) {
        const code = line.replace(/^\s*\/\/.*$/, "").replace(/\/\/.*$/, "");
        if (re.test(code)) n++;
      }
    }
    return n;
  })(),
  oversizedFiles: (() => {
    const big = [];
    const maxLines = Number.isFinite(projectCfg.maxFileLines) ? projectCfg.maxFileLines : 300;
    for (const f of scopedCodeFiles) {
      try {
        const lines = readText(f).split(/\r?\n/).length;
        if (lines > maxLines) big.push({ file: rel(f), lines });
      } catch {}
    }
    return big.sort((a, b) => b.lines - a.lines).slice(0, 8);
  })(),
  maxFileLinesThreshold: Number.isFinite(projectCfg.maxFileLines) ? projectCfg.maxFileLines : 300,
};

// ── 13. 代码风格采样 ────────────────────────────────────────────────────────
const componentFiles = codeFiles.filter((f) => /\.(tsx|jsx|vue)$/.test(f)).slice(0, 30);
facts.codeStyle = {
  sampleCount: componentFiles.length,
  samples: componentFiles.slice(0, 8).map(rel),
  declaration: "",
  exportStyle: "",
  propsStyle: "",
  typing: existsSync(join(cwd, "tsconfig.json")) ? "TypeScript" : "JavaScript",
};
if (componentFiles.length >= 3) {
  const texts = componentFiles.map((f) => readText(f));
  const joined = texts.join("\n");
  const arrowFn = (joined.match(/export\s+const\s+\w+\s*[:=]/g) || []).length;
  const fnDecl = (joined.match(/export\s+function\s+\w+/g) || []).length;
  const defComp = (joined.match(/export\s+default\s+function/g) || []).length;
  facts.codeStyle.exportStyle = arrowFn >= fnDecl && arrowFn > 0 ? "export const X = ..." : (fnDecl > 0 ? "export function X()" : (defComp > 0 ? "export default function" : "混合/未采样"));
  const typeProps = (joined.match(/type\s+\w*Props\s*=/g) || []).length;
  const ifaceProps = (joined.match(/interface\s+\w*Props/g) || []).length;
  facts.codeStyle.propsStyle = typeProps >= ifaceProps && typeProps > 0 ? "type Props = {...}" : (ifaceProps > 0 ? "interface Props {}" : "未见显式 Props 类型");
  facts.codeStyle.declaration = fw.category === "Vue"
    ? (/defineProps/.test(joined) ? "<script setup> + defineProps" : "Options API / 未采样")
    : (/\buseState\b|\buseEffect\b/.test(joined) ? "React Hooks" : (/class\s+\w+\s+extends/.test(joined) ? "Class 组件" : "函数组件"));
} else {
  facts.codeStyle.declaration = "样本不足";
}

// ── 14. 仓库信息 ────────────────────────────────────────────────────────────
facts.repo = {
  hasGit: existsSync(join(cwd, ".git")),
  isMonorepo: !!(pkg.workspaces || existsSync(join(cwd, "pnpm-workspace.yaml"))),
  rootName: facts.package.name,
};

// ── 输出 ────────────────────────────────────────────────────────────────────
try {
  // 目录必须跟着 outPath 走，不能硬编码 .sop。
  // 否则 --out 指向别处时，仍会在项目里凭空建出 .sop/ 目录。
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(facts, null, 2), "utf8");
} catch (e) {
  console.error("❌ 无法写入扫描结果：" + e.message);
  process.exit(2);
}

if (jsonOnly) {
  process.stdout.write(JSON.stringify(facts, null, 2));
} else {
  const L = [];
  L.push("── scan-repo 扫描结果 " + "─".repeat(48));  L.push(`框架      ${facts.framework.category} ${facts.framework.name} ${facts.framework.version} / 构建 ${facts.framework.buildTool || "(未识别)"}`);
  L.push(`路由      ${facts.router.mechanism || "(未识别)"}`);
  L.push(`状态      ${facts.state.libraries.join(", ") || "(无)"}`);
  L.push(`样式      ${facts.style.solution || "(无)"} | token 层：${facts.tokens.hasTokenLayer ? facts.tokens.source : "无"}`);
  L.push(`UI 库     ${facts.uiLibrary.libraries.join(", ") || "(无)"}`);
  L.push(`分层      ${Object.keys(facts.layers).filter((k) => k !== "root").join(", ") || "(未识别)"}`);
  L.push(`强制层    eslint边界=${facts.enforcement.eslintBoundaries ? "✓ " + facts.enforcement.eslintBoundaries.file : "✗"} depCruiser=${facts.enforcement.dependencyCruiser ? "✓" : "✗"} stylelint=${facts.enforcement.stylelint ? "✓" : "✗"}`);
  L.push(`CI        ${facts.ci.detected.join(", ") || "(无)"} | 已接 sop-check：${facts.ci.hasSopCheck ? "是" : "否"}`);
  L.push(`存量债    裸色值 ${facts.debt.totalColorCount}（样式 ${facts.debt.styleColorCount} / 代码 ${facts.debt.codeColorCount}）| console ${facts.debt.consoleCount} | any ${facts.debt.anyCount}`);
  L.push(`代码风格  ${facts.codeStyle.declaration} | ${facts.codeStyle.exportStyle} | ${facts.codeStyle.propsStyle}（样本 ${facts.codeStyle.sampleCount}）`);
  L.push("─".repeat(64));
  // 扫描范围为空必须出声——否则上面那行「console 0」会被当成「已经清干净了」。
  if (facts.scanScope.empty) {
    L.push("");
    L.push(`⚠️  未匹配到任何源文件（srcDirs=${facts.scanScope.srcDirs.join(", ")}）`);
    L.push("    上面所有存量数字都是「什么都没扫到」，不是「已经干净」。");
    L.push("    请核对 sop.config.json 的 srcDirs / ignore 后重新扫描。");
    L.push("    本次生成的 debt.mdc 不含存量区块——读者会误以为这块是干净的。");
  } else if (facts.scanScope.noCodeFiles) {
    L.push("");
    L.push(`⚠️  未匹配到任何代码文件（srcDirs=${facts.scanScope.srcDirs.join(", ")}）`);
    L.push("    console / any 两项不可测，请核对 srcDirs。");
  }
  L.push(`已写入 ${rel(outPath)}`);
  console.log(L.join("\n"));
}
