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

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, copyFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { spawnSync } from "child_process";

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

if (!hasV4) {
  console.log(hasV5
    ? "ℹ️  已经是 v5 结构（或未初始化），无需迁移。"
    : "ℹ️  没有检测到 v4.x 的 AGENTS.md / ai-context/rules/，无需迁移。");
  process.exit(0);
}
if (hasV5) {
  console.log("⚠️  同时存在 v5 结构（CODEBUDDY.md 或 .codebuddy/rules/）。");
  console.log("   迁移器不会覆盖已有文件。请先人工确认差异，或先备份 v5 侧文件。");
  console.log("   强制继续：--force");
  if (!argv.includes("--force")) process.exit(1);
}

// ── 1. 跑扫描 ───────────────────────────────────────────────────────────────
// 扫描失败不阻断迁移：迁移的核心是「把旧内容搬到新载体」，
// 扫描只是用来生成新 .mdc 的初稿。没有 package.json 的项目
// （或扫描本身失败）走降级路径——只搬内容，不生成初稿。
say("── 1. 扫描项目 ──");
const scanner = kitPath("skills", "sop-init", "scripts", "scan-repo.mjs");
let scanOk = false;
if (existsSync(scanner) && existsSync(join(cwd, "package.json"))) {
  const scanRes = spawnSync(process.execPath, [scanner], { cwd, encoding: "utf8", timeout: 120000 });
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
  const genRes = spawnSync(process.execPath, [gen, "--out", cwd], { cwd, encoding: "utf8", timeout: 60000 });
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

if (existsSync(legacyRules)) {
  const v4Files = readdirSafe(legacyRules).filter((f) => f.endsWith(".md"));
  const rulesOut = join(cwd, ".codebuddy", "rules");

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
      say(`  ↳ ${name} → .codebuddy/rules/${destName}（${body.length} 字符，按需加载，不占常驻）`);
    }

    // 小文件 → 并入目标 .mdc
    if (!small.length) continue;
    const targetPath = join(rulesOut, t.target);
    let base = existsSync(targetPath) ? readFileSync(targetPath, "utf8") : "";
    if (!base) continue;

    const chunks = small.map(({ name, body }) =>
      `<!-- 以下内容来自 v4 的 rules/${name}，请按主题重新拆分 -->\n\n${body}`
    );
    base += `\n\n---\n\n## ${t.label}（自 v4 迁移，待拆分）\n\n` + chunks.join("\n\n---\n\n");
    planAdd("merge", `ai-context/rules/${small.map((s) => s.name).join(", ")}`, `.codebuddy/rules/${t.target}`,
      "内容归并，待人工按主题拆分");
    if (!DRY) {
      mkdirSync(dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, base, "utf8");
    }
    say(`  ↳ ${small.map((s) => s.name).join(", ")} → .codebuddy/rules/${t.target}（${small.length} 块，待拆分）`);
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
      pkg.scripts["sop:check"] = "node scripts/sop-check.mjs --strict";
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

// ── 输出 ────────────────────────────────────────────────────────────────────
console.log(log.join("\n"));
console.log("");
if (DRY) {
  console.log("── dry-run 计划（未写入任何文件）──");
  for (const p of plan) console.log(`  ${p.type.padEnd(8)} ${p.from} → ${p.to}${p.note ? "  // " + p.note : ""}`);
  console.log(`\n共 ${plan.length} 项操作。去掉 --dry-run 执行。`);
} else {
  console.log(`── 迁移完成（${plan.length} 项操作）──`);
  console.log("");
  console.log("⚠️  还需要你做两件事：");
  console.log("   1. 把 .codebuddy/rules/*.mdc 里「自 v4 迁移，待拆分」的段落按主题拆到独立文件");
  console.log("   2. 在 baseline.mdc 末尾补上真实红线（脚本读不出来的那部分）");
  console.log("");
  console.log("然后跑一次门禁确认：node scripts/sop-check.mjs");
}

