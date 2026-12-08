#!/usr/bin/env node
// ==============================================================================
// sop-check.mjs — SOP 门禁（v5.0）
//
// 检查什么：项目侧 SOP 是否还在正常工作。
// 不检查什么：业务代码质量（那是 lint / tsc / test 的事）。
//
// 设计原则：
//   1. FAIL 只给「真正不能交付」的问题——门禁自身失效、规则缺失、占位符未填。
//      存量债一律 WARN：存量债阻断会让 agent 永远卡住，最终团队关掉检查，
//      那是回到"没人跑检查"的状态，比有检查但吵更糟。
//   2. 每条告警要说清「怎么办」，不能只说「不对」。
//   3. 零匹配必须出声。检查静默跳过比检查报错更危险——它看起来像"没问题"。
//
// 用法：
//   node scripts/sop-check.mjs            # 人看
//   node scripts/sop-check.mjs --strict   # 有 WARN 也失败（CI 用）
//   node scripts/sop-check.mjs --json     # 机器读
//   node scripts/sop-check.mjs --refresh  # 刷新存量基线到当前值
// ==============================================================================

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "fs";
import { join, relative, extname, basename } from "path";
import { spawnSync } from "child_process";
import { collectColorDebt, repeatColorRanking, makeColorAllowChecker, globToRegExp } from "./lib/scan-lib.mjs";

const KIT_VERSION = "5.0";
const SCRIPT_VERSION = "5.0";
const cwd = process.cwd();
const args = new Set(process.argv.slice(2));
const STRICT = args.has("--strict");
const JSON_OUT = args.has("--json");
const REFRESH = args.has("--refresh");

const fails = [];
const warns = [];
let colorDebtNow = null;   // 色值扫描结果，供基线对比使用
const fail = (m) => fails.push(m);
const warn = (m) => warns.push(m);

// ── 工具 ────────────────────────────────────────────────────────────────────
function readText(p) { try { return readFileSync(p, "utf8"); } catch { return ""; } }
function readJSON(p) { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } }
function rel(p) { return relative(cwd, p).replace(/\\/g, "/"); }
function walk(dir, acc = [], depth = 0) {
  if (depth > 6) return acc;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".github") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (["node_modules", "dist", "build", "out", ".next", ".nuxt", "coverage", ".sop"].includes(e.name)) continue;
      walk(full, acc, depth + 1);
    } else if (e.isFile()) acc.push(full);
  }
  return acc;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. 配置
// ═══════════════════════════════════════════════════════════════════════════
const cfgPath = join(cwd, "sop.config.json");
const projectCfg = readJSON(cfgPath) || {};
const checks = (projectCfg.checks && typeof projectCfg.checks === "object") ? projectCfg.checks : {};
const budgetsCfg = (projectCfg.budgets && typeof projectCfg.budgets === "object") ? projectCfg.budgets : null;
const budgetsOff = projectCfg.budgets === false;
const budget = (k, d) => (budgetsCfg && Number.isFinite(budgetsCfg[k]) ? budgetsCfg[k] : d);

const BUDGETS = {
  entryMaxChars: budget("entryMaxChars", 3000),
  ruleMaxChars: budget("ruleMaxChars", 4000),
  rulesTotalMaxChars: budget("rulesTotalMaxChars", 12000),
  agentsMaxChars: budget("agentsMaxChars", 6000),
  agentsHardMaxChars: budget("agentsHardMaxChars", 12000),
};

// ═══════════════════════════════════════════════════════════════════════════
// 2. 项目 SOP 文件存在性
// ═══════════════════════════════════════════════════════════════════════════
const entryPath = join(cwd, "CODEBUDDY.md");
const agentsLegacy = join(cwd, "AGENTS.md");
const rulesDir = join(cwd, ".codebuddy", "rules");

// 规则文件收集——必须递归。
//
// CodeBuddy 原生支持两种规则布局：
//   扁平： .codebuddy/rules/baseline.mdc
//   目录： .codebuddy/rules/<name>/RULE.mdc
// 只扫一层会把目录形式的项目判成「没有任何 .mdc 规则」FAIL，
// 而且常驻字符统计会漏算——两个错误叠加，v5 最核心的「减负」指标就失真了。
//
// 返回相对 rulesDir 的路径（如 "baseline.mdc" / "my-baseline/RULE.mdc"），
// 便于同时用于存在性判断、内容读取与展示。
function collectRuleFiles(dir, base = dir, acc = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      collectRuleFiles(full, base, acc);
    } else if (e.name.endsWith(".mdc")) {
      acc.push(relative(base, full).replace(/\\/g, "/"));
    }
  }
  return acc;
}

const hasEntry = existsSync(entryPath);
const hasLegacyAgents = existsSync(agentsLegacy);
const rulesFiles = existsSync(rulesDir) ? collectRuleFiles(rulesDir) : [];
// 规则文件的绝对路径
const rulePath = (relPath) => join(rulesDir, relPath);

if (!hasEntry && !hasLegacyAgents) {
  fail("既没有 CODEBUDDY.md 也没有 AGENTS.md——项目尚未初始化 SOP。执行「初始化 SOP」。");
} else if (!hasEntry && hasLegacyAgents) {
  warn("项目仍是 v4.x 结构（AGENTS.md + ai-context/rules/）。执行「迁移到 v5 轻量结构」可减少约 90% 常驻上下文。");
}

if (hasEntry && hasLegacyAgents) {
  warn("CODEBUDDY.md 与 AGENTS.md 同时存在——两套入口会重复注入上下文。删掉 AGENTS.md（内容已在 .codebuddy/rules/）。");
}

// v4 残留检查
const v4RulesDir = join(cwd, "ai-context", "rules");
if (existsSync(v4RulesDir)) {
  const v4Files = readdirSync(v4RulesDir).filter((f) => f.endsWith(".md"));
  if (v4Files.length) {
    warn(`ai-context/rules/ 仍有 ${v4Files.length} 个旧版规则文件（${v4Files.slice(0, 3).join("、")}）——v5 已改用原生 .codebuddy/rules/*.mdc，旧文件不会被加载但会误导读者。迁移后请归档。`);
  }
}

// 必要规则检查。
// 判定基准是「有没有常驻铁律层」，不是「文件名是不是 baseline」——
// 门禁要管的是底线规则在不在，不是它叫什么。
//
// CodeBuddy 两种布局都合法：
//   扁平   .codebuddy/rules/baseline.mdc
//   目录   .codebuddy/rules/<name>/RULE.mdc
// 且项目常按自己的习惯命名目录（my-baseline / ticket-auction-baseline 等），
// 所以目录形式只要求它确实是常驻（alwaysApply: true）。
const residentRules = rulesFiles.filter((f) => /alwaysApply:\s*true/.test(readText(rulePath(f))));
if (hasEntry && residentRules.length === 0) {
  fail("缺少必要规则文件：.codebuddy/rules/ 下没有常驻铁律层（baseline.mdc，或任何 alwaysApply: true 的规则）——常驻规则缺了门禁形同虚设。");
}
if (hasEntry && rulesFiles.length === 0) {
  fail(".codebuddy/rules/ 下没有任何 .mdc 规则——规范无处可读。");
}

// 脚本稿与人工稿并存检查。
// 迁移器不会覆盖人工规则，脚本稿另存为 *.auto.mdc。
// 但如果两者都是 alwaysApply: true，内容会重复注入上下文——
// 而且人工稿通常质量更高（项目私有知识），脚本稿是通用初稿。
// 所以：常驻层出现 *.auto.* 时必须告警，让人做取舍。
const autoRules = rulesFiles.filter((f) => f.includes(".auto."));
if (autoRules.length) {
  const autoResident = autoRules.filter((f) => /alwaysApply:\s*true/.test(readText(rulePath(f))));
  if (autoResident.length) {
    warn(`.codebuddy/rules/ 存在常驻的脚本生成稿（${autoResident.join("、")}）——它与人工规则职责重复，且质量通常更低。请人工对比后删除脚本稿，或把它改成 alwaysApply: false。`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. kit 版本与远端 commit
// ═══════════════════════════════════════════════════════════════════════════
const entry = hasEntry ? readText(entryPath) : readText(agentsLegacy);
const kitCfg = projectCfg && typeof projectCfg.kit === "object" ? projectCfg.kit : null;
const kitRepo = (kitCfg && kitCfg.repo) || (entry.match(/SOP-KIT-REPO:\s*(\S+)/) || [])[1] || "";
const kitBranch = (kitCfg && kitCfg.branch) || "master";
const kitLocalVersion = (kitCfg && kitCfg.version) || (entry.match(/SOP-VERSION:\s*([\d.]+)/) || [])[1] || "";

if (kitLocalVersion && kitLocalVersion !== KIT_VERSION) {
  warn(`版本漂移：项目 SOP-VERSION=${kitLocalVersion}，kit 当前=${KIT_VERSION}。执行「更新 SOP」。`);
}
if (!kitRepo) {
  warn("未记录 kit 仓库地址（CODEBUDDY.md 的 SOP-KIT-REPO 或 sop.config.json 的 kit.repo）——无法判断是否为最新。");
}

// commit 收集：两处都要读，任一过期即告警（只看一处会漏报）
const commitSources = [];
if (kitCfg && typeof kitCfg.commit === "string" && kitCfg.commit) {
  commitSources.push({ from: "sop.config.json", commit: kitCfg.commit });
}
const entryCommit = (entry.match(/SOP-KIT-COMMIT:\s*([0-9a-f]{7,40})/i) || [])[1];
if (entryCommit) commitSources.push({ from: hasEntry ? "CODEBUDDY.md" : "AGENTS.md", commit: entryCommit });

const isSha = (s) => /^[0-9a-f]{7,40}$/i.test(String(s || ""));
const validCommits = commitSources.filter((c) => isSha(c.commit));
const invalidSources = commitSources.filter((c) => !isSha(c.commit));

if (commitSources.length === 0) {
  warn("未记录 kit commit——无法判断是否为最新；执行「更新 SOP」可补齐。");
} else if (invalidSources.length) {
  warn(`kit commit 记录无效（${invalidSources.map((c) => c.from).join("、")}）——应为 40 位 sha，"unknown" 无法用于比对。`);
}

// 远端检测（网络不可达时静默降级）
let remoteSha = null;
let remoteChecked = false;
const remoteEnabled = !(kitCfg && kitCfg.checkRemote === false);
if (remoteEnabled && kitRepo && validCommits.length) {
  const localShas = new Set(validCommits.map((c) => c.commit.toLowerCase()));
  let done = false;
  for (let attempt = 0; attempt < 2 && !done; attempt++) {
    try {
      const r = spawnGit(["-c", "http.version=HTTP/1.1", "ls-remote", kitRepo, kitBranch]);
      const sha = (r.stdout || "").trim().split(/\s+/)[0];
      if (sha && /^[0-9a-f]{7,40}$/i.test(sha)) { remoteSha = sha; remoteChecked = true; done = true; }
      else if (r.status === 0) { done = true; } // 分支不存在或无输出，不阻断
    } catch { /* 重试 */ }
  }
  if (remoteChecked && !localShas.has(remoteSha.toLowerCase())) {
    warn(`kit 远端有新版本：${kitRepo} ${kitBranch} 最新 ${remoteSha.slice(0, 7)}${kitLocalVersion ? `（本项目 v${kitLocalVersion}）` : ""}。执行「更新 SOP」。`);
  }
}

function spawnGit(gitArgs) {
  return spawnSync("git", gitArgs, { encoding: "utf8", timeout: 8000, windowsHide: true });
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. 占位符与 TODO 残留
// ═══════════════════════════════════════════════════════════════════════════
const placeholderRe = /\{\{[A-Z0-9_]+\}\}/g;
const scanTargets = [
  ...(hasEntry ? [entryPath] : []),
  ...(hasLegacyAgents && !hasEntry ? [agentsLegacy] : []),
  ...rulesFiles.map((f) => rulePath(f)),
];
for (const p of scanTargets) {
  const hits = readText(p).match(placeholderRe);
  if (hits) {
    fail(`${rel(p)} 仍有未填占位符：${[...new Set(hits)].slice(0, 5).join(", ")}——AI 生成的初稿必须全部替换为真实内容。`);
  }
}

// TODO 检测：需要否定语境豁免，否则规则文件里讲"要扫描 TODO"会自我误报
const todoWordRe = /\b(?:TODO|FIXME|TBD|XXX)\b|待定|待补充/g;
const NEGATION_RE = /禁止|不得|勿|避免|不允许|严禁|不要|不要留|有没有|有无|是否|不应|不该|不能/;
function hasTodoResidue(txt) {
  let inCodeBlock = false;
  for (const line of txt.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { inCodeBlock = !inCodeBlock; continue; }
    if (inCodeBlock) continue;
    if (/^\s*<!--/.test(line)) continue;
    const stripped = line
      .replace(/`[^`]*`/g, "")
      .replace(/"[^"\n]*"/g, "")
      .replace(/“[^”\n]*”/g, "")
      .replace(/「[^」\n]*」/g, "");
    for (const m of stripped.matchAll(todoWordRe)) {
      const before = stripped.slice(Math.max(0, m.index - 24), m.index);
      if (NEGATION_RE.test(before)) continue;
      const after = stripped.slice(m.index + m[0].length, m.index + m[0].length + 14);
      if (/^\s*[\/／|、]\s*(?:TODO|TBD|FIXME|XXX|待定|待补充)/.test(after)) continue;
      return line.trim().slice(0, 80);
    }
  }
  return null;
}
for (const p of scanTargets) {
  const hit = hasTodoResidue(readText(p));
  if (hit) warn(`${rel(p)} 含 TODO/TBD/待定——可能存在未完成的约定：「${hit}」`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. 体量预算
// ═══════════════════════════════════════════════════════════════════════════
const metrics = {};
if (!budgetsOff) {
  if (hasEntry) {
    const chars = entry.length;
    metrics.entryChars = chars;
    if (chars > BUDGETS.entryMaxChars) {
      warn(`CODEBUDDY.md 体量 ${chars} 字符 > 预算 ${BUDGETS.entryMaxChars}——入口只放指路，细节应在 .codebuddy/rules/。`);
    }
  }
  if (hasLegacyAgents && !hasEntry) {
    const chars = readText(agentsLegacy).length;
    metrics.agentsChars = chars;
    if (chars > BUDGETS.agentsMaxChars) {
      warn(`AGENTS.md 体量 ${chars} 字符 > 软基线 ${BUDGETS.agentsMaxChars}——迁移到 .codebuddy/rules/*.mdc 可大幅减少常驻上下文。`);
    }
    if (chars > BUDGETS.agentsHardMaxChars) {
      fail(`AGENTS.md 体量 ${chars} 字符 > 硬红线 ${BUDGETS.agentsHardMaxChars}——必须拆分。`);
    }
  }
  // 预算只管**常驻层**（alwaysApply: true）。
  // 按需加载的文件（alwaysApply: false）不进预算——它们的体量不影响上下文成本，
  // 用总量预算去卡它们只会产生无意义的告警，训练团队忽略告警。
  // 这正是 v4.x 的教训：air-chat 的 rules 曾达 49K，
  // 其中绝大部分是「按需查阅」的内容，被当成"超预算"报出来，最后被显式接受——
  // 接受了的告警就等于没有告警。
  let rulesTotal = 0;      // 仅常驻
  let residentChars = 0;
  let onDemandChars = 0;
  let maxRule = { file: "", chars: 0 };
  for (const f of rulesFiles) {
    const p = rulePath(f);
    const chars = readText(p).length;
    const t = readText(p);
    const isResident = /alwaysApply:\s*true/.test(t);
    if (isResident) {
      residentChars += chars;
      if (chars > BUDGETS.ruleMaxChars) {
        warn(`.codebuddy/rules/${f} 体量 ${chars} 字符 > 预算 ${BUDGETS.ruleMaxChars}——常驻规则必须短，把细节拆到 alwaysApply: false 的文件里。`);
      }
      if (chars > maxRule.chars) maxRule = { file: f, chars };
    } else {
      onDemandChars += chars;
    }
  }
  metrics.rulesChars = residentChars;
  metrics.rulesOnDemandChars = onDemandChars;
  metrics.maxRuleFile = maxRule.file;
  metrics.maxRuleChars = maxRule.chars;
  metrics.rulesFileCount = rulesFiles.length;
  if (residentChars > BUDGETS.rulesTotalMaxChars) {
    warn(`.codebuddy/rules/ 常驻部分合计 ${residentChars} 字符 > 预算 ${BUDGETS.rulesTotalMaxChars}——通用方法论应移到用户级 sop-work，不要写进项目。`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. 代码熵（与 scan-repo 同口径）
// ═══════════════════════════════════════════════════════════════════════════
const CODE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".vue", ".svelte"]);
const STYLE_EXT = new Set([".css", ".scss", ".sass", ".less"]);
const srcDirs = Array.isArray(projectCfg.srcDirs) && projectCfg.srcDirs.length ? projectCfg.srcDirs : ["src"];
const ignoreGlobs = Array.isArray(projectCfg.ignore)
  ? projectCfg.ignore
  : ["**/*.test.*", "**/*.spec.*", "**/dist/**", "**/build/**", "**/node_modules/**"];
const ignoreRes = ignoreGlobs.map(globToRegExp);
const isIgnored = (r) => ignoreRes.some((re) => re.test(r));

const allFiles = walk(cwd);
const codePaths = allFiles
  .filter((f) => CODE_EXT.has(extname(f)))
  .map((p) => ({ p, rel: rel(p) }))
  .filter(({ rel: r }) => srcDirs.some((d) => r === d || r.startsWith(d + "/")) && !isIgnored(r));
const stylePaths = allFiles
  .filter((f) => STYLE_EXT.has(extname(f)))
  .map((p) => ({ p, rel: rel(p) }))
  .filter(({ rel: r }) => srcDirs.some((d) => r === d || r.startsWith(d + "/")) && !isIgnored(r));

if (checks.hardcodedColor !== false) {
  if (codePaths.length === 0 && stylePaths.length === 0) {
    warn(`[代码熵] 已启用但未匹配到任何源文件（srcDirs=${srcDirs.join(", ")}）——请核对 sop.config.json，否则本项检查形同未启用。`);
  }
  const allowChecker = makeColorAllowChecker({
    paths: projectCfg.colorAllowPaths || [],
    values: projectCfg.colorAllowValues || [],
    legacy: projectCfg.colorAllowPatterns || [],
  });
  const debt = collectColorDebt(codePaths, stylePaths, (r, v) => isIgnored(r) || allowChecker(r, v), readText);
  const limit = Number.isFinite(projectCfg.maxWarningsPerCheck) ? projectCfg.maxWarningsPerCheck : 5;
  colorDebtNow = debt;

  // 色值告警是否抑制，取决于与基线的关系：
  //   在基线内 → 不报（存量不阻断）
  //   超过基线 → 报「新增 N 处」（新增即回归）
  // 基线在第 10 节统一处理（需要完整的告警顺序），这里只记录。
  metrics.colorTotal = debt.total;
  metrics.colorCode = debt.code.length;
  metrics.colorStyle = debt.style.length;
}

// console / any
if (checks.consoleLog !== false) {
  let n = 0;
  const re = /\bconsole\.(log|debug|info|warn)\s*\(/;
  for (const { p } of codePaths) {
    const t = readText(p);
    for (const line of t.split(/\r?\n/)) {
      const code = line.replace(/^\s*\/\/.*$/, "").replace(/\/\/.*$/, "");
      if (re.test(code)) n++;
    }
  }
  metrics.consoleCount = n;
  if (n) warn(`[代码熵] console 残留 ${n} 处——提交前用统一 logger 或移除。`);
}
if (checks.anyType !== false) {
  let n = 0;
  const re = /:\s*any\b|\bas\s+any\b|<any>|Array<any>/i;
  for (const { p } of codePaths) {
    const t = readText(p);
    for (const line of t.split(/\r?\n/)) {
      const code = line.replace(/^\s*\/\/.*$/, "").replace(/\/\/.*$/, "");
      if (re.test(code)) n++;
    }
  }
  metrics.anyCount = n;
  if (n) warn(`[代码熵] any 类型 ${n} 处——用具体类型或 unknown + 收窄替代。`);
}

// 超长文件
if (checks.maxFileLines !== false) {
  const maxLines = Number.isFinite(projectCfg.maxFileLines) ? projectCfg.maxFileLines : 300;
  const big = [];
  for (const { p, rel: r } of codePaths) {
    const lines = readText(p).split(/\r?\n/).length;
    if (lines > maxLines) big.push(`${r}(${lines}行)`);
  }
  metrics.oversizedCount = big.length;
  if (big.length) warn(`[代码熵] 超长文件 ${big.length} 个：${big.slice(0, 5).join("、")}——超过 ${maxLines} 行应拆分。`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. 强制层与 CI
// ═══════════════════════════════════════════════════════════════════════════
function findConfig(names, keyword) {
  for (const n of names) {
    const p = join(cwd, n);
    if (!existsSync(p)) continue;
    const t = readText(p);
    if (!keyword || keyword.test(t)) return n;
  }
  return null;
}
const eslintBoundary = findConfig(
  ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts",
   ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml"],
  /no-restricted-imports|import\/no-restricted-paths|boundaries/
);
const depCruiser = findConfig(
  [".dependency-cruiser.json", ".dependency-cruiser.js", ".dependency-cruiser.cjs",
   "dependency-cruiser.config.js", "dependency-cruiser.config.cjs", ".dependency-cruiser.mjs"]
);
const stylelint = findConfig(
  [".stylelintrc", ".stylelintrc.json", ".stylelintrc.js", ".stylelintrc.cjs",
   ".stylelintrc.yml", ".stylelintrc.yaml", "stylelint.config.js", "stylelint.config.cjs", "stylelint.config.mjs"]
);
metrics.enforcement = { eslintBoundary, depCruiser, stylelint };

const hasAnyEnforcement = !!(eslintBoundary || depCruiser || stylelint);
if (!hasAnyEnforcement && checks.requireEnforcement !== false) {
  warn("[强制层] 未检测到任何机器强制层（ESLint 边界 / dependency-cruiser / stylelint）——规则只靠人读，AI 写错不会被拦住。至少接入 ESLint 边界规则。");
}

// CI 接入
const ciFiles = [
  [".github/workflows", "GitHub Actions"], [".gitlab-ci.yml", "GitLab CI"],
  ["Jenkinsfile", "Jenkins"], ["azure-pipelines.yml", "Azure Pipelines"],
  [".circleci/config.yml", "CircleCI"], [".saga.drone.yml", "Drone"], [".drone.yml", "Drone"],
  ["bitbucket-pipelines.yml", "Bitbucket"],
].filter(([p]) => existsSync(join(cwd, p))).map(([p]) => p);

let ciHasCheck = false;
for (const cf of ciFiles) {
  const t = readText(join(cwd, cf));
  if (/sop-check|sop:check/.test(t)) ciHasCheck = true;
}
// package.json script 也算一种接入
const pkg = readJSON(join(cwd, "package.json"));
const pkgScripts = (pkg && pkg.scripts) || {};
const hasPkgScript = Object.keys(pkgScripts).some((k) => /sop/.test(k));
metrics.ciFiles = ciFiles;
metrics.ciHasSopCheck = ciHasCheck;
metrics.hasPkgSopScript = hasPkgScript;

if (ciFiles.length === 0) {
  warn("[CI] 未检测到任何 CI 配置——门禁不会被自动执行，检查只在你手动跑时才有意义。");
} else if (!ciHasCheck && !hasPkgScript) {
  warn(`[CI] 检测到 ${ciFiles.length} 个 CI 配置，但都没有接入 sop-check——存量债会无声上涨。`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. Stop hook 是否接入
// ═══════════════════════════════════════════════════════════════════════════
const settingsPath = join(cwd, ".codebuddy", "settings.json");
if (existsSync(settingsPath)) {
  const s = readJSON(settingsPath);
  const hasStopHook = !!(s && s.hooks && Array.isArray(s.hooks.Stop) && s.hooks.Stop.length);
  metrics.hasStopHook = hasStopHook;
  if (!hasStopHook && checks.requireHook !== false) {
    warn("[门禁接入] .codebuddy/settings.json 里没有 Stop hook——AI 宣布「完成」时不会过门禁。把 templates/settings.json.template 合进去。");
  }
} else if (checks.requireHook !== false) {
  warn("[门禁接入] 没有 .codebuddy/settings.json——门禁不会被自动触发。");
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. 验证技能
// ═══════════════════════════════════════════════════════════════════════════
const verifySkillsDir = join(cwd, ".codebuddy", "skills");
let hasVerifySkill = false;
if (existsSync(verifySkillsDir)) {
  hasVerifySkill = readdirSync(verifySkillsDir).some((d) => d.startsWith("verify-"));
}
metrics.hasVerifySkill = hasVerifySkill;
if (!hasVerifySkill && checks.requireVerify !== false) {
  warn("[验证能力] 没有 verify-* 验证技能——「编译通过」会被当成「功能可用」。没有验证手段时，至少要求每次交付贴出真实运行输出。");
}

// ── 10. 存量基线 ────────────────────────────────────────────────────────────
// 设计意图：**存量不阻断，新增才阻断**。
//
// 为什么需要它：v4.x 的教训——air-chat 的 rules 达 49K，门禁持续告警，
// 团队最终在 AGENTS.md 里写「sop-check 体量 WARN 属已知接受项」。
// 接受了的告警就等于没有告警，最后连真问题一起被忽略。
//
// 有了基线之后：
//   存量 133 处 → 不告警（基线内）
//   涨到 134 处 → 告警「比基线多 1 处」（新增即回归）
//   降到 120 处 → 自动收敛基线
//
// 基线只管**可量化的存量**（色值数量）。console/any/超长文件这些
// 在 --strict 下仍然告警——它们数量少、清理快，不值得为它们开豁免口子。
const baselinePath = join(cwd, ".sop", "baseline.json");
const baseline = readJSON(baselinePath);
const limit2 = Number.isFinite(projectCfg.maxWarningsPerCheck) ? projectCfg.maxWarningsPerCheck : 5;

if (baseline && Number.isFinite(baseline.totalColorCount)) {
  const current = colorDebtNow ? colorDebtNow.total : 0;
  const delta = current - baseline.totalColorCount;
  metrics.colorBaseline = baseline.totalColorCount;
  metrics.colorCurrent = current;
  metrics.colorDelta = delta;

  if (delta > 0) {
    // 超过基线 → 只报新增部分，存量不重复刷屏
    warn(`[存量债] 硬编码色值比基线多 ${delta} 处（基线 ${baseline.totalColorCount} → 当前 ${current}）——新增同类问题算回归，请改用 token。`);
    if (colorDebtNow) {
      const codeVals = [...new Set(colorDebtNow.code.map((h) => h.val))].slice(0, limit2);
      const styleVals = [...new Set(colorDebtNow.style.map((h) => h.val))].slice(0, limit2);
      if (codeVals.length) warn(`  ↳ 代码层 ${colorDebtNow.code.length} 处：${codeVals.join("、")}`);
      if (styleVals.length) warn(`  ↳ 样式层 ${colorDebtNow.style.length} 处：${styleVals.join("、")}`);
    }
  } else {
    // 在基线内（含下降）→ 不报色值告警。
    // 这就是「存量不阻断、只挡新增」的实现点。
    // 存量下降时收敛基线——数字只会变小，不会被"接受"后固化。
    if (delta < 0 && REFRESH) {
      try {
        const dir = join(cwd, ".sop");
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        writeFileSync(baselinePath, JSON.stringify({ ...baseline, totalColorCount: current, refreshedAt: new Date().toISOString() }, null, 2), "utf8");
      } catch (e) {
        warn(`无法更新基线：${e.message}`);
      }
    }
  }
} else {
  // 没有基线 → 照常报色值，并提示建立基线
  if (colorDebtNow) {
    const codeVals = [...new Set(colorDebtNow.code.map((h) => h.val))].slice(0, limit2);
    const styleVals = [...new Set(colorDebtNow.style.map((h) => h.val))].slice(0, limit2);
    if (colorDebtNow.code.length) warn(`[代码熵] 硬编码颜色字面量 ${colorDebtNow.code.length} 处：${codeVals.join("、")}——改用设计 token；同一色值出现 ≥2 次必须提升为 token。`);
    if (colorDebtNow.style.length) warn(`[样式层] 硬编码颜色 ${colorDebtNow.style.length} 处：${styleVals.join("、")}——样式文件里不要写死颜色，改用 var(--token)。`);
  }
  if (checks.requireBaseline !== false) {
    warn("[存量债] 没有基线文件（.sop/baseline.json）——无法区分「存量」与「新增」。跑 `node scripts/sop-check.mjs --refresh` 建立基线，之后只报新增。");
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. 刷新基线
// ═══════════════════════════════════════════════════════════════════════════
if (REFRESH) {
  const allowChecker = makeColorAllowChecker({
    paths: projectCfg.colorAllowPaths || [],
    values: projectCfg.colorAllowValues || [],
    legacy: projectCfg.colorAllowPatterns || [],
  });
  const debt = colorDebtNow || collectColorDebt(codePaths, stylePaths, (r, v) => isIgnored(r) || allowChecker(r, v), readText);
  const b = {
    totalColorCount: debt.total,
    styleColorCount: debt.style.length,
    codeColorCount: debt.code.length,
    refreshedAt: new Date().toISOString(),
  };
  const dir = join(cwd, ".sop");
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "baseline.json"), JSON.stringify(b, null, 2), "utf8");
    // 只清掉"色值"相关告警，其余（console/any/强制层）不该被 refresh 掩盖
    const kept = warns.filter((w) => !/硬编码色/.test(w) && !/色值比基线/.test(w));
    const cleared = warns.length - kept.length;
    warns.length = 0;
    warns.push(...kept);
    console.log(`✔ 已刷新存量基线：色值 ${b.totalColorCount}（样式 ${b.styleColorCount} / 代码 ${b.codeColorCount}）${cleared ? `，抑制 ${cleared} 条色值告警` : ""}`);
  } catch (e) {
    fail(`无法写入基线文件：${e.message}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 输出
// ═══════════════════════════════════════════════════════════════════════════
const ok = fails.length === 0 && (!STRICT || warns.length === 0);
const report = {
  ok,
  kitVersion: KIT_VERSION,
  scriptVersion: SCRIPT_VERSION,
  strict: STRICT,
  metrics,
  budgets: BUDGETS,
  kit: {
    repo: kitRepo,
    branch: kitBranch,
    localCommits: validCommits,
    remoteSha,
    remoteChecked,
  },
  fails,
  warns,
};

if (JSON_OUT) {
  process.stdout.write(JSON.stringify(report, null, 2));
} else {
  const L = [];
  L.push(`SOP 门禁 v${SCRIPT_VERSION}  ·  ${ok ? "✔ 通过" : "✘ 未通过"}${STRICT ? "（strict）" : ""}`);
  L.push("");
  if (fails.length) {
    L.push("── FAIL（必须修） ──");
    for (const f of fails) L.push(`  ✘ ${f}`);
    L.push("");
  }
  if (warns.length) {
    L.push("── WARN（建议修） ──");
    for (const w of warns) L.push(`  ⚠ ${w}`);
    L.push("");
  }
  if (!fails.length && !warns.length) L.push("  一切正常。");
  L.push("");
  L.push(`指标：${Object.entries(metrics).map(([k, v]) => `${k}=${v}`).join("  ")}`);
  console.log(L.join("\n"));
}

process.exit(ok ? 0 : 1);
