#!/usr/bin/env node
// ==============================================================================
// sop-check.mjs — SOP 门禁（v5.1）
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
//   node scripts/sop-check.mjs            # 人看 / CI 用（FAIL 阻断，WARN 不阻断）
//   node scripts/sop-check.mjs --strict   # 连 WARN 也失败（存量清干净后再用）
//   node scripts/sop-check.mjs --json     # 机器读
//   node scripts/sop-check.mjs --refresh  # 刷新存量基线到当前值
//
// 为什么 CI 默认用「非 strict」：
//   v5 的分层是「存量不阻断，新增才阻断」——新增已经判 FAIL，
//   所以 CI 用默认模式就能拦住回归，不需要 --strict。
//   而 --strict 会把「能力缺失」类（强制层未接入、验证技能缺失）
//   也变成阻断——这些是「还没搭建」的一次性工作，
//   在团队动手之前就红屏，只会逼他们关掉检查。回到 v4「没人跑检查」。
//   存量清干净、能力补齐之后，再用 --strict 把标准收紧。
// ==============================================================================

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "fs";
import { join, relative, extname } from "path";
import { spawnSync } from "child_process";
import { collectColorDebt, makeColorAllowChecker, globToRegExp, parseDebtNumbers, updateDebtNumbers, CI_CANDIDATES, expandCiFiles, detectGateInvocation } from "./lib/scan-lib.mjs";

const KIT_VERSION = "5.1";
const SCRIPT_VERSION = "5.1";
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

// 判断某个路径是否被 git 忽略。
//
// 用 `git check-ignore` 而不是自己解析 .gitignore——
// git 的忽略来源有很多层（.gitignore 多级、.git/info/exclude、全局 core.excludesFile），
// 手写解析必然漏判，而漏判的后果正是这个检查要防止的问题（基线没入库 → CI 永远红）。
//
// 非 git 仓库 / 没装 git → 返回 false（不因缺少 git 而误报）。
function isGitIgnored(p) {
  try {
    const r = spawnSync("git", ["check-ignore", "-q", p], { cwd, stdio: "ignore" });
    // exit 0 = 被忽略；exit 1 = 未被忽略；其他 = 无法判定
    return r.status === 0;
  } catch {
    return false;
  }
}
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

// 「能力缺失」类告警的级别。
//
// 这类项（强制层未接入、验证技能缺失、CI 未接入、hook 未接入）
// 性质是「还没搭建」，不是「代码里的坏东西」。它们和存量债不同：
//   存量债 → 有基线豁免，永远不阻断；
//   能力缺失 → 一次性搭建，搭建完就没了。
//
// 所以默认 WARN（别让团队在动手之前就被红屏挡住），
// 但可以通过 sop.config.json 的 checks.enforceAsFail 升级为 FAIL——
// 适合「已经搭好了，现在要卡住」的阶段。
const enforceAsFail = checks.enforceAsFail === true;
const capabilityIssue = (m) => { if (enforceAsFail) fail(m); else warn(m); };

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
// 且项目常按自己的习惯命名目录（my-baseline / <项目名>-baseline 等），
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
// gen-rules 现在一律把 auto 稿降级为 alwaysApply: false——
// 但旧项目/手工编辑可能留下常驻的 auto 稿。
// 常驻的 auto 稿 = 同一职责的两份内容一起进上下文，
// 而人工稿质量更高（项目私有知识）、脚本稿只是通用初稿。
// 这不是「值得提醒」的小瑕疵，而是直接违背 v5 减负目标的状态 → 判 FAIL。
const autoRules = rulesFiles.filter((f) => f.includes(".auto."));
if (autoRules.length) {
  const autoResident = autoRules.filter((f) => /alwaysApply:\s*true/.test(readText(rulePath(f))));
  if (autoResident.length) {
    fail(`.codebuddy/rules/ 存在常驻的脚本生成稿（${autoResident.join("、")}）——它与人工规则职责重复且质量更低，等于把省下的上下文又还回去。改成 alwaysApply: false，或人工对比后删除脚本稿。`);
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
      if (/^\s*[/／|、]\s*(?:TODO|TBD|FIXME|XXX|待定|待补充)/.test(after)) continue;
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
  // 这正是 v4.x 的教训：某项目的 rules 曾达 49K，
  // 其中绝大部分是「按需查阅」的内容，被当成"超预算"报出来，最后被显式接受——
  // 接受了的告警就等于没有告警。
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

// ── 扫描范围守卫 ────────────────────────────────────────────────────────────
//
// 「一个文件都没扫到」与「扫到了但没有违规」产生的数字**都是 0**，
// 但它们是两件完全不同的事。不加守卫的后果（隔离探针实测）：
//
//   srcDirs 配错一次（src → app）→ console/any 实测 0
//   → 0 低于基线 → 基线**自动收敛**到 0
//   → 第五轮新增的账本同步把它写进 debt.mdc：「console.*：0 处」
//   → 基线与账本同时被清零，只有手动 --refresh 才能恢复。
//
// 这正是本 kit 反复警告的形态：检查看起来在跑，实际什么都没扫。
// 而且比「静默漏报」更糟——它会把已经清出来的存量契约主动销毁。
//
// 因此：依赖文件集合为空的指标一律视为**不可测**（current = null），
// 与「该项检查未启用」同等对待——基线不比较、不收敛、不写进账本。
const noCodeFiles = codePaths.length === 0;
const noStyleFiles = stylePaths.length === 0;
const noSourceFiles = noCodeFiles && noStyleFiles;
metrics.scanSrcDirs = srcDirs;
metrics.scanCodeFiles = codePaths.length;
metrics.scanStyleFiles = stylePaths.length;
metrics.scanEmpty = noSourceFiles;

if (noSourceFiles) {
  warn(
    `[代码熵] 未匹配到任何源文件（srcDirs=${srcDirs.join(", ")}）——` +
    "所有存量指标均**不可测**，本轮不会比较也不会收敛基线。" +
    "请核对 sop.config.json 的 srcDirs / ignore，否则这些检查形同未启用。"
  );
} else if (noCodeFiles) {
  // 有样式文件但没有代码文件：色值仍可测（样式层），但 console/any/超长文件不可测。
  warn(
    `[代码熵] 未匹配到任何代码文件（srcDirs=${srcDirs.join(", ")}）——` +
    "console / any / 超长文件三项**不可测**，本轮不会比较也不会收敛其基线。"
  );
}

// 「可测」是所有存量指标的统一口径——账本校验、基线对比、refresh 三处共用。
// 不可测一律返回 null，与「检查未启用」同等对待。
//
// 为什么必须集中定义：三处各判一次必然分叉，而分叉的后果是
// 「账本判它不可测（跳过）、基线判它是 0（收敛）」——正是本缺陷本身。
const colorMeasurable = () => !noSourceFiles;
const codeMeasurable = () => !noCodeFiles;

if (checks.hardcodedColor !== false) {
  const allowChecker = makeColorAllowChecker({
    paths: projectCfg.colorAllowPaths || [],
    values: projectCfg.colorAllowValues || [],
    legacy: projectCfg.colorAllowPatterns || [],
  });
  const debt = collectColorDebt(codePaths, stylePaths, (r, v) => isIgnored(r) || allowChecker(r, v), readText);
  colorDebtNow = debt;

  // 色值告警是否抑制，取决于与基线的关系：
  //   在基线内 → 不报（存量不阻断）
  //   超过基线 → 报「新增 N 处」（新增即回归）
  // 基线在第 10 节统一处理（需要完整的告警顺序），这里只记录。
  metrics.colorTotal = debt.total;
  metrics.colorCode = debt.code.length;
  metrics.colorStyle = debt.style.length;
}

// console / any / 超长文件
//
// 这三项与色值一样，都是**可量化的存量**。
// 关键判断：它们必须和色值走同一套基线机制。
//
// 曾经的假设是「数量少、清理快，不值得开豁免口子」——
// 但在一个中大型 React 项目上实测 console 84 处、any 49 处，一点都不少，
// 而且 any 的清理需要逐处改类型，远不是「清理快」。
// 于是 --strict 下这些存量全部阻断 → CI 永远红 →
// 团队只能关掉检查 → 回到 v4「检查形同虚设」。
//
// 这违背了门禁自己的第一原则：
//   「存量债一律 WARN：存量债阻断会让 agent 永远卡住，
//     最终团队关掉检查，那是回到没人跑检查的状态，比有检查但吵更糟。」
//
// 所以：基线制必须覆盖全部可量化存量。
// 这里的 warn 全部延后到第 10 节（基线对比），此处只记录数值。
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
}

// 超长文件
let oversizedList = [];
if (checks.maxFileLines !== false) {
  const maxLines = Number.isFinite(projectCfg.maxFileLines) ? projectCfg.maxFileLines : 300;
  const big = [];
  for (const { p, rel: r } of codePaths) {
    const lines = readText(p).split(/\r?\n/).length;
    if (lines > maxLines) big.push(`${r}(${lines}行)`);
  }
  oversizedList = big;
  metrics.oversizedCount = big.length;
}

// ═══════════════════════════════════════════════════════════════════════════
// 6.5 debt.mdc 与实际存量的一致性
// ═══════════════════════════════════════════════════════════════════════════
//
// 为什么这道检查必须存在：
//   debt.mdc 是「给人看的存量账本」，.sop/baseline.json 是「机器判回归用的基线」。
//   两者是同一份现实的两处投影，必须始终一致。
//
//   v5.0 的缺陷：gen-rules 从 scan.json 渲染 debt.mdc（一次性快照），
//   sop-check --refresh 只更新 baseline.json，从不回头改 debt.mdc。
//   于是代码改了、基线自动收敛了，账本却永远停在生成那一刻——
//   实测账本写 87 处 console，门禁实测 84 处，差 3 处。
//
//   为什么这必须判 FAIL 而不是 WARN：
//   一个会骗人的账本比没有账本更糟。人和 AI 都会拿它当判断依据
//   （"还剩 87 处，清理压力不大"）——而它其实已经不准了。
//   静默腐化的文档，等于把「已修好的」和「没修的」混为一谈。
//   这与门禁对「新增即回归」用 FAIL 是同一个道理：文档说的和事实不符，
//   就是不能交付的状态。
//
//   判定分两个方向，语义完全不同：
//     账本 > 实际 → 账本比现实悲观（存量被清了，账本没更新）→ FAIL，
//                    因为账本会让人误以为还欠着债，白花清理成本。
//     账本 < 实际 → 账本比现实乐观（新增了债，账本没更新）→ FAIL，
//                    这正是 v4 的老毛病：账面好看，实际在烂。
//   两者都要 FAIL，但提示语不同——修复动作都是「跑 --refresh 重新生成账本」。
//
//   找不到 debt.mdc 时跳过：不是所有项目都有账本（v4 项目、老项目），
//   缺文件不等于账本说谎。
//
// 为什么做成函数而不是一段直落的代码：
//   自动收敛会同步账本（第 10 节），同步之后**必须重新评估**。
//   沿用同步之前算出的结论 = 报一条已经不成立的 FAIL；
//   而无条件把它删掉（--refresh 的旧做法）更糟——会连带掩盖
//   「与本次同步无关的真实账本错误」（比如某个数字被人工改坏）。
//   重新评估是唯一诚实的做法：同步解决掉的自然消失，没解决的继续报。
const DEBT_DOC_LABELS = {
  styleColorCount: "样式层色值",
  codeColorCount: "代码层色值",
  totalColorCount: "色值合计",
  consoleCount: "console 残留",
  anyCount: "any 类型",
};

function evalDebtDoc() {
  const debtDoc = rulesFiles.find((f) => /(^|\/)debt\.mdc$/.test(f));
  if (!debtDoc) return null;
  const docPath = rulePath(debtDoc);
  const docNums = parseDebtNumbers(readText(docPath));

  // 只校验「文档里确实写了数字」的项。
  // 文档没写某个数字（比如项目关了 any 检查）→ 无从校验，跳过。
  // 不可测（扫描范围为空）同样跳过：拿一个「什么都没扫到」的 0 去判账本不一致，
  // 会把真实账本判成「比现实乐观」，逼人去 --refresh——而 refresh 写下的正是那个 0。
  const actual = {
    styleColorCount: colorDebtNow && colorMeasurable() ? colorDebtNow.style.length : null,
    codeColorCount: colorDebtNow && colorMeasurable() ? colorDebtNow.code.length : null,
    totalColorCount: colorDebtNow && colorMeasurable() ? colorDebtNow.total : null,
    consoleCount: checks.consoleLog !== false && codeMeasurable() ? metrics.consoleCount : null,
    anyCount: checks.anyType !== false && codeMeasurable() ? metrics.anyCount : null,
  };

  const stale = [];
  const missing = [];
  for (const k of Object.keys(DEBT_DOC_LABELS)) {
    const docV = docNums[k];
    const actV = actual[k];
    if (docV === null || actV === null) continue;   // 文档没写 或 该项未启用
    if (docV !== actV) stale.push({ k, label: DEBT_DOC_LABELS[k], doc: docV, act: actV });
    if (actV > 0 && docV === 0) missing.push(DEBT_DOC_LABELS[k]);
  }

  const messages = [];
  if (stale.length) {
    const detail = stale.map((s) => `${s.label} 账本 ${s.doc} → 实际 ${s.act}`).join("；");
    const optimistic = stale.some((s) => s.doc < s.act);
    messages.push(
      `[存量债账本] ${debtDoc} 里的数字与实际不符：${detail}。` +
      (optimistic
        ? "账本比现实乐观——这正是 v4 的老毛病（账面好看，实际在烂）。"
        : "账本比现实悲观——会让人误以为还欠着债，白花清理成本。") +
      " 跑 `node scripts/sop-check.mjs --refresh` 重新生成账本。"
    );
  }
  if (missing.length) {
    messages.push(
      `[存量债账本] ${debtDoc} 未记录实际存在的${missing.join("、")}——账本漏项比数字错更危险（读者会以为这块是干净的）。` +
      " 跑 `node scripts/sop-check.mjs --refresh` 重新生成账本。"
    );
  }

  return {
    file: debtDoc,
    messages,
    checked: Object.keys(DEBT_DOC_LABELS).filter((k) => docNums[k] !== null && actual[k] !== null).length,
    staleCount: stale.length,
  };
}

// 关闭账本检查 = 不校验，也**不碰**账本文件（收敛同步同样跳过）——
// 用户显式关掉的检查，脚本不该背着他改文件。
const debtDocOn = checks.debtDocConsistency !== false;
if (debtDocOn) {
  const first = evalDebtDoc();
  if (first) {
    metrics.debtDocChecked = first.checked;
    metrics.debtDocStale = first.staleCount;
    fails.push(...first.messages);
  }
}

// 同步账本——--refresh 与自动收敛共用一条路径。
// 两处各写一套必然分叉，而分叉的后果正是这个缺陷本身：
// 一条路径同步了、另一条没有，于是账本永远停在旧值。
function syncDebtDoc(values, opts) {
  const debtDoc = rulesFiles.find((f) => /(^|\/)debt\.mdc$/.test(f));
  if (!debtDoc) return { updated: false, file: null };
  const docPath = rulePath(debtDoc);
  try {
    const before = readText(docPath);
    const after = updateDebtNumbers(before, values, opts);
    if (after === before) return { updated: false, file: debtDoc };
    writeFileSync(docPath, after, "utf8");
    return { updated: true, file: debtDoc };
  } catch (e) {
    fail(`无法同步存量债账本 ${debtDoc}：${e.message}`);
    return { updated: false, file: debtDoc, error: e };
  }
}

// 同步之后重新评估：把先前推入的账本 FAIL 换成基于新账本的结论。
function reevalDebtDoc() {
  if (!debtDocOn) return;
  const fresh = evalDebtDoc();
  if (!fresh) return;
  for (let i = fails.length - 1; i >= 0; i--) {
    if (/^\[存量债账本\]/.test(fails[i])) fails.splice(i, 1);
  }
  fails.push(...fresh.messages);
  metrics.debtDocChecked = fresh.checked;
  metrics.debtDocStale = fresh.staleCount;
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
  capabilityIssue("[强制层] 未检测到任何机器强制层（ESLint 边界 / dependency-cruiser / stylelint）——规则只靠人读，AI 写错不会被拦住。至少接入 ESLint 边界规则。");
}

// CI 接入
//
// 判定口径与 scan-repo 共用 scan-lib 的同一套函数——两处各写一套必然分叉，
// 而分叉的代价是：账本说「已接入」、门禁说「没接入」，用户不知道该信谁。
//
// 旧实现有两个方向相反的错：
//   · 假阴性：.github/workflows 是**目录**，被当文件读，readFileSync 抛 EISDIR
//     被 catch 成空串 → workflow 真的跑了门禁，也判为未接入。
//   · 假阳性：package.json 里有 sop* 脚本就算「已接入」，告警被抑制
//     → CI 从不跑门禁，检查看起来接入了、实际没跑。
//     这正是本 kit 反复警告的那类问题，不能自己犯。
const ciFiles = expandCiFiles(CI_CANDIDATES, {
  exists: (p) => existsSync(join(cwd, p)),
  listDir: (p) => readdirSync(join(cwd, p)),
}).map((f) => ({ ...f, text: readText(join(cwd, f.path)) }));

const pkg = readJSON(join(cwd, "package.json"));
const pkgScripts = (pkg && pkg.scripts) || {};
const ciInfo = detectGateInvocation(ciFiles, pkgScripts);

metrics.ciFiles = ciFiles.map((f) => f.path);
metrics.ciDetected = [...new Set(ciFiles.map((f) => f.name))];
metrics.ciHasSopCheck = ciInfo.invoked;
metrics.ciInvokeVia = ciInfo.via;
metrics.ciInvokeHow = ciInfo.how;
metrics.hasPkgSopScript = ciInfo.gateScriptKeys.length > 0;
metrics.pkgGateScripts = ciInfo.gateScriptKeys;

// 「提供了命令」不参与判定：它只是让人能手动跑，不等于有人自动跑。
const providedButUncalled = ciInfo.gateScriptKeys.length
  ? `package.json 里有 ${ciInfo.gateScriptKeys.map((k) => `"${k}"`).join("、")} 脚本，但 CI 从未调用它——定义了命令 ≠ 有人执行。`
  : "";

if (ciFiles.length === 0) {
  capabilityIssue(`[CI] 未检测到任何 CI 配置——门禁不会被自动执行，检查只在你手动跑时才有意义。${providedButUncalled}`);
} else if (!ciInfo.invoked) {
  capabilityIssue(`[CI] 检测到 ${ciFiles.length} 个 CI 配置（${metrics.ciDetected.join("、")}），但都没有调用门禁——存量债会无声上涨。${providedButUncalled}`);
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
    capabilityIssue("[门禁接入] .codebuddy/settings.json 里没有 Stop hook——AI 宣布「完成」时不会过门禁。把 templates/settings.json.template 合进去。");
  }
} else if (checks.requireHook !== false) {
  capabilityIssue("[门禁接入] 没有 .codebuddy/settings.json——门禁不会被自动触发。");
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
  capabilityIssue("[验证能力] 没有 verify-* 验证技能——「编译通过」会被当成「功能可用」。没有验证手段时，至少要求每次交付贴出真实运行输出。");
}

// ── 10. 存量基线 ────────────────────────────────────────────────────────────
// 设计意图：**存量不阻断，新增才阻断**。
//
// 为什么需要它：v4.x 的教训——某项目的 rules 达 49K，门禁持续告警，
// 团队最终在 AGENTS.md 里写「sop-check 体量 WARN 属已知接受项」。
// 接受了的告警就等于没有告警，最后连真问题一起被忽略。
//
// 有了基线之后：
//   存量 133 处 → 不告警（基线内）
//   涨到 134 处 → 告警「比基线多 1 处」（新增即回归）
//   降到 120 处 → 自动收敛基线
//
// 基线覆盖**全部可量化存量**：色值 / console / any / 超长文件。
//
// 为什么必须全覆盖（而不是只管色值）：
//   曾经的假设是「console/any 数量少、清理快，不值得开豁免口子」——
//   但在一个中大型 React 项目上实测 console 84 处、any 49 处，一点都不少，
//   而且 any 的清理要逐处改类型，远不是「清理快」。
//   结果 --strict 下这些存量全部阻断 → CI 永远红 →
//   团队只能关掉检查 → 回到 v4「检查形同虚设」。
//   这违背门禁自己的第一原则：
//     「存量债一律 WARN：存量债阻断会让 agent 永远卡住，
//       最终团队关掉检查，那是回到没人跑检查的状态，比有检查但吵更糟。」
//
// 不进基线的项：强制层缺失、验证能力缺失、CI 未接入——
//   这些不是「存量数字」，是「还没做」，无法用数字豁免。
const baselinePath = join(cwd, ".sop", "baseline.json");
const baseline = readJSON(baselinePath);
const limit2 = Number.isFinite(projectCfg.maxWarningsPerCheck) ? projectCfg.maxWarningsPerCheck : 5;

// 基线入库检查——必须独立于「基线是否存在」来判断。
//
// 为什么不能只在「基线缺失」分支里检查：
// 本地有基线、但被 .gitignore 忽略了 → 本地门禁一切正常，
// 但 CI 全新检出没有基线 → 存量全裸报 → --strict 永远红。
// 这个缺陷在本地完全看不见，只有把它独立出来才能发现。
//
// 判据用 `git check-ignore`（覆盖多级 .gitignore、.git/info/exclude、
// 全局 core.excludesFile），不自己解析 .gitignore——漏判的后果正是这里要防的。
const baselineIgnored = isGitIgnored(baselinePath);
if (baselineIgnored) {
  fail("[存量债] .sop/baseline.json 被 .gitignore 忽略了——基线是团队共享的存量契约，不是本地缓存。它不入库，CI 全新检出就拿不到基线，所有存量裸报（实测 133 处色值 + 84 处 console + 49 处 any），--strict 永远红，团队最终只能关掉检查。请在 .gitignore 里排除该文件（.sop/scan.json 可以继续忽略）。");
  metrics.baselineIgnored = true;
}

// ── 基线指标表 ──────────────────────────────────────────────────────────────
// 每个可量化存量一项。key = 基线文件里的字段名，value = 当前值与提示语。
// 统一在这里定义，保证「建立基线 / 对比 / 收敛」三处口径完全一致。
function buildMetrics() {
  return [
    {
      key: "totalColorCount",
      label: "硬编码色值",
      unit: "处",
      current: colorDebtNow && colorMeasurable() ? colorDebtNow.total : null,
      hint: "改用设计 token；同一色值出现 ≥2 次必须提升为 token。",
      detail: () => {
        if (!colorDebtNow) return [];
        const out = [];
        const codeVals = [...new Set(colorDebtNow.code.map((h) => h.val))].slice(0, limit2);
        const styleVals = [...new Set(colorDebtNow.style.map((h) => h.val))].slice(0, limit2);
        if (codeVals.length) out.push(`代码层 ${colorDebtNow.code.length} 处：${codeVals.join("、")}`);
        if (styleVals.length) out.push(`样式层 ${colorDebtNow.style.length} 处：${styleVals.join("、")}`);
        return out;
      },
    },
    {
      key: "consoleCount",
      label: "console 残留",
      unit: "处",
      current: checks.consoleLog !== false && codeMeasurable() ? metrics.consoleCount : null,
      hint: "提交前用统一 logger 或移除。",
      detail: () => [],
    },
    {
      key: "anyCount",
      label: "any 类型",
      unit: "处",
      current: checks.anyType !== false && codeMeasurable() ? metrics.anyCount : null,
      hint: "用具体类型或 unknown + 收窄替代。",
      detail: () => [],
    },
    {
      key: "oversizedCount",
      label: "超长文件",
      unit: "个",
      current: checks.maxFileLines !== false && codeMeasurable() ? metrics.oversizedCount : null,
      hint: "超过行数上限应拆分。",
      detail: () => oversizedList.slice(0, limit2).map((x) => `  ↳ ${x}`),
    },
  ];
}
const baseMetrics = buildMetrics();

// 旧基线兼容：只有 totalColorCount 的老格式也能用，
// 其余指标按「无基线」处理（首次跑会提示建立，不算回归）。
function readBaselineValue(key) {
  const v = baseline ? baseline[key] : undefined;
  return Number.isFinite(v) ? v : null;
}

// ── 无基线分支 ──────────────────────────────────────────────────────────────
const hasBaseline = !!baseline && baseMetrics.some((m) => readBaselineValue(m.key) !== null);

if (!hasBaseline) {
  // 没有基线 → 照常报出所有可量化存量，并提示建立基线。
  if (colorDebtNow) {
    const codeVals = [...new Set(colorDebtNow.code.map((h) => h.val))].slice(0, limit2);
    const styleVals = [...new Set(colorDebtNow.style.map((h) => h.val))].slice(0, limit2);
    if (colorDebtNow.code.length) warn(`[代码熵] 硬编码颜色字面量 ${colorDebtNow.code.length} 处：${codeVals.join("、")}——改用设计 token；同一色值出现 ≥2 次必须提升为 token。`);
    if (colorDebtNow.style.length) warn(`[样式层] 硬编码颜色 ${colorDebtNow.style.length} 处：${styleVals.join("、")}——样式文件里不要写死颜色，改用 var(--token)。`);
  }
  if (checks.consoleLog !== false && metrics.consoleCount) {
    warn(`[代码熵] console 残留 ${metrics.consoleCount} 处——提交前用统一 logger 或移除。`);
  }
  if (checks.anyType !== false && metrics.anyCount) {
    warn(`[代码熵] any 类型 ${metrics.anyCount} 处——用具体类型或 unknown + 收窄替代。`);
  }
  if (checks.maxFileLines !== false && oversizedList.length) {
    warn(`[代码熵] 超长文件 ${oversizedList.length} 个：${oversizedList.slice(0, 5).join("、")}——超过行数上限应拆分。`);
  }
  if (checks.requireBaseline !== false && !baselineIgnored) {
    warn("[存量债] 没有基线文件（.sop/baseline.json）——无法区分「存量」与「新增」。跑 `node scripts/sop-check.mjs --refresh` 建立基线，之后只报新增。");
  }
} else {
  // ── 有基线 → 逐项对比 ────────────────────────────────────────────────────
  // 规则（每项独立）：
  //   current > baseline → 报「比基线多 N 处」（新增即回归）
  //   current < baseline → 自动收敛基线到 current
  //   current = baseline → 静默（存量不阻断）
  //   current 为 null（该项检查未启用）→ 不动基线
  const next = { ...baseline };
  let converged = false;
  const newItems = [];
  const adoptedItems = [];

  for (const m of baseMetrics) {
    const b = readBaselineValue(m.key);
    const cur = m.current;
    // 该项检查未启用 → 保持基线原值，不比较也不收敛。
    if (cur === null) {
      if (b !== null) next[m.key] = b;
      continue;
    }
    if (b === null) {
      // 基线里没有这一项 —— 两种情况：
      //   1. 旧格式基线（v5.0 早期只有色值字段），本次首次纳入该指标；
      //   2. 该指标是新增的。
      // 都不能当成「新增回归」报出来——那会让升级当天 CI 直接红。
      // 正确做法：把当前值记为基线（存量豁免），并提示一次。
      next[m.key] = cur;
      metrics[`${m.key}Baseline`] = cur;
      metrics[`${m.key}Current`] = cur;
      metrics[`${m.key}Delta`] = 0;
      metrics[`${m.key}Adopted`] = true;
      adoptedItems.push(m.label);
      continue;
    }
    const delta = cur - b;
    metrics[`${m.key}Baseline`] = b;
    metrics[`${m.key}Current`] = cur;
    metrics[`${m.key}Delta`] = delta;

    if (delta > 0) {
      // 超过基线 → **FAIL**，不是 WARN。
      //
      // 为什么新增必须阻断：
      //   README 承诺「只挡新增，不挡存量」。若新增只是 WARN，
      //   它就会被接受——这正是 v4 的病根（「WARN 属已知接受项」）。
      //   基线机制的全部意义就是让「新增」可精确识别并拦住；
      //   只 WARN 的话，基线就只是个数字装饰品。
      //
      //   存量不阻断 ≠ 新增不阻断。前者靠基线豁免，后者靠 FAIL 拦住。
      fail(`[存量债] ${m.label}比基线多 ${delta} ${m.unit}（基线 ${b} → 当前 ${cur}）——新增同类问题算回归，必须改掉：${m.hint}`);
      for (const d of m.detail()) fail(d);
      newItems.push(`${m.label} +${delta}`);
      // 基线**不上调**。上调 = 把新增当作存量接受掉 =
      // v4「告警被接受 → 等于没告警」的病根。
      // 想下调基线以容纳新增，必须显式 --refresh（人工确认过）。
    } else if (delta < 0) {
      // 存量下降 → 自动收敛基线（单向棘轮）。
      //
      // 为什么必须自动：不自动的话，团队清理了 13 处后基线仍卡在旧数字，
      // 于是再写 13 处门禁依然不报——清理成果被抵消，
      // 基线变成只能涨不能落的死数字。
      //
      // 为什么只降不升：自动上调 = 自动接受新增 = 门禁自我解除武装。
      next[m.key] = cur;
      converged = true;
      metrics[`${m.key}Converged`] = true;
    }
    // delta === 0 → 静默（这就是「存量不阻断」）。
  }

  // 色值的两个分项必须同步——只改 total 会让基线内部自相矛盾
  //（total 降了但分项没降），下次对比拿分项算出来的数和 total 对不上。
  if (colorDebtNow && readBaselineValue("totalColorCount") !== null) {
    const bTotal = readBaselineValue("totalColorCount");
    if (metrics.totalColorCountDelta < 0) {
      next.styleColorCount = colorDebtNow.style.length;
      next.codeColorCount = colorDebtNow.code.length;
    } else if (bTotal !== colorDebtNow.total) {
      next.styleColorCount = colorDebtNow.style.length;
      next.codeColorCount = colorDebtNow.code.length;
    }
  }

  if (converged || adoptedItems.length) {
    try {
      const dir = join(cwd, ".sop");
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      next.refreshedAt = new Date().toISOString();
      writeFileSync(baselinePath, JSON.stringify(next, null, 2), "utf8");
      if (converged) metrics.baselineConverged = true;
      if (adoptedItems.length) {
        metrics.baselineAdopted = adoptedItems;
        // 说明为什么要提示：新增的指标被记为存量，是一次「默认接受」。
        // 用户该知道基线里多了什么、以及这些存量是可以被清理掉的。
        warn(`[存量债] 基线新增了 ${adoptedItems.length} 项指标（${adoptedItems.join("、")}），当前值已记为存量——存量不阻断，但清理掉会自动收敛。这是升级到全指标基线的一次性动作。`);
      }

      // ── 基线收敛了，账本必须跟着走 ──
      //
      // 为什么必须同步（这正是本次修的缺陷）：
      //   基线自动收敛、账本停在旧值 → 第 6.5 节判 FAIL → 团队正常清债却被门禁拦住，
      //   而且是**连续** FAIL：再跑一次还是错，直到有人手动 --refresh。
      //   「做得越好越红」是最容易逼团队关掉检查的形态。
      //
      // 为什么只同步变了的字段（only）：
      //   · 新增回归的字段（delta > 0）基线没动，账本也不该动——
      //     把回归写进账本 = 把回归记成已接受的存量 = 门禁自我解除武装。
      //   · 与本次收敛无关的字段一律原样保留，不顺手改掉人工内容。
      //
      // 为什么不允许补区块（allowAppend: false）：
      //   账本缺区块是真实缺口，该由第 6.5 节判 FAIL 让人去修，
      //   不该被一次清债顺手补上——那会掩盖问题。
      if (debtDocOn) {
        const changed = Object.keys(DEBT_DOC_LABELS).filter((k) => {
          const before = baseline ? baseline[k] : undefined;
          return Number.isFinite(next[k]) && Number(before) !== Number(next[k]);
        });
        if (changed.length) {
          const syncRes = syncDebtDoc(next, { only: changed, allowAppend: false });
          metrics.debtDocConverged = changed;
          metrics.debtDocUpdated = syncRes.updated;
          // 同步之后必须重新评估，不能沿用同步之前算出的 FAIL。
          reevalDebtDoc();
        }
      }
    } catch (e) {
      warn(`无法收敛基线：${e.message}`);
    }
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
  // 基线覆盖全部可量化存量——与对比/收敛环节共用同一张指标表，
  // 保证三处口径完全一致（否则会出现「基线里有、对比时找不到」的错位）。
  //
  // 不可测的项**保留原基线值**，绝不写 0：
  //   refresh 是「人工确认过」的动作，但配错 srcDirs 时人并不会意识到
  //   自己确认的是「一个文件都没扫到」。此时写 0 = 用一次手滑摧毁整份存量契约，
  //   而账本会被同步成「0 处」——读者从此以为这块是干净的。
  //   保留原值至少让下一次正常跑门禁时还能拿回真实基线。
  const keepOr = (measurable, key, now) =>
    measurable ? now : (readBaselineValue(key) ?? 0);
  const unmeasurable = [];
  if (!colorMeasurable()) unmeasurable.push("硬编码色值");
  if (!codeMeasurable()) {
    if (checks.consoleLog !== false) unmeasurable.push("console 残留");
    if (checks.anyType !== false) unmeasurable.push("any 类型");
    if (checks.maxFileLines !== false) unmeasurable.push("超长文件");
  }
  const b = {
    totalColorCount: keepOr(colorMeasurable(), "totalColorCount", debt.total),
    styleColorCount: keepOr(colorMeasurable(), "styleColorCount", debt.style.length),
    codeColorCount: keepOr(colorMeasurable(), "codeColorCount", debt.code.length),
    consoleCount: checks.consoleLog !== false ? keepOr(codeMeasurable(), "consoleCount", metrics.consoleCount) : 0,
    anyCount: checks.anyType !== false ? keepOr(codeMeasurable(), "anyCount", metrics.anyCount) : 0,
    oversizedCount: checks.maxFileLines !== false ? keepOr(codeMeasurable(), "oversizedCount", metrics.oversizedCount) : 0,
    refreshedAt: new Date().toISOString(),
  };
  const dir = join(cwd, ".sop");
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "baseline.json"), JSON.stringify(b, null, 2), "utf8");
    // 建立基线 = 把当前存量全部记为「存量」，于是相关告警应被抑制。
    // 只清掉与基线相关的告警，其余（强制层/验证能力/CI 接入）不该被 refresh 掩盖。
    const kept = warns.filter((w) =>
      !/硬编码色/.test(w) && !/色值比基线/.test(w) &&
      !/console 残留/.test(w) && !/any 类型/.test(w) &&
      !/超长文件/.test(w) && !/比基线多/.test(w)
    );
    const cleared = warns.length - kept.length;
    warns.length = 0;
    warns.push(...kept);
    metrics.baselineRefreshed = true;
    metrics.baselineRefreshTotal = b.totalColorCount;

    // 不可测告警必须在抑制过滤**之后**再 push。
    //
    // 踩坑：这条 warn 的文案里含「console 残留」，而上面的 kept 过滤器
    // 正是按这些关键词抑制存量告警的——先 push 会被整条删掉，
    // 于是用户跑完 refresh 看不到任何「本次什么都没确认」的提示。
    // 这类「提示被自己的抑制规则吃掉」的错误，静默且极易复发。
    if (unmeasurable.length) {
      warn(
        `[存量债] ${unmeasurable.join("、")} 本轮不可测（未匹配到源文件），` +
        "基线**保留原值**、账本不写入 0。请先修好 srcDirs 再重新 --refresh。"
      );
    }

    // 同步 debt.mdc 账本。
    //
    // 为什么必须在这里同步（而不是只更新 baseline.json）：
    //   账本与基线是同一份现实的两处投影。基线刷新了而账本没刷新，
    //   就制造了「文档在骗人」的状态——而这正是第 6.5 节要判 FAIL 的东西。
    //   于是会出现死循环：refresh 完 → 账本还是旧数 → 下次跑门禁判 FAIL
    //   → 团队以为是真回归 → 反复 refresh。必须一次到位。
    //
    // 为什么用基线值 b 而不是实测值：
    //   b 就是本次 refresh 确立的基线，账本与它一致才谈得上「同一份现实」。
    //   （实测值与 b 在 refresh 场景下本就相等，但语义上该以基线为准。）
    //
    // 与自动收敛共用 syncDebtDoc —— 两处各写一套必然分叉，
    // 而分叉的后果正是这个缺陷本身：一条路径同步了、另一条没有。
    //
    // 不可测的字段用 only 排除，账本保留原值：
    //   b 里不可测项存的是「原基线值」（见上方 keepOr），但它不是本轮实测结果，
    //   写进账本等于把「上次扫到的数」重新盖章成「这次扫到的数」。
    //   不可测时该字段一律不动——账本里没有这个数字，
    //   第 6.5 节本就会因 actual 为 null 而跳过它，不会误判。
    //
    // 全部可测时不传 opts：保持 --refresh 的原行为（全字段 + 允许补区块）——
    // 「账本缺区块」是真实缺口，refresh 的职责正是把它补上。
    const refreshOnly = [];
    if (!colorMeasurable()) {
      // 色值三项要么全同步要么全跳过：只同步分项会与 total 自相矛盾。
    } else {
      refreshOnly.push("styleColorCount", "codeColorCount", "totalColorCount");
    }
    if (codeMeasurable()) {
      if (checks.consoleLog !== false) refreshOnly.push("consoleCount");
      if (checks.anyType !== false) refreshOnly.push("anyCount");
    }
    const allMeasurable = colorMeasurable() && codeMeasurable();
    const syncRes = syncDebtDoc({
      styleColorCount: b.styleColorCount,
      codeColorCount: b.codeColorCount,
      totalColorCount: b.totalColorCount,
      consoleCount: b.consoleCount,
      anyCount: b.anyCount,
    }, allMeasurable ? undefined : { only: refreshOnly });
    const debtDocFile = syncRes.file;
    const debtDocUpdated = syncRes.updated;
    metrics.debtDocUpdated = debtDocUpdated;

    // 同步之后**重新评估**，而不是无条件删掉那条 FAIL。
    //
    // 旧实现只删第一条匹配项（findIndex + splice）：
    //   · 若同步后仍有不一致（账本格式被人工改坏、某项检查刚被关掉导致口径变化），
    //     那条 FAIL 会被静默吞掉——门禁显示通过，账本其实还在骗人。
    //   重新评估让「同步解决掉的自然消失，没解决的继续报」。
    reevalDebtDoc();

    // 注意：这里绝不能直接 console.log。
    // --json 模式下 stdout 必须是纯 JSON，否则消费方（CI 脚本、hook）
    // 一旦 JSON.parse 就炸。人类可读的信息统一走 metrics / warns。
    if (!JSON_OUT) {
      console.log(`✔ 已刷新存量基线：色值 ${b.totalColorCount}（样式 ${b.styleColorCount} / 代码 ${b.codeColorCount}）· console ${b.consoleCount} · any ${b.anyCount} · 超长文件 ${b.oversizedCount}${cleared ? `，抑制 ${cleared} 条存量告警` : ""}`);
      if (debtDocUpdated) {
        console.log(`✔ 已同步存量债账本：${debtDocFile}`);
      }
    }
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
