#!/usr/bin/env node
// ==============================================================================
// migrate-v4-to-v5.mjs — 把 v4.x 的旧式 SOP 迁到 v5 轻量结构
//
// 迁移原则（按重要性排序）：
//   1. **内容不丢**。v4 的 rules 里有很多项目私有知识，扔掉就是扔掉团队积累。
//      迁移器把它们按主题归并进新的 .mdc，只是换载体，不是删内容。
//   2. **不覆盖已有内容**。目标文件已存在时跳过并报告，不默默覆盖。
//   3. **可回退**。旧文件移到 ai-context/archive/，不删。
//   4. **可先看**。--dry-run 输出完整计划，确认后再执行。
//
// 用法：
//   node scripts/migrate-v4-to-v5.mjs --dry-run
//   node scripts/migrate-v4-to-v5.mjs
// ==============================================================================

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, copyFileSync, readdirSync, statSync, cpSync, mkdtempSync, rmSync } from "fs";
import { join, dirname } from "path";
import { spawnSync } from "child_process";
import { tmpdir } from "os";
import { resolveKitSource, resolveKitVersion } from "./lib/kit-source.mjs";

const argv = process.argv.slice(2);
const DRY = argv.includes("--dry-run");
const cwd = process.cwd();

const KIT_DIR = process.env.SOP_KIT_DIR || "";
function kitPath(...p) { return join(KIT_DIR, ...p); }

const log = [];
const plan = [];
function say(s) { log.push(s); }
function planAdd(type, from, to, note) { plan.push({ type, from, to, note }); }

function readdirSafe(p) {
  try { return readdirSync(p); } catch { return []; }
}

function readText(p) {
  try { return readFileSync(p, "utf8"); } catch { return ""; }
}

// ── 检测当前状态 ────────────────────────────────────────────────────────────
const legacyAgents = join(cwd, "AGENTS.md");
const legacyRules = join(cwd, "ai-context", "rules");
const legacyContext = join(cwd, "ai-context");
const hasV4 = existsSync(legacyAgents) || existsSync(legacyRules);
const hasV5 = existsSync(join(cwd, "CODEBUDDY.md")) || existsSync(join(cwd, ".codebuddy", "rules"));

// 三种模式，而不是「有 v4 才做事」：
//   migrate —— v4 → v5，搬旧内容（原有能力）
//   update  —— v5 → v5，刷新溯源与门禁脚本（此前完全缺失）
//   none    —— 两者都没有，直接退出
//
// ⚠️ 早期只有前两种的「有 v4」分支：检测到 v5 结构就打印「无需迁移」并 exit(0)。
// 于是**已初始化的项目没有任何 kit 工具可以更新它**——README 写着
// 「更新 SOP → 同步最新 rules」，但那条路径根本不存在。叠加溯源链路断裂
// （commit 永远 unknown），项目既检测不到新版本，也升级不了。
const MODE = hasV4 ? "migrate" : (hasV5 ? "update" : "none");

if (MODE === "none") {
  console.log("ℹ️  没有检测到 v4.x 的 AGENTS.md / ai-context/rules/，也没有 v5 结构，无需迁移或更新。");
  process.exit(0);
}
// ── 已有 v5 结构的处理 ──────────────────────────────────────────────────────
// 关键：项目里可能已经有**人工精心写的**原生规则（质量通常远高于脚本生成稿）。
//   典型例子：某项目的 baseline RULE.mdc 写了「金额只用整数分」
//   「生产禁 mock」「接口全是 MSW mock」——这些是脚本永远读不出来的项目私有知识。
// 所以：**人工规则永不覆盖**，脚本生成的规则另存为不同文件名。
const existingRules = [];
if (existsSync(join(cwd, ".codebuddy", "rules"))) {
  const rdir = join(cwd, ".codebuddy", "rules");
  for (const f of readdirSafe(rdir)) {
    const full = join(rdir, f);
    try {
      if (statSync(full).isDirectory()) {
        const ruleFile = join(full, "RULE.mdc");
        if (existsSync(ruleFile)) existingRules.push({ path: `.codebuddy/rules/${f}/RULE.mdc`, size: readText(ruleFile).length, human: true });
      } else if (f.endsWith(".mdc")) {
        existingRules.push({ path: `.codebuddy/rules/${f}`, size: readText(full).length, human: true });
      }
    } catch {}
  }
}

if (MODE === "update") {
  // update 模式的目的就是「更新已有 v5 项目」，所以不能沿用 migrate 的
  // 「已存在 v5 → 要求 --force」守卫——那会让唯一的升级入口一开口就拒绝。
  // 安全性由 gen-rules 的碰撞检测保证：人工规则永不覆盖，脚本稿另存 *.auto.*。
  console.log("🔄 检测到 v5 项目，执行更新（刷新溯源 + 门禁脚本）。");
  if (existingRules.length) {
    console.log(`   已有规则 ${existingRules.length} 个，**原样保留**；脚本稿另存为 *.auto.mdc 供对比。`);
  }
} else if (hasV5 && existingRules.length) {
  console.log(`ℹ️  检测到已有的原生规则（${existingRules.length} 个），将**原样保留**：`);
  for (const r of existingRules) console.log(`   · ${r.path}（${r.size} 字符）`);
  console.log("   脚本生成的规则会另存为 *.auto.mdc，不覆盖人工内容。");
} else if (hasV5) {
  console.log("⚠️  已存在 v5 结构（CODEBUDDY.md 或 .codebuddy/rules/）。");
  console.log("   迁移器不会覆盖已有文件。请先人工确认差异，或先备份 v5 侧文件。");
  console.log("   强制继续：--force");
  if (!argv.includes("--force")) process.exit(1);
}

// ── 1. 跑扫描 ───────────────────────────────────────────────────────────────
// 扫描失败不阻断迁移：迁移的核心是「把旧内容搬到新载体」，
// 扫描只是用来生成新 .mdc 的初稿。没有 package.json 的项目
// （或扫描本身失败）走降级路径——只搬内容，不生成初稿。
//
// ⚠️ dry-run 必须真的只读。
//   早期实现直接调 scan-repo / gen-rules，两个脚本都会写盘，
//   于是「--dry-run 看计划」实际已经把文件写进项目了——
//   与本文件第 4 条原则（可先看）直接矛盾，且用户毫不知情。
//   修法：dry-run 时把产出全部导入暂存区，项目目录一个字节都不动。
const stageDir = DRY ? mkdtempSync(join(tmpdir(), "sop-migrate-dry-")) : cwd;

// 把项目已有的 v5 产物复制进暂存区。
// 目的：gen-rules 的碰撞检测（人工规则不覆盖、另存 *.auto.*）
// 必须看到和真实运行时一样的现状，否则 dry-run 报告的冲突是假的。
if (DRY) {
  try {
    if (existsSync(join(cwd, ".codebuddy", "rules"))) {
      cpSync(join(cwd, ".codebuddy", "rules"), join(stageDir, ".codebuddy", "rules"), { recursive: true });
    }
    if (existsSync(join(cwd, "CODEBUDDY.md"))) {
      copyFileSync(join(cwd, "CODEBUDDY.md"), join(stageDir, "CODEBUDDY.md"));
    }
    if (existsSync(join(cwd, "sop.config.json"))) {
      copyFileSync(join(cwd, "sop.config.json"), join(stageDir, "sop.config.json"));
    }
  } catch (e) {
    say(`⚠ 无法准备暂存区（${e.message}）——dry-run 报告可能不完整。`);
  }
}

say("── 1. 扫描项目 ──");
const scanner = kitPath("skills", "sop-init", "scripts", "scan-repo.mjs");
let scanOk = false;
const scanPath = join(stageDir, ".sop", "scan.json");
if (existsSync(scanner) && existsSync(join(cwd, "package.json"))) {
  // --out 指向暂存区：不写项目目录
  const scanRes = spawnSync(process.execPath, [scanner, "--out", scanPath], { cwd, encoding: "utf8", timeout: 120000 });
  if (scanRes.status === 0) {
    scanOk = true;
    say(scanRes.stdout.trim());
  } else {
    say("⚠ 扫描失败，降级为「只搬内容、不生成初稿」模式：");
    say((scanRes.stderr || scanRes.stdout || "").trim().split("\n").slice(0, 3).join("\n"));
  }
} else {
  say("ℹ️  未找到 package.json 或扫描脚本，降级为「只搬内容、不生成初稿」模式。");
}

// ── 2. 生成新的 .mdc ────────────────────────────────────────────────────────
say("");
say("── 2. 生成 v5 规则文件 ──");
if (scanOk) {
  const gen = kitPath("skills", "sop-init", "scripts", "gen-rules.mjs");
  // --scan / --out 都指向暂存区：真实项目在 dry-run 下零写入
  const genRes = spawnSync(process.execPath, [gen, "--scan", scanPath, "--out", stageDir], { cwd, encoding: "utf8", timeout: 60000 });
  if (genRes.status === 0) {
    say(genRes.stdout.trim());
  } else {
    say("⚠ 生成规则失败，仅迁移内容：");
    say((genRes.stderr || genRes.stdout || "").trim().split("\n").slice(0, 3).join("\n"));
  }
} else {
  say("（跳过：扫描未成功，仅迁移内容）");
}

// ── 3. 归并 v4 rules 的内容 ─────────────────────────────────────────────────
// 关键：不丢内容。v4 的 rules 按主题拆得粗，但内容本身有价值。
// 策略：按目标载体分流——小文件并入对应 .mdc，大文件单独生成按需加载的 .mdc。
//
// 关键约束：baseline.mdc 是常驻加载的（alwaysApply: true）。
// 把 frontend.md（实测 30K 字符）整个塞进去，等于把减负目标彻底作废。
// 所以超过 RESIDENT_LIMIT 的源文件单独成 alwaysApply: false 的文件——
// 内容保留，但不再占用常驻上下文。
const TOPIC_MAP = [
  { target: "stack.mdc", sources: ["project-map.md", "platform.md"], label: "项目结构与平台" },
  { target: "baseline.mdc", sources: ["frontend.md", "react.md", "vue.md", "framework-generic.md"], label: "前端与框架约定" },
  { target: "stack.mdc", sources: ["workflow.md", "planning.md", "review.md", "testing.md", "skill-routing.md"], label: "工作流与质量流程" },
];

// 超过这个字符数的源文件不并入常驻层，改为独立的按需加载文件
const RESIDENT_LIMIT = 4000;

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

// 迁移会生成 legacy-*.mdc（按需加载），但 entry 的规则表是 gen-rules 硬编码的三行，
// 而 gen-rules 在迁移之前就跑完了——它看不见这些文件。
// 不补登记 = 文件存在但没人知道：AI 不会去读，几十 K 内容既不产生作用，
// 「待拆分」的提示也没人看见。所以迁移必须顺手把指路牌补上。
function registerOnDemandInEntry(entryPath, rows) {
  if (!rows.length || !existsSync(entryPath)) return 0;
  const text = readFileSync(entryPath, "utf8");
  const lines = text.split("\n");
  const head = lines.findIndex((l) => /^\|\s*文件\s*\|/.test(l));
  if (head === -1) return 0;
  let last = head;
  while (last + 1 < lines.length && lines[last + 1].trim().startsWith("|")) last++;

  const fresh = rows.filter((r) => !text.includes(r.file));
  if (!fresh.length) return 0; // 幂等：重跑不重复插

  const added = fresh.map(
    (r) => `| \`${r.file}\` | 按需（${r.chars} 字符） | 自 v4 迁移的 ${r.source} 规则，按 \`##\` 章节读，待拆分 |`
  );
  lines.splice(last + 1, 0, ...added);
  // 补登记后文件数变了，旧文案「另外两个」就成了谎话
  const patched = lines.join("\n").replace("另外两个由 harness", "其余由 harness");
  writeFileSync(entryPath, patched, "utf8");
  return fresh.length;
}

const migratedOnDemand = [];

if (existsSync(legacyRules)) {
  const v4Files = readdirSafe(legacyRules).filter((f) => f.endsWith(".md"));
  // 文件操作指向 stageDir（dry-run 时是暂存区），计划里展示的仍是项目相对路径
  const rulesOut = join(stageDir, ".codebuddy", "rules");

  for (const t of TOPIC_MAP) {
    const relevant = t.sources.filter((s) => v4Files.includes(s));
    if (!relevant.length) continue;

    // 按字符数把源文件分成两类
    const small = [];
    const large = [];
    for (const s of relevant) {
      const body = readText(join(legacyRules, s)).replace(/^---\n[\s\S]*?\n---\n/, "").trim();
      if (!body) continue;
      (body.length > RESIDENT_LIMIT ? large : small).push({ name: s, body });
    }

    // 大文件 → 独立的按需加载 .mdc（alwaysApply: false）
    for (const { name, body } of large) {
      const slug = name.replace(/\.md$/, "");
      const destName = `legacy-${slug}.mdc`;
      const content = mdcFrontmatter({
        description: `自 v4 迁移的 ${slug} 规则（内容保留，按需查阅，待拆分）`,
        alwaysApply: false,
      }) + `# 自 v4 迁移：${slug}\n\n> 本文件由 v4→v5 迁移器生成，内容原样保留，**待人工按主题拆分**。\n> 当前 alwaysApply: false，不占用常驻上下文。\n\n${body}\n`;
      planAdd("merge", `ai-context/rules/${name}`, `.codebuddy/rules/${destName}`,
        "内容保留为按需加载文件，待人工拆分");
      if (!DRY) {
        mkdirSync(rulesOut, { recursive: true });
        writeFileSync(join(rulesOut, destName), content, "utf8");
      }
      migratedOnDemand.push({ file: `.codebuddy/rules/${destName}`, chars: body.length, source: slug });
      say(`  ↳ ${name} → .codebuddy/rules/${destName}（${body.length} 字符，按需加载，不占常驻）`);
    }

    // 小文件 → 并入目标 .mdc
    if (!small.length) continue;

    // 归并目标的选择：
    //   若 gen-rules 因碰撞另存了 *.auto.mdc（说明目标位置已有人工规则），
    //   就并进 auto 稿——绝不污染人工写的规则。
    //   否则并入正常目标。
    const normalPath = join(rulesOut, t.target);
    const autoPath = join(rulesOut, t.target.replace(/\.mdc$/, ".auto.mdc"));
    const useAuto = existsSync(autoPath);
    const targetPath = useAuto ? autoPath : normalPath;
    const targetDisplay = `.codebuddy/rules/${useAuto ? t.target.replace(/\.mdc$/, ".auto.mdc") : t.target}`;

    let base = existsSync(targetPath) ? readFileSync(targetPath, "utf8") : "";
    if (!base) continue;

    const chunks = small.map(({ name, body }) =>
      `<!-- 以下内容来自 v4 的 rules/${name}，请按主题重新拆分 -->\n\n${body}`
    );
    base += `\n\n---\n\n## ${t.label}（自 v4 迁移，待拆分）\n\n` + chunks.join("\n\n---\n\n");
    planAdd("merge", `ai-context/rules/${small.map((s) => s.name).join(", ")}`, targetDisplay,
      "内容归并，待人工按主题拆分");
    if (!DRY) {
      mkdirSync(dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, base, "utf8");
    }
    say(`  ↳ ${small.map((s) => s.name).join(", ")} → ${targetDisplay}（${small.length} 块，待拆分）`);
  }
}

// ── 3.5 把新生成的按需文件登记进入口 ────────────────────────────────────────
if (migratedOnDemand.length) {
  const registered = registerOnDemandInEntry(join(stageDir, "CODEBUDDY.md"), migratedOnDemand);
  say("");
  say("── 3.5 入口登记 ──");
  if (registered) {
    planAdd("edit", "CODEBUDDY.md", "CODEBUDDY.md", `规则表补登记 ${registered} 个按需文件`);
    say(`  ↳ 规则表补 ${registered} 行（否则 legacy 文件存在但无人知晓）`);
  } else {
    say("  ↳ 跳过：CODEBUDDY.md 不存在或已登记（扫描失败时走降级路径）");
  }
}

// ── 4. 归档旧文件 ───────────────────────────────────────────────────────────
say("");
say("── 3. 归档旧文件 ──");
const archiveDir = join(legacyContext, "archive");

// 保留：design-tokens.md（token 真源被代码引用）、sop-upgrade.md（升级流程）
const KEEP = new Set(["design-tokens.md", "sop-upgrade.md"]);

if (existsSync(legacyContext)) {
  for (const f of readdirSafe(legacyContext)) {
    const full = join(legacyContext, f);
    if (f === "rules" || f === "archive") {
      if (f === "rules") {
        planAdd("archive", "ai-context/rules/", "ai-context/archive/rules/", "旧规则文件归档，不删除");
        if (!DRY) {
          mkdirSync(archiveDir, { recursive: true });
          const dest = join(archiveDir, "rules");
          if (!existsSync(dest)) renameSync(full, dest);
        }
        say(`  ↳ ai-context/rules/ → ai-context/archive/rules/`);
      }
      continue;
    }
    if (f.endsWith(".md") && KEEP.has(f)) {
      say(`  · 保留 ai-context/${f}`);
      continue;
    }
    if (!f.endsWith(".md") && !f.endsWith(".json")) continue;
    planAdd("archive", `ai-context/${f}`, `ai-context/archive/${f}`, "归档，不再常驻");
    if (!DRY) {
      mkdirSync(archiveDir, { recursive: true });
      const dest = join(archiveDir, f);
      if (!existsSync(dest)) renameSync(full, dest);
    }
    say(`  ↳ ai-context/${f} → ai-context/archive/${f}`);
  }
}

// AGENTS.md → 归档（内容已被 .codebuddy/rules/ 取代）
if (existsSync(legacyAgents)) {
  planAdd("archive", "AGENTS.md", "ai-context/archive/AGENTS.md", "入口已由 CODEBUDDY.md 取代");
  if (!DRY) {
    mkdirSync(archiveDir, { recursive: true });
    const dest = join(archiveDir, "AGENTS.md");
    if (!existsSync(dest)) renameSync(legacyAgents, dest);
  }
  say("  ↳ AGENTS.md → ai-context/archive/AGENTS.md");
}

// ── 5. 装门禁与 hook ────────────────────────────────────────────────────────
say("");
say("── 4. 装门禁与 hook ──");
const scriptsSrc = kitPath("skills", "sop-init", "scripts");
const hooksSrc = kitPath("templates", "hooks");

const copies = [
  [join(scriptsSrc, "sop-check.mjs"), join(cwd, "scripts", "sop-check.mjs")],
  [join(scriptsSrc, "lib", "scan-lib.mjs"), join(cwd, "scripts", "lib", "scan-lib.mjs")],
  [join(hooksSrc, "sop-stop-gate.mjs"), join(cwd, ".codebuddy", "hooks", "sop-stop-gate.mjs")],
];
for (const [src, dest] of copies) {
  if (!existsSync(src)) { say(`  ⚠ 源不存在，跳过：${src}`); continue; }
  planAdd("copy", src.replace(cwd, "<kit>"), dest.replace(cwd, "<project>"), "");
  if (!DRY) {
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
  }
  say(`  ✓ ${dest.replace(cwd, ".")}`);
}

// settings.json：合并而非覆盖
const settingsPath = join(cwd, ".codebuddy", "settings.json");
if (existsSync(settingsPath)) {
  say("  · .codebuddy/settings.json 已存在，未改动（请手动合并 Stop hook）");
} else {
  const tpl = join(hooksSrc, "..", "settings.json.template");
  if (existsSync(tpl)) {
    planAdd("copy", "<kit>/templates/settings.json.template", ".codebuddy/settings.json", "含 Stop hook");
    if (!DRY) {
      mkdirSync(dirname(settingsPath), { recursive: true });
      copyFileSync(tpl, settingsPath);
    }
    say("  ✓ .codebuddy/settings.json（Stop hook 已接入）");
  }
}

// ── 6. package.json script ──────────────────────────────────────────────────
const pkgPath = join(cwd, "package.json");
if (existsSync(pkgPath)) {
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (!pkg.scripts) pkg.scripts = {};
    if (!pkg.scripts["sop:check"]) {
      // 默认模式，不用 --strict。
      // 新增回归已判 FAIL，默认模式就能拦住；
      // --strict 会把「能力缺失」类也变成阻断，团队动手前就红屏，
      // 只会逼他们关掉检查。
      pkg.scripts["sop:check"] = "node scripts/sop-check.mjs";
      planAdd("edit", "package.json", "package.json", "新增 sop:check script");
      if (!DRY) writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
      say("  ✓ package.json 新增 sop:check script");
    } else {
      say("  · package.json 已有 sop:check，跳过");
    }
  } catch (e) {
    say(`  ⚠ 无法处理 package.json：${e.message}`);
  }
}

// ── 7. 刷新溯源（update 模式的核心）──────────────────────────────────────────
// 为什么必须单独做：gen-rules 的 emit() 遇到已存在的 CODEBUDDY.md 会另存
// CODEBUDDY.auto.md，**不会**改动原文件。所以 update 模式下原文件的
// SOP-KIT-COMMIT / SOP-VERSION 会永远停在旧值——门禁的版本漂移与
// 「kit commit 记录无效」告警无法通过「更新 SOP」消除。
//
// 早期项目里这些值是 "unknown"（溯源链路断裂所致），必须能被真正替换掉：
// 判据用「是不是 sha」而非「是否为空」，否则 truthy 的 "unknown" 会被永久保留。
if (MODE === "update") {
  say("");
  say("── 5. 刷新 kit 溯源 ──");
  const src = resolveKitSource();
  const ver = resolveKitVersion();
  const shaRe = /^[0-9a-f]{7,40}$/i;

  // CODEBUDDY.md：逐行替换三个溯源标记，不动其余内容
  const entryFile = join(stageDir, "CODEBUDDY.md");
  if (existsSync(entryFile)) {
    const before = readText(entryFile);
    const after = before
      .replace(/<!--\s*SOP-KIT-REPO:\s*\S+\s*-->/, `<!-- SOP-KIT-REPO: ${src.repo} -->`)
      .replace(/<!--\s*SOP-KIT-COMMIT:\s*\S+\s*-->/, `<!-- SOP-KIT-COMMIT: ${src.commit} -->`)
      .replace(/<!--\s*SOP-VERSION:\s*[\d.]+\s*-->/, ver ? `<!-- SOP-VERSION: ${ver} -->` : "<!-- SOP-VERSION: unknown -->");
    if (after !== before) {
      planAdd("edit", "CODEBUDDY.md", "CODEBUDDY.md", `刷新溯源：commit ${src.commit.slice(0, 7)}${ver ? ` / v${ver}` : ""}`);
      if (!DRY) writeFileSync(entryFile, after, "utf8");
      say(`  ✓ CODEBUDDY.md 溯源已刷新（commit ${src.commit.slice(0, 7)}${ver ? `，v${ver}` : ""}）`);
    } else {
      say("  · CODEBUDDY.md 溯源已是最新，未改动");
    }
  } else {
    say("  ⚠ 未找到 CODEBUDDY.md，跳过入口溯源刷新");
  }

  // sop.config.json：只改 kit.* 与 version，不碰项目自己的调优项
  const cfgFile = join(stageDir, "sop.config.json");
  if (existsSync(cfgFile)) {
    try {
      const cur = JSON.parse(readText(cfgFile));
      const prevCommit = String(cur.kit?.commit || "");
      const prevVersion = String(cur.version || "");
      cur.kit = { ...(cur.kit || {}), repo: cur.kit?.repo || src.repo, branch: cur.kit?.branch || "master", commit: src.commit };
      if (ver) cur.version = ver;
      if (prevCommit !== src.commit || prevVersion !== String(cur.version)) {
        planAdd("edit", "sop.config.json", "sop.config.json", `刷新 kit.commit${shaRe.test(src.commit) ? "" : "（仍非 sha，kit 未装或不在仓库布局）"}`);
        if (!DRY) writeFileSync(cfgFile, JSON.stringify(cur, null, 2) + "\n", "utf8");
        say(`  ✓ sop.config.json 溯源已刷新（commit ${src.commit.slice(0, 7)}）`);
      } else {
        say("  · sop.config.json 溯源已是最新，未改动");
      }
    } catch (e) {
      say(`  ⚠ 无法刷新 sop.config.json：${e.message}`);
    }
  } else {
    say("  ⚠ 未找到 sop.config.json，跳过配置溯源刷新");
  }

  if (!shaRe.test(src.commit)) {
    say("  ⚠ 未能解析出真实 commit（kit 未安装到用户级，或不在 kit 仓库布局下运行）——");
    say("    先执行 bash scripts/install.sh，再重跑本命令。");
  }
}

// ── 输出 ────────────────────────────────────────────────────────────────────
console.log(log.join("\n"));
console.log("");
if (DRY) {
  console.log("── dry-run 计划（未写入任何文件）──");
  for (const p of plan) console.log(`  ${p.type.padEnd(8)} ${p.from} → ${p.to}${p.note ? "  // " + p.note : ""}`);
  console.log(`\n共 ${plan.length} 项操作。去掉 --dry-run 执行。`);
  // 暂存区只用于演练，随手清掉——不留垃圾在系统 temp 里
  try { rmSync(stageDir, { recursive: true, force: true }); } catch {}
} else if (MODE === "update") {
  console.log(`── 更新完成（${plan.length} 项操作）──`);
  console.log("");
  console.log("⚠️  还需要你确认：");
  console.log("   1. 若生成了 *.auto.mdc / CODEBUDDY.auto.md，与人工规则对比后决定取舍");
  console.log("      （人工规则优先，不要用 auto 版覆盖）");
  console.log("   2. 存量债数字有变化时，跑 node scripts/sop-check.mjs --refresh 同步基线与账本");
  console.log("");
  console.log("然后跑一次门禁确认：node scripts/sop-check.mjs");
} else {
  console.log(`── 迁移完成（${plan.length} 项操作）──`);
  console.log("");
  console.log("⚠️  还需要你做两件事：");
  console.log("   1. 把 .codebuddy/rules/*.mdc 里「自 v4 迁移，待拆分」的段落按主题拆到独立文件");
  console.log("   2. 在 baseline.mdc 末尾补上真实红线（脚本读不出来的那部分）");
  console.log("");
  console.log("然后跑一次门禁确认：node scripts/sop-check.mjs");
}

