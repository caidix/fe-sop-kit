#!/usr/bin/env node
// ==============================================================================
// gen-rules.mjs — 从 scan.json 生成原生 .codebuddy/rules/*.mdc + CODEBUDDY.md
//
// 设计意图（v5.0）：
//   v4.x 生成的是 10 个 md 模板 + 67 个 {{占位符}} + 109 处 AI-INSERT，
//   全部靠 AI 手工填——填漏了、填错了，sop-check 也只能查"占位符没填"，
//   查不出"填的内容对不对"。
//
//   v5.0 反过来：能用脚本读出来的，一个字都不问 AI。
//   本脚本从 scan.json 生成规则文件初稿，AI 只做一件事——
//   补充脚本读不出来的部分（业务约定、团队共识、历史陷阱）。
//
// 用法：node scripts/gen-rules.mjs [--scan <scan.json>] [--out <dir>] [--dry-run]
// ==============================================================================

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { renderDebtSections } from "./lib/scan-lib.mjs";
import { resolveKitSource, resolveKitVersion } from "./lib/kit-source.mjs";

const argv = process.argv.slice(2);
function arg(name, dflt) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
}
const dryRun = argv.includes("--dry-run");

const cwd = process.cwd();
function readJSON(p) {
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
}
const scanPath = arg("--scan", join(cwd, ".sop", "scan.json"));
const outDir = arg("--out", cwd);

if (!existsSync(scanPath)) {
  console.error("❌ 找不到 " + scanPath + "，请先运行 scan-repo.mjs");
  process.exit(2);
}
const scan = JSON.parse(readFileSync(scanPath, "utf8"));

const written = [];
// 人工规则永不覆盖。
// 项目里可能已有精心写的 .mdc（业务红线、mock 现状、文档索引）——
// 这些是脚本永远读不出来的项目私有知识，覆盖掉等于毁掉团队积累。
// 目标已存在时，脚本稿另存为 *.auto.mdc，供人对比后手动取舍。
const collisions = [];

// 目录形式的规则：.codebuddy/rules/<name>/RULE.mdc
// CodeBuddy 原生支持这种布局。只查扁平文件会漏掉它，
// 于是脚本稿会直接盖在人工规则的「职责位」上——
// 人工铁律被通用初稿挤掉，是最坏的结果。
//
// 匹配按「职责位」而非「完全同名」：目录名带 baseline 即视为占用了常驻铁律位
// （项目常按习惯命名，如 my-baseline / <项目名>-baseline）。
function dirFormOccupies(relPath) {
  if (!relPath.endsWith(".mdc")) return null;
  const base = relPath.slice(0, -".mdc".length);
  const baseName = base.split("/").pop();
  const rulesRoot = join(outDir, ".codebuddy", "rules");
  let entries;
  try { entries = readdirSync(rulesRoot, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const ruleFile = join(rulesRoot, e.name, "RULE.mdc");
    if (!existsSync(ruleFile)) continue;
    if (e.name === baseName || e.name.includes(baseName)) {
      return `.codebuddy/rules/${e.name}/RULE.mdc`;
    }
  }
  return null;
}

function emit(relPath, content) {
  const full = join(outDir, relPath);
  let target = relPath;
  const dirOccupied = dirFormOccupies(relPath);
  if (existsSync(full) || dirOccupied) {
    const ext = relPath.endsWith(".mdc") ? ".mdc" : ".md";
    const base = relPath.slice(0, relPath.length - ext.length);
    target = `${base}.auto${ext}`;
    collisions.push({
      original: relPath,
      auto: target,
      reason: dirOccupied ? `已存在目录形式的人工规则（${dirOccupied}）` : "目标文件已存在",
    });
    // 脚本稿是「待人工取舍的草稿」，不是铁律。
    // 若沿用源文件的 alwaysApply: true，它会和人工稿一起常驻注入——
    // 两份职责重叠的内容同时进上下文，恰好抵消 v5 的减负目标。
    // 所以 auto 稿一律降级为按需加载：只有真正被引用时才读进来。
    content = demoteToDraft(content);
  }
  written.push({ path: target, chars: content.length, lines: content.split("\n").length });
  if (dryRun) return;
  mkdirSync(dirname(join(outDir, target)), { recursive: true });
  writeFileSync(join(outDir, target), content, "utf8");
}

// 把 frontmatter 里的 alwaysApply 改成 false，并标注这是脚本草稿。
// 只动 .mdc（有 frontmatter）；CODEBUDDY.md 这类 .md 不受影响。
function demoteToDraft(content) {
  if (!/^---\n/.test(content)) return content;
  const end = content.indexOf("\n---\n", 4);
  if (end === -1) return content;
  const fm = content.slice(4, end);
  const body = content.slice(end + 5);

  const patched = fm
    .replace(/alwaysApply:\s*(true|false)/, "alwaysApply: false")
    .replace(/^description:.*$/m, "description: [脚本草稿] 待人工取舍，与人工规则重复时直接删除");
  return `---\n${patched}\n---\n${body}`;
}


function mdcFrontmatter({ description, alwaysApply }) {
  return [
    "---",
    `description: ${description}`,
    `alwaysApply: ${alwaysApply}`,
    "enabled: true",
    `updatedAt: ${new Date().toISOString()}`,
    "provider: project",
    "---",
    "",
  ].join("\n");
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. baseline.mdc —— 铁律层，常驻全文加载
// ═══════════════════════════════════════════════════════════════════════════
// 只放「写错就会返工」的条目。每条都是：禁止什么 + 用什么替代。
// 这是整个规则系统里唯一常驻的内容，因此必须短。
const baselineLines = [];
baselineLines.push(`# ${scan.package.name} 基线`);
baselineLines.push("");
baselineLines.push(
  `本文件是**常驻铁律**，只保留「写错就会返工」的条目。细节在同目录其他 rules，按需查阅。`
);
baselineLines.push("");

// 样式层：色值真源
if (scan.tokens.hasTokenLayer) {
  baselineLines.push("## 样式与色值");
  baselineLines.push("");
  baselineLines.push(`- 颜色/间距/字号只有一个真源：**${scan.tokens.source}**。`);
  baselineLines.push("- 不要写死 hex / rgb / hsl，改为引用 token。");
  if (scan.style.solution === "tailwind") {
    baselineLines.push("- 不要用 Tailwind 任意值类（`bg-[#E1514C]`）绕过 token。");
  }
  if (scan.tokens.darkModeSwitch) {
    baselineLines.push(`- 深浅色切换靠 token 换值（当前机制：${scan.tokens.darkModeSwitch}），不要在组件里写两套。`);
  }
  baselineLines.push("");
} else {
  baselineLines.push("## 样式与色值");
  baselineLines.push("");
  baselineLines.push("- **当前没有 token 层**。新增颜色前先建 token，不要在组件里写死。");
  baselineLines.push("- 同一个色值出现第二次，就是提升为 token 的信号。");
  baselineLines.push("");
}

// 状态层
if (scan.state.primary) {
  baselineLines.push("## 状态");
  baselineLines.push("");
  baselineLines.push(`- 状态管理统一用 **${scan.state.primary}**，不要在组件里另起一套局部状态方案。`);
  baselineLines.push("");
}

// API 层
if (scan.api.libraries.length) {
  baselineLines.push("## 接口调用");
  baselineLines.push("");
  baselineLines.push(`- 请求统一走 **${scan.api.libraries.join(" / ")}**，不要在组件里直接 fetch。`);
  if (scan.api.wrapperFiles.length) {
    baselineLines.push(`- 封装位置：${scan.api.wrapperFiles.slice(0, 3).join("、")}。`);
  }
  baselineLines.push("- 外部数据在**边界**处解析校验，进入内部后信任类型。");
  baselineLines.push("");
}

// 组件库
if (scan.uiLibrary.primary) {
  baselineLines.push("## UI 组件");
  baselineLines.push("");
  // Radix / Ark UI 是「无样式底层原语」，不是成品组件库。
  // 对它们说「优先用已有组件」是错的建议——它们只提供行为原语，样式仍要自己写。
  const isPrimitive = scan.uiLibrary.kind === "primitive" || /radix|ark-ui|headlessui|react-aria/i.test(scan.uiLibrary.primary);
  if (isPrimitive) {
    baselineLines.push(
      `- **${scan.uiLibrary.primary} 是无样式底层原语**（只提供行为，不含样式）。用它时样式要自己写，不要指望它带外观。`
    );
    baselineLines.push("- 优先复用项目已有的组件封装，而不是每次重新用原语拼。");
  } else {
    baselineLines.push(`- 优先用 **${scan.uiLibrary.primary}** 已有组件，不要自己造。`);
    baselineLines.push("- 页面不要直接依赖底层组件库，用项目自己的封装层。");
  }
  baselineLines.push("");
}

// 调试残留
if (scan.debt.consoleCount > 0) {
  baselineLines.push("## 提交前");
  baselineLines.push("");
  baselineLines.push(`- 不要留 \`console.*\`（当前存量 ${scan.debt.consoleCount} 处，新代码不要新增）。`);
  baselineLines.push("- 不要留 `any`（当前存量 " + scan.debt.anyCount + " 处，新代码不要新增）。");
  baselineLines.push("");
}

baselineLines.push("## 需要人确认的红线");
baselineLines.push("");
baselineLines.push("> 以下由项目团队补充。**没有内容就保留这行**，不要写「无」。");
baselineLines.push(">");
baselineLines.push("> - （示例）金额一律用整数分，不用浮点");
baselineLines.push("> - （示例）生产环境禁止 mock 数据");
baselineLines.push("> - （示例）倒计时只用服务端时间");

emit(
  ".codebuddy/rules/baseline.mdc",
  mdcFrontmatter({
    description: `${scan.package.name} 基线：色值真源、状态与接口约束、组件库边界、提交前红线`,
    alwaysApply: true,
  }) + baselineLines.join("\n") + "\n"
);

// ═══════════════════════════════════════════════════════════════════════════
// 2. stack.mdc —— 技术栈与归属，按需加载
// ═══════════════════════════════════════════════════════════════════════════
const stackLines = [];
stackLines.push(`# ${scan.package.name} 技术栈与目录归属`);
stackLines.push("");
stackLines.push("## 技术栈");
stackLines.push("");
stackLines.push(`| 项 | 值 |`);
stackLines.push(`|---|---|`);
stackLines.push(`| 框架 | ${scan.framework.name} ${scan.framework.version} |`);
if (scan.framework.buildTool) stackLines.push(`| 构建 | ${scan.framework.buildTool} |`);
if (scan.router.mechanism) stackLines.push(`| 路由 | ${scan.router.mechanism} |`);
if (scan.state.primary) stackLines.push(`| 状态 | ${scan.state.primary} |`);
if (scan.style.solution) stackLines.push(`| 样式 | ${scan.style.solution} |`);
if (scan.uiLibrary.primary) stackLines.push(`| 组件库 | ${scan.uiLibrary.primary} |`);
if (scan.codeStyle.typing) stackLines.push(`| 类型 | ${scan.codeStyle.typing} |`);
stackLines.push("");

stackLines.push("## 目录归属");
stackLines.push("");
if (Object.keys(scan.layers).filter((k) => k !== "root").length) {
  stackLines.push("| 层 | 目录 | 文件数 | 放什么 |");
  stackLines.push("|---|---|---|---|");
  const LAYER_DESC = {
    page: "页面与路由入口",
    component: "可复用组件",
    hook: "组合式逻辑（无 UI）",
    service: "业务逻辑与状态",
    api: "接口请求封装",
    utils: "纯函数工具",
    type: "类型定义",
    const: "常量",
    style: "样式与 token",
    test: "测试",
  };
  for (const [k, v] of Object.entries(scan.layers)) {
    if (k === "root") continue;
    stackLines.push(`| ${v.label} | ${v.dirs.join(", ")} | ${v.fileCount} | ${LAYER_DESC[k] || ""} |`);
  }
  stackLines.push("");
  stackLines.push("**依赖方向**：页面 → 组件 → 逻辑 → 数据 → 工具。逆向依赖是违规的。");
} else {
  stackLines.push("> 未识别到标准分层目录。请在下方补充实际归属。");
}
stackLines.push("");

stackLines.push("## 代码风格约定");
stackLines.push("");
if (scan.codeStyle.sampleCount >= 3) {
  stackLines.push(`- 组件写法：**${scan.codeStyle.declaration}**`);
  stackLines.push(`- 导出方式：**${scan.codeStyle.exportStyle}**`);
  stackLines.push(`- Props 定义：**${scan.codeStyle.propsStyle}**`);
  stackLines.push(`- 样本：${scan.codeStyle.samples.slice(0, 4).join("、")}`);
  stackLines.push("");
  stackLines.push("> 项目约定优先于任何通用最佳实践。看到与通用做法冲突时，跟项目走。");
} else {
  stackLines.push("> 组件样本不足，风格待确认。");
}
stackLines.push("");

if (Object.keys(scan.commands).length) {
  stackLines.push("## 常用命令");
  stackLines.push("");
  for (const [k, label] of [["dev", "开发"], ["build", "构建"], ["lint", "检查"], ["typecheck", "类型"], ["test", "测试"]]) {
    if (scan.commands[k]) stackLines.push(`- \`${scan.commands[k]}\` —— ${label}`);
  }
  stackLines.push("");
}

emit(
  ".codebuddy/rules/stack.mdc",
  mdcFrontmatter({
    description: `${scan.package.name} 技术栈、目录归属、依赖方向与代码风格约定`,
    alwaysApply: false,
  }) + stackLines.join("\n") + "\n"
);

// ═══════════════════════════════════════════════════════════════════════════
// 3. debt.mdc —— 存量债与趋势，按需加载
// ═══════════════════════════════════════════════════════════════════════════
// 存量债必须写下来：否则每次修复都会被当成新问题，
// 或者反过来——存量被当成"就这样"，新的同类问题也不报。
const debtLines = [];
debtLines.push(`# ${scan.package.name} 存量债基线`);
debtLines.push("");
debtLines.push(`> 扫描时间：${scan.meta.scannedAt}`);
debtLines.push(">");
debtLines.push("> 本文件是**基线**，不是待办清单。新增同类问题算回归；");
debtLines.push("> 存量数字只应下降，不应上升。");
debtLines.push("");

// 数字区块由 scan-lib 统一渲染——与 sop-check --refresh 用的是同一个函数。
// 早期版本两边各写一遍，导致 debt.mdc 与 baseline.json 永久不同步
// （实测：debt.mdc 写 87，基线/门禁实测 84）。
// 一份输入必然一份输出，两处不可能再分叉。
const debtNumbers = renderDebtSections({
  styleColorCount: scan.debt.styleColorCount,
  codeColorCount: scan.debt.codeColorCount,
  totalColorCount: scan.debt.totalColorCount,
  consoleCount: scan.debt.consoleCount,
  anyCount: scan.debt.anyCount,
}, scan.debt.repeatColors);
// 全空时不要 push 空串——那会让最终输出多出一个空行，
// 与 v5.0 之前的输出产生无意义的差异（diff 噪声）。
//
// 但「全空」有两种截然不同的成因，必须区别对待：
//   ① 扫到了文件、确实没有违规 → 账本不需要数字区块，读者理解为「干净」，正确。
//   ② 一个文件都没扫到（srcDirs 配错 / monorepo）→ 数字区块缺失，
//      读者同样理解为「干净」，但这是**假的**。
//   漏项比数字错更危险：数字错读者会怀疑，漏项读者根本不知道有这回事。
//   因此情况 ② 必须在账本里写明「未扫描到任何源文件」，而不是静默省略。
const scanEmpty = !!(scan.scanScope && scan.scanScope.empty);
const scanNoCode = !!(scan.scanScope && scan.scanScope.noCodeFiles);
if (debtNumbers) debtLines.push(debtNumbers);
if (scanEmpty) {
  debtLines.push("## ⚠️ 存量数字不可信");
  debtLines.push("");
  debtLines.push(`> 本次扫描**未匹配到任何源文件**（\`srcDirs=${(scan.scanScope.srcDirs || []).join(", ")}\`）。`);
  debtLines.push(">");
  debtLines.push("> 上面没有任何存量区块，**不是因为代码干净，而是因为什么都没扫到**。");
  debtLines.push("> 请核对 `sop.config.json` 的 `srcDirs` / `ignore` 后重新运行 `scan-repo.mjs`。");
  debtLines.push("> monorepo 项目需要显式配置，例如 `\"srcDirs\": [\"packages/*/src\"]`。");
  debtLines.push("");
} else if (scanNoCode && (scan.debt.consoleCount === 0 && scan.debt.anyCount === 0)) {
  // 有样式文件但没有代码文件：console/any 的 0 同样不可信。
  debtLines.push("## ⚠️ 部分存量数字不可信");
  debtLines.push("");
  debtLines.push(`> 未匹配到任何**代码**文件（\`srcDirs=${(scan.scanScope.srcDirs || []).join(", ")}\`）。`);
  debtLines.push(">");
  debtLines.push("> `console.*` / `any` 的 0 不代表干净——这两项依赖代码文件，本轮不可测。");
  debtLines.push("");
}
if (scan.debt.oversizedFiles.length) {
  debtLines.push("## 超长文件");
  debtLines.push("");
  debtLines.push(`> 阈值：${scan.debt.maxFileLinesThreshold} 行`);
  debtLines.push("");
  debtLines.push("| 文件 | 行数 |");
  debtLines.push("|---|---|");
  for (const f of scan.debt.oversizedFiles) {
    debtLines.push(`| \`${f.file}\` | ${f.lines} |`);
  }
  debtLines.push("");
}

if (scan.enforcement.hasAny) {
  debtLines.push("## 已有强制层");
  debtLines.push("");
  if (scan.enforcement.eslintBoundaries) debtLines.push(`- ESLint 边界规则：\`${scan.enforcement.eslintBoundaries.file}\``);
  if (scan.enforcement.dependencyCruiser) debtLines.push(`- dependency-cruiser：\`${scan.enforcement.dependencyCruiser.file}\``);
  if (scan.enforcement.stylelint) debtLines.push(`- stylelint：\`${scan.enforcement.stylelint.file}\``);
  debtLines.push("");
} else {
  debtLines.push("## 强制层");
  debtLines.push("");
  debtLines.push("**当前没有任何机器强制层。** 规则只靠人读，AI 写错不会被拦住。");
  debtLines.push("");
  debtLines.push("建议接入（按性价比排序）：");
  debtLines.push("");
  debtLines.push("1. `sop-check` 接进 CI —— 至少让数字不再无声上涨");
  debtLines.push("2. ESLint 边界规则 —— 挡住逆向依赖");
  debtLines.push("3. stylelint 硬色值规则 —— 挡住新增裸色值");
  debtLines.push("");
}

if (scan.ci.detected.length) {
  debtLines.push("## CI");
  debtLines.push("");
  debtLines.push(`- 已检测到：${scan.ci.detected.join("、")}`);
  debtLines.push(`- 已接入 sop-check：**${scan.ci.hasSopCheck ? "是" : "否"}**`);
  // 账本必须写清「凭什么判定已接入」，否则读者只能相信一个布尔值。
  if (scan.ci.hasSopCheck && scan.ci.via) {
    debtLines.push(`  - 调用位置：\`${scan.ci.via}\`（${scan.ci.how}）`);
  }
  if (!scan.ci.hasSopCheck && (scan.ci.gateScripts || []).length) {
    debtLines.push(`  - package.json 里有 ${scan.ci.gateScripts.map((k) => `\`${k}\``).join("、")} 脚本，但 CI 从未调用它——定义了命令 ≠ 有人执行`);
  }
  debtLines.push("");
} else {
  debtLines.push("## CI");
  debtLines.push("");
  debtLines.push("- **未检测到任何 CI 配置。** 检查不会被自动执行。");
  if ((scan.ci.gateScripts || []).length) {
    debtLines.push(`  - package.json 里有 ${scan.ci.gateScripts.map((k) => `\`${k}\``).join("、")} 脚本，但没有任何 CI 会调用它`);
  }
  debtLines.push("");
}

emit(
  ".codebuddy/rules/debt.mdc",
  mdcFrontmatter({
    description: `${scan.package.name} 存量债基线：硬编码色值、代码熵、超长文件、强制层与 CI 现状`,
    alwaysApply: false,
  }) + debtLines.join("\n") + "\n"
);

// ═══════════════════════════════════════════════════════════════════════════
// 4. CODEBUDDY.md —— 入口，只放指路
// ═══════════════════════════════════════════════════════════════════════════
const entry = [];
// ── 溯源标记 ──
// 必须有：升级检测靠比对这里的 commit 与远端 commit。
// 只在 CODEBUDDY.md 一处记录是不够的——v4.x 时期只在 AGENTS.md 记录，
// 导致后来改了 sop.config.json 的 commit 时检测漏报（漏报比误报危险）。
//
// ⚠️ 早期这里只读 process.env.SOP_KIT_COMMIT，而全仓没有任何脚本设置该变量，
// 于是生成的项目永远写 "unknown"，门禁的「kit commit 记录无效」告警常驻，
// 「比对远端 commit 判断是否有新版本」从未真正工作过。
// 现在统一走 kit-source.mjs：环境变量 → kit-source.json（install.sh 写入）→ git。
const kitSource = resolveKitSource();
const kitVersion = resolveKitVersion() || "unknown";
const kitRepo = (readJSON(join(cwd, "sop.config.json"))?.kit?.repo) || kitSource.repo;
const kitCommit = kitSource.commit;
entry.push(`<!-- SOP-KIT-REPO: ${kitRepo} -->`);
entry.push(`<!-- SOP-KIT-COMMIT: ${kitCommit} -->`);
entry.push(`<!-- SOP-VERSION: ${kitVersion} -->`);
entry.push("");
entry.push("# 项目指引");
entry.push("");
entry.push(`> ${scan.package.name} —— ${scan.framework.name}${scan.framework.version} + ${scan.style.solution || "JS"}`);
entry.push("");
entry.push("## 规则在哪");
entry.push("");
entry.push("| 文件 | 加载方式 | 内容 |");
entry.push("|---|---|---|");
entry.push("| `.codebuddy/rules/baseline.mdc` | 常驻 | 铁律：色值真源、状态与接口约束 |");
entry.push("| `.codebuddy/rules/stack.mdc` | 按需 | 技术栈、目录归属、代码风格 |");
entry.push("| `.codebuddy/rules/debt.mdc` | 按需 | 存量债基线、强制层与 CI 现状 |");
entry.push("");
entry.push("**先读 baseline。** 其余由 harness 在需要时自动加载。");
entry.push("");
entry.push("## 常用命令");
entry.push("");
for (const [k, label] of [["dev", "开发"], ["build", "构建"], ["lint", "检查"], ["typecheck", "类型"], ["test", "测试"]]) {
  if (scan.commands[k]) entry.push(`- \`${scan.commands[k]}\` —— ${label}`);
}
entry.push("");
entry.push("## 门禁");
entry.push("");
entry.push("```bash");
entry.push("node scripts/sop-check.mjs          # 全部检查（CI 用这个）");
entry.push("node scripts/sop-check.mjs --strict # 连 WARN 也失败（存量清干净后再用）");
entry.push("```");
entry.push("");
entry.push("## 工作方法");
entry.push("");
entry.push("通用工作方法（怎么排查、怎么重构、怎么验证）在用户级 `sop-work` Skill，");
entry.push("不在本项目里重复。**项目约定优先于通用建议。**");
entry.push("");

emit("CODEBUDDY.md", entry.join("\n") + "\n");

// ═══════════════════════════════════════════════════════════════════════════
// 5. sop.config.json —— 门禁的配置源
// ═══════════════════════════════════════════════════════════════════════════
// 为什么不自动生成：已有配置时绝不能覆盖（那是项目自己的调优结果）。
// 没有时才生成一份最小可用配置。
const cfgPath = join(outDir, "sop.config.json");
if (existsSync(cfgPath)) {
  // 已有配置绝不能覆盖——那是项目自己的调优结果
  if (!dryRun) {
    // 但 kit 溯源必须补齐：v4.x 的漏报缺陷就出在这里
    try {
      const cur = readJSON(cfgPath) || {};
      const prevCommit = cur.kit?.commit;
      cur.kit = { ...(cur.kit || {}), repo: cur.kit?.repo || kitRepo, branch: cur.kit?.branch || "master", commit: prevCommit || kitCommit };
      // 修复历史遗留的无效 commit：早期版本只读一个从未被设置的环境变量，
      // 生成的项目全部写着 "unknown"。`cur.kit?.commit || kitCommit` 救不了它——
      // "unknown" 是 truthy，会被当成「项目自己填的值」永久保留。
      // 判据用「是不是 sha」而不是「是否为空」，才能把这类占位值换掉。
      if (!/^[0-9a-f]{7,40}$/i.test(String(cur.kit.commit || "")) && /^[0-9a-f]{7,40}$/i.test(kitCommit)) {
        cur.kit.commit = kitCommit;
      }
      if (!cur.budgets) cur.budgets = { entryMaxChars: 3000, ruleMaxChars: 4000, rulesTotalMaxChars: 12000 };
      writeFileSync(cfgPath, JSON.stringify(cur, null, 2) + "\n", "utf8");
    } catch {}
  }
} else {
  const cfg = {
    // 不写 $schema：曾指向 https://fe-sop-kit.dev/schema/sop.config.json，
    // 但该域名不存在（nslookup 返回 Non-existent domain），仓库里也没有 schema 文件。
    // 留着一个解析不了的 $schema，编辑器会常驻报「无法加载 schema」，
    // 让人以为是配置写错了——假引用比没有引用更糟。
    // 将来真要提供 schema，应先在仓库里落文件，再用可解析的路径引用。
    version: kitVersion,
    kit: {
      repo: kitRepo,
      branch: "master",
      commit: kitCommit,
      checkRemote: true,
    },
    srcDirs: ["src"],
    codeExtensions: [".ts", ".tsx", ".js", ".jsx", ".vue", ".svelte"],
    styleExtensions: [".css", ".scss", ".sass", ".less"],
    maxFileLines: 300,
    maxWarningsPerCheck: 5,
    ignore: ["**/*.test.*", "**/*.spec.*", "**/dist/**", "**/build/**", "**/node_modules/**"],
    // 色值豁免分两类，语义不重叠：
    //   paths  —— 路径 glob（token 真源文件、例外模块目录）
    //   values —— 色值字面量或正则（transparent / currentColor 等）
    // v4.x 把两者混在一个字段里，导致 values 类的规则永远不生效。
    colorAllowPaths: [],
    colorAllowValues: ["^transparent$", "^currentColor$", "^inherit$"],
    budgets: {
      entryMaxChars: 3000,
      ruleMaxChars: 4000,
      rulesTotalMaxChars: 12000,
    },
    checks: {
      hardcodedColor: true,
      consoleLog: true,
      anyType: true,
      maxFileLines: true,
      requireEnforcement: false,
      requireHook: false,
      requireVerify: false,
    },
    regressionGuards: [],
  };
  const cfgContent = JSON.stringify(cfg, null, 2) + "\n";
  if (!dryRun) writeFileSync(cfgPath, cfgContent, "utf8");
  written.push({ path: "sop.config.json", chars: cfgContent.length, lines: cfgContent.split("\n").length });
}

// ═══════════════════════════════════════════════════════════════════════════
// 输出
// ═══════════════════════════════════════════════════════════════════════════
if (dryRun) {
  console.log("── dry-run：将生成以下文件 ──");
  for (const w of written) {
    console.log(`  ${w.path.padEnd(40)} ${String(w.lines).padStart(4)} 行  ${String(w.chars).padStart(6)} 字符`);
  }
  console.log(`\n合计 ${written.length} 个文件，${written.reduce((s, w) => s + w.chars, 0)} 字符`);
} else {
  console.log("── 已生成 ──");
  for (const w of written) {
    console.log(`  ✓ ${w.path.padEnd(40)} ${String(w.lines).padStart(4)} 行  ${String(w.chars).padStart(6)} 字符`);
  }
  console.log(`\n合计 ${written.length} 个文件，${written.reduce((s, w) => s + w.chars, 0)} 字符`);
  if (collisions.length) {
    console.log("\nℹ️  以下目标已存在（人工规则），脚本稿另存为 *.auto.*：");
    for (const c of collisions) console.log(`   ${c.original} → ${c.auto}   （${c.reason}）`);
    console.log("   请人工对比后决定取舍——**人工规则优先，不要用 auto 版覆盖**。");
  }
  console.log("\n⚠️  还需人工补充（脚本读不出来的部分）：");
  console.log("   1. baseline.mdc 末尾「需要人确认的红线」——业务约定、团队共识");
  console.log("   2. 新增 .codebuddy/rules/traps.mdc —— 踩过的坑与历史陷阱");
  console.log("   3. 如有仓库特有约定（部署流程、环境变量、监控），单独建 rules 文件");
}
