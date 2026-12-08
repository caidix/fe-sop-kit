#!/usr/bin/env node
// ==============================================================================
// kit-self-check.mjs — fe-sop-kit 仓库自检（v5.0）
//
// 在「kit 仓库根目录」运行。零依赖，仅需 Node。
//   node scripts/kit-self-check.mjs
//
// v4.x 的教训（这条自检本身就是它的产物）：
//   v4 的 40 条断言全是「读源码 + 正则匹配」——能验证"脚本里写了 git ls-remote"，
//   但验证不了"这个 git ls-remote 真的能跑通"。
//   v4.5 修的 regressionGuards 数组/字符串 bug 本质是行为 bug，却被静态断言漏掉。
//
// v5.0 的做法：**以行为测试为主，静态断言为辅**。
//   造临时样本项目 → 真跑 scan-repo / gen-rules / sop-check / hook → 断言输出。
//   凡是能跑出来的，就不要去 grep 源码。
// ==============================================================================

import { readFileSync, existsSync, readdirSync, statSync, mkdirSync, writeFileSync, rmSync, cpSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const KIT_VERSION = "5.0";
const kitDir = process.cwd();
const fails = [];
const warns = [];
const fail = (m) => fails.push(m);
const warn = (m) => warns.push(m);
let pass = 0;
function ok() { pass++; }

function readText(p) { try { return readFileSync(p, "utf8"); } catch { return null; } }
function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, acc); else acc.push(p);
  }
  return acc;
}
function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", timeout: 120000, windowsHide: true, ...opts });
}

// ── 0. 临时样本项目 ─────────────────────────────────────────────────────────
// 造一个最小但真实的 React 项目：有 package.json、有 src、有色值违规、有 token 定义。
const sandbox = join(tmpdir(), `sop-kit-selftest-${process.pid}`);
function buildSandbox() {
  rmSync(sandbox, { recursive: true, force: true });
  mkdirSync(join(sandbox, "src", "components"), { recursive: true });
  mkdirSync(join(sandbox, "src", "styles"), { recursive: true });
  writeFileSync(join(sandbox, "package.json"), JSON.stringify({
    name: "demo-app",
    version: "1.0.0",
    dependencies: {
      react: "^19.0.0",
      "react-router": "^7.0.0",
      axios: "^1.7.0",
      zustand: "^5.0.0",
    },
    devDependencies: { vite: "^6.0.0", typescript: "^5.5.0", tailwindcss: "^3.4.0" },
    scripts: { dev: "vite", build: "vite build", lint: "eslint src" },
  }, null, 2), "utf8");
  writeFileSync(join(sandbox, "src", "components", "Button.tsx"),
    `import React from "react";\nexport function Button() {\n  return <div className="bg-[#E1514C]">hi</div>;\n}\n`, "utf8");
  writeFileSync(join(sandbox, "src", "styles", "app.css"),
    `.a { color: #ff0000; }\n.b { --brand: #00ff00; background: var(--brand); }\n.c { border-color: #ff0000; }\n`, "utf8");
  writeFileSync(join(sandbox, "tailwind.config.js"),
    `module.exports = { theme: { extend: { colors: { primary: "#E1514C" } } } };\n`, "utf8");
}
buildSandbox();

// ═══════════════════════════════════════════════════════════════════════════
// 1. 结构完整性
// ═══════════════════════════════════════════════════════════════════════════
const REQUIRED_DIRS = [
  "skills/sop-work",
  "skills/sop-work/principles",
  "skills/sop-work/playbooks",
  "skills/sop-work/references",
  "skills/sop-init/scripts",
  "skills/sop-init/scripts/lib",
  "skills/sop-verify",
  "templates/hooks",
];
for (const d of REQUIRED_DIRS) {
  if (!existsSync(join(kitDir, d))) fail(`缺少目录：${d}`);
  else ok();
}

const REQUIRED_FILES = [
  "skills/sop-work/SKILL.md",
  "skills/sop-work/references/prompting.md",
  "skills/sop-work/references/worker.md",
  "skills/sop-init/SKILL.md",
  "skills/sop-init/scripts/scan-repo.mjs",
  "skills/sop-init/scripts/gen-rules.mjs",
  "skills/sop-init/scripts/sop-check.mjs",
  "skills/sop-init/scripts/migrate-v4-to-v5.mjs",
  "skills/sop-init/scripts/lib/scan-lib.mjs",
  "skills/sop-verify/SKILL.md",
  "templates/hooks/sop-stop-gate.mjs",
  "templates/settings.json.template",
];
for (const f of REQUIRED_FILES) {
  if (!existsSync(join(kitDir, f))) fail(`缺少文件：${f}`);
  else ok();
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. 版本声明一致
// ═══════════════════════════════════════════════════════════════════════════
const versionSources = [
  { file: "skills/sop-init/SKILL.md", re: /SOP-VERSION:\s*([\d.]+)/ },
  { file: "skills/sop-work/SKILL.md", re: /SOP-VERSION:\s*([\d.]+)/ },
  { file: "skills/sop-verify/SKILL.md", re: /SOP-VERSION:\s*([\d.]+)/ },
  { file: "scripts/install.sh", re: /^#\s*fe-sop-kit 互动式安装脚本\s+v([\d.]+)/m, label: "install.sh 文件头" },
];
for (const v of versionSources) {
  const t = readText(join(kitDir, v.file));
  if (!t) { fail(`无法读取 ${v.file}`); continue; }
  const m = t.match(v.re);
  if (!m) fail(`${v.label || v.file} 缺少版本声明`);
  else if (m[1] !== KIT_VERSION) fail(`${v.label || v.file} 版本为 ${m[1]}，应为 ${KIT_VERSION}`);
  else ok();
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. 安装脚本装齐所有 Skill
// ═══════════════════════════════════════════════════════════════════════════
const installSh = readText(join(kitDir, "scripts/install.sh")) || "";
for (const s of ["sop-work", "sop-init", "sop-verify"]) {
  if (!installSh.includes(`"${s}"`)) fail(`install.sh 未安装 ${s}`);
  else ok();
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. 行为测试：scan-repo 真跑
// ═══════════════════════════════════════════════════════════════════════════
const scanner = join(kitDir, "skills/sop-init/scripts/scan-repo.mjs");
const scanRes = run(process.execPath, [scanner], { cwd: sandbox });
if (scanRes.status !== 0) {
  fail(`scan-repo 在样本项目上失败：${(scanRes.stderr || scanRes.stdout || "").slice(0, 300)}`);
} else {
  ok();
  const scan = JSON.parse(readText(join(sandbox, ".sop", "scan.json")) || "{}");

  if (scan.framework?.category !== "React") fail(`scan-repo 框架识别错误：得到 ${scan.framework?.category}，应为 React`);
  else ok();

  if (scan.framework?.version !== "19") fail(`scan-repo 版本提取错误：${scan.framework?.version}`);
  else ok();

  if (scan.router?.mechanism !== "react-router") fail(`路由识别错误：${scan.router?.mechanism}`);
  else ok();

  if (!scan.state?.libraries?.includes("zustand")) fail(`状态库识别错误：${JSON.stringify(scan.state?.libraries)}`);
  else ok();

  if (!scan.style?.solution.includes("tailwind")) fail(`样式方案识别错误：${scan.style?.solution}`);
  else ok();

  if (scan.tokens?.source !== "tailwind.config.js") fail(`token 源识别错误：${scan.tokens?.source}`);
  else ok();

  // 关键：样式层的 token 定义行不该被算作硬编码色值
  // app.css 里有 #ff0000 ×2（真违规）、--brand: #00ff00（token 定义，不该计入）
  if (scan.debt?.styleColorCount !== 2) {
    fail(`样式层色值统计错误：得到 ${scan.debt?.styleColorCount}，应为 2（#00ff00 是 token 定义，不该计入）`);
  } else ok();

  if (scan.debt?.codeColorCount !== 1) {
    fail(`代码层色值统计错误：得到 ${scan.debt?.codeColorCount}，应为 1（bg-[#E1514C]）`);
  } else ok();

  if (!scan.debt?.repeatColors?.length) fail("重复色值聚合未生效");
  else ok();

  if (scan.layers?.component === undefined) fail("目录分层识别失败");
  else ok();
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. 行为测试：gen-rules 真跑
// ═══════════════════════════════════════════════════════════════════════════
const gen = join(kitDir, "skills/sop-init/scripts/gen-rules.mjs");
const genRes = run(process.execPath, [gen, "--out", sandbox], { cwd: sandbox });
if (genRes.status !== 0) {
  fail(`gen-rules 在样本项目上失败：${(genRes.stderr || genRes.stdout || "").slice(0, 300)}`);
} else {
  ok();
  const entryPath = join(sandbox, "CODEBUDDY.md");
  if (!existsSync(entryPath)) fail("gen-rules 未生成 CODEBUDDY.md");
  else {
    const entry = readText(entryPath);
    if (!entry.includes("demo-app")) fail("CODEBUDDY.md 未包含项目名");
    else ok();
    if (entry.length > 3000) fail(`CODEBUDDY.md 体量 ${entry.length} 超预算 3000`);
    else ok();
    if (/\{{[A-Z0-9_]+\}\}/.test(entry)) fail("CODEBUDDY.md 含未填占位符");
    else ok();
  }

  for (const r of ["baseline.mdc", "stack.mdc", "debt.mdc"]) {
    const p = join(sandbox, ".codebuddy", "rules", r);
    if (!existsSync(p)) { fail(`gen-rules 未生成 ${r}`); continue; }
    const t = readText(p);
    if (!t.startsWith("---")) fail(`${r} 缺少 frontmatter`);
    else if (!/alwaysApply:\s*(true|false)/.test(t)) fail(`${r} 缺少 alwaysApply`);
    else if (/\{{[A-Z0-9_]+\}\}/.test(t)) fail(`${r} 含未填占位符`);
    else if (t.length > 4000) fail(`${r} 体量 ${t.length} 超预算 4000`);
    else ok();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. 行为测试：sop-check 真跑
// ═══════════════════════════════════════════════════════════════════════════
mkdirSync(join(sandbox, "scripts", "lib"), { recursive: true });
cpSync(join(kitDir, "skills/sop-init/scripts/sop-check.mjs"), join(sandbox, "scripts", "sop-check.mjs"));
cpSync(join(kitDir, "skills/sop-init/scripts/lib/scan-lib.mjs"), join(sandbox, "scripts", "lib", "scan-lib.mjs"));
const projectChecker = join(sandbox, "scripts", "sop-check.mjs");

const checkRes = run(process.execPath, [projectChecker, "--json"], { cwd: sandbox });
if (checkRes.status === null) {
  fail(`sop-check 执行异常：${checkRes.error?.message}`);
} else {
  ok();
  let report = null;
  try { report = JSON.parse(checkRes.stdout); }
  catch { fail(`sop-check --json 输出无法解析：${checkRes.stdout.slice(0, 200)}`); }

  if (report) {
    const m = report.metrics || {};
    if (m.consoleCount === undefined) fail("sop-check 未报告 consoleCount");
    else ok();
    if (!report.budgets) fail("sop-check 未报告预算");
    else ok();
    if (report.kitVersion !== KIT_VERSION) fail(`sop-check 版本错误：${report.kitVersion}`);
    else ok();
    const colorWarn = (report.warns || []).some((w) => /硬编码颜色/.test(w));
    if (!colorWarn) fail("sop-check 未报出硬编码颜色（检查可能被静默跳过）");
    else ok();
  }
}

// 恢复规则文件到「刚生成」的干净状态。
//
// 注意：不能靠重跑 gen 恢复——v5 的 gen 不覆盖已存在的文件
// （人工规则优先，脚本稿另存 *.auto.*），所以重跑只会再多生成一份 .auto 稿，
// 被测试污染的 baseline.mdc 依然带占位符。
// 正确做法：把整个 rules 目录删掉再重新生成。
function resetRules() {
  rmSync(join(sandbox, ".codebuddy", "rules"), { recursive: true, force: true });
  const r = run(process.execPath, [gen, "--out", sandbox], { cwd: sandbox });
  if (r.status !== 0) fail(`resetRules 重新生成规则失败：${(r.stderr || r.stdout || "").slice(0, 200)}`);
}

// 6b. 占位符必须 FAIL
writeFileSync(join(sandbox, ".codebuddy", "rules", "baseline.mdc"),
  "---\ndescription: t\nalwaysApply: true\n---\n# t\n{{PROJECT_NAME}}\n", "utf8");
const failRes = run(process.execPath, [projectChecker, "--json"], { cwd: sandbox });
let failReport = {};
try { failReport = JSON.parse(failRes.stdout || "{}"); } catch {}
if (!(failReport.fails || []).some((f) => /占位符/.test(f))) {
  fail("sop-check 未把未填占位符判为 FAIL");
} else ok();
resetRules();

// 6c. 缺 baseline 必须 FAIL（真正删除文件，不能只是改写内容）
rmSync(join(sandbox, ".codebuddy", "rules", "baseline.mdc"), { force: true });
const missRes = run(process.execPath, [projectChecker, "--json"], { cwd: sandbox });
let missReport = {};
try { missReport = JSON.parse(missRes.stdout || "{}"); } catch {}
if (!(missReport.fails || []).some((f) => /baseline/.test(f))) {
  fail("sop-check 未把缺失 baseline.mdc 判为 FAIL");
} else ok();
resetRules();

// ═══════════════════════════════════════════════════════════════════════════
// 7. 行为测试：Stop hook 四条路径
// ═══════════════════════════════════════════════════════════════════════════
mkdirSync(join(sandbox, ".codebuddy", "hooks"), { recursive: true });
cpSync(join(kitDir, "templates/hooks/sop-stop-gate.mjs"), join(sandbox, ".codebuddy/hooks/sop-stop-gate.mjs"));
const hook = join(sandbox, ".codebuddy/hooks/sop-stop-gate.mjs");
const hookEnv = { ...process.env, CODEBUDDY_PROJECT_DIR: sandbox };
// hook 输入走 stdin（CodeBuddy 规范：JSON 喂给 stdin）
const hookInput = (obj) => JSON.stringify({ session_id: "s1", hook_event_name: "Stop", stop_hook_active: false, ...obj });

// 7a. 有 FAIL → 必须阻止停止
writeFileSync(join(sandbox, ".codebuddy", "rules", "baseline.mdc"),
  "---\ndescription: t\nalwaysApply: true\n---\n# t\n{{X}}\n", "utf8");
const hookRes = run(process.execPath, [hook], { cwd: sandbox, env: hookEnv, input: hookInput({}) });
let hookOut = {};
try { hookOut = JSON.parse(hookRes.stdout || "{}"); } catch {}
if (hookOut.continue !== false) {
  fail(`Stop hook 未在门禁 FAIL 时阻止停止（输出：${hookRes.stdout.slice(0, 200)}）`);
} else if (!hookOut.stopReason) {
  // 字段名必须是 stopReason —— "reason" 是 SessionEnd 的输入字段，用错会被静默忽略
  fail(`Stop hook 阻止停止时未给出 stopReason（实际字段：${Object.keys(hookOut).join(",")}）`);
} else if (hookRes.status !== 2) {
  // Stop 事件的文档反馈通道是「stderr + 退出码 2」
  fail(`Stop hook 阻止停止时退出码为 ${hookRes.status}，应为 2（退出码 2 才会把 stderr 注入下一条消息）`);
} else if (!hookRes.stderr || !hookRes.stderr.trim()) {
  fail("Stop hook 阻止停止时未写 stderr（agent 收不到修复指引）");
} else ok();
resetRules();

// 7b. 无 FAIL → 必须放行
const hookRes2 = run(process.execPath, [hook], { cwd: sandbox, env: hookEnv, input: hookInput({}) });
if (hookRes2.stdout.trim()) {
  fail(`Stop hook 在门禁通过时仍输出内容：${hookRes2.stdout.slice(0, 200)}`);
} else if (hookRes2.status !== 0) {
  fail(`Stop hook 在门禁通过时退出码为 ${hookRes2.status}，应为 0`);
} else ok();

// 7c. 门禁脚本不存在 → 必须放行（不能卡死 agent）
const emptyDir = join(tmpdir(), `sop-kit-nohook-${process.pid}`);
rmSync(emptyDir, { recursive: true, force: true });
mkdirSync(emptyDir, { recursive: true });
const hookRes3 = run(process.execPath, [hook], { cwd: emptyDir, env: { ...process.env, CODEBUDDY_PROJECT_DIR: emptyDir }, input: hookInput({}) });
if (hookRes3.status !== 0) {
  fail(`Stop hook 在门禁缺失时异常退出（status=${hookRes3.status}）——会卡死 agent`);
} else ok();
rmSync(emptyDir, { recursive: true, force: true });

// 7d. 上一轮已拦过（stop_hook_active=true）→ 必须放行，避免 agent 被永久困住
writeFileSync(join(sandbox, ".codebuddy", "rules", "baseline.mdc"),
  "---\ndescription: t\nalwaysApply: true\n---\n# t\n{{X}}\n", "utf8");
const hookRes4 = run(process.execPath, [hook], {
  cwd: sandbox, env: hookEnv, input: hookInput({ stop_hook_active: true }),
});
if (hookRes4.stdout.trim()) {
  fail(`Stop hook 在 stop_hook_active=true 时仍输出内容：${hookRes4.stdout.slice(0, 200)}`);
} else if (hookRes4.status !== 0) {
  fail(`Stop hook 在 stop_hook_active=true 时退出码为 ${hookRes4.status}，应为 0（防无限循环）`);
} else ok();
resetRules();

// ═══════════════════════════════════════════════════════════════════════════
// 8. 门禁与扫描口径一致（关键回归点）
// ═══════════════════════════════════════════════════════════════════════════
{
  const scan = JSON.parse(readText(join(sandbox, ".sop", "scan.json")) || "{}");
  const r2 = JSON.parse(run(process.execPath, [projectChecker, "--json"], { cwd: sandbox }).stdout || "{}");
  const styleM = (r2.warns || []).map((w) => /\[样式层\] 硬编码颜色 (\d+) 处/.exec(w)).find(Boolean);
  const codeM = (r2.warns || []).map((w) => /硬编码颜色字面量 (\d+) 处/.exec(w)).find(Boolean);
  const styleN = styleM ? Number(styleM[1]) : null;
  const codeN = codeM ? Number(codeM[1]) : null;
  if (styleN !== null && styleN !== scan.debt?.styleColorCount) {
    fail(`口径不一致：门禁样式层 ${styleN} vs 扫描 ${scan.debt?.styleColorCount}`);
  } else if (codeN !== null && codeN !== scan.debt?.codeColorCount) {
    fail(`口径不一致：门禁代码层 ${codeN} vs 扫描 ${scan.debt?.codeColorCount}`);
  } else {
    ok();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 8b. 存量基线机制：存量不阻断、新增才阻断
// ═══════════════════════════════════════════════════════════════════════════
{
  // 无基线 → 应报色值 + 提示建立基线
  const noBase = JSON.parse(run(process.execPath, [projectChecker, "--json"], { cwd: sandbox }).stdout || "{}");
  if (!(noBase.warns || []).some((w) => /没有基线文件/.test(w))) {
    fail("无基线时未提示建立基线");
  } else ok();

  // 建立基线 → 色值告警应消失
  const refresh = run(process.execPath, [projectChecker, "--refresh"], { cwd: sandbox });
  if (refresh.status !== 0) {
    fail(`--refresh 执行失败：${(refresh.stderr || refresh.stdout || "").slice(0, 200)}`);
  } else ok();

  const withBase = JSON.parse(run(process.execPath, [projectChecker, "--json"], { cwd: sandbox }).stdout || "{}");
  const stillColor = (withBase.warns || []).some((w) => /硬编码颜色/.test(w));
  if (stillColor) {
    fail("建立基线后仍在报色值告警——存量未被豁免");
  } else ok();

  // 新增一处违规 → 必须报「比基线多」
  const cssPath = join(sandbox, "src", "styles", "app.css");
  const cssOrig = readText(cssPath);
  writeFileSync(cssPath, cssOrig + "\n.d { color: #123456; }\n", "utf8");
  const withNew = JSON.parse(run(process.execPath, [projectChecker, "--json"], { cwd: sandbox }).stdout || "{}");
  if (!(withNew.warns || []).some((w) => /比基线多/.test(w))) {
    fail("新增违规未触发「比基线多」告警");
  } else ok();
  writeFileSync(cssPath, cssOrig, "utf8");
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. 迁移器行为测试
// ═══════════════════════════════════════════════════════════════════════════
{
  const migDir = join(tmpdir(), `sop-kit-mig-${process.pid}`);
  rmSync(migDir, { recursive: true, force: true });
  mkdirSync(join(migDir, "ai-context", "rules"), { recursive: true });
  writeFileSync(join(migDir, "AGENTS.md"), "# v4 AGENTS\n\nSOP-VERSION: 4.5\n", "utf8");
  writeFileSync(join(migDir, "ai-context", "rules", "frontend.md"), "# v4 frontend 规则\n\n重要内容\n", "utf8");
  writeFileSync(join(migDir, "ai-context", "rules", "workflow.md"), "# v4 workflow\n", "utf8");
  writeFileSync(join(migDir, "ai-context", "design-tokens.md"), "# tokens\n", "utf8");
  writeFileSync(join(migDir, "package.json"), JSON.stringify({ name: "mig-demo", version: "1.0.0" }), "utf8");

  const mig = join(kitDir, "skills/sop-init/scripts/migrate-v4-to-v5.mjs");
  const migRes = run(process.execPath, [mig, "--dry-run"], {
    cwd: migDir,
    env: { ...process.env, SOP_KIT_DIR: kitDir },
  });
  if (migRes.status !== 0) {
    fail(`迁移器 dry-run 失败：${(migRes.stderr || migRes.stdout || "").slice(0, 300)}`);
  } else {
    ok();
    if (!/ai-context\/rules/.test(migRes.stdout)) fail("迁移器未列出 rules 归档计划");
    else ok();
    if (!/保留 ai-context\/design-tokens\.md/.test(migRes.stdout)) fail("迁移器未保留 design-tokens.md");
    else ok();
  }

  // 关键回归点：dry-run 必须真的只读。
  // 早期实现把 scan-repo / gen-rules 直接指向项目目录，
  // 于是「预览计划」实际已经把 CODEBUDDY.md、rules/、scan.json、config.json 全写进去了。
  // 断言方式：全量文件快照 + 内容比对，比只查 archive 目录强得多。
  const snapshot = (dir) => {
    const out = {};
    const walkAll = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walkAll(p);
        else out[relative(migDir, p).replace(/\\/g, "/")] = readText(p) ?? "";
      }
    };
    walkAll(dir);
    return out;
  };
  const before = snapshot(migDir);
  run(process.execPath, [mig, "--dry-run"], { cwd: migDir, env: { ...process.env, SOP_KIT_DIR: kitDir } });
  const after = snapshot(migDir);

  const added = Object.keys(after).filter((k) => !(k in before));
  const changed = Object.keys(after).filter((k) => k in before && before[k] !== after[k]);
  if (added.length) {
    fail(`dry-run 修改了文件系统（新增 ${added.length} 个文件：${added.slice(0, 5).join("、")}）——dry-run 必须是只读的`);
  } else ok();
  if (changed.length) {
    fail(`dry-run 改写了已有文件（${changed.slice(0, 5).join("、")}）——dry-run 必须是只读的`);
  } else ok();

  rmSync(migDir, { recursive: true, force: true });
}

// ═══════════════════════════════════════════════════════════════════════════
// 9b. 目录形式规则必须被门禁识别
//   CodeBuddy 原生支持 .codebuddy/rules/<name>/RULE.mdc。
//   只扫一层的实现会把它判成「没有任何 .mdc 规则」FAIL，
//   而且常驻字符统计漏算——v5 最核心的减负指标直接失真。
// ═══════════════════════════════════════════════════════════════════════════
{
  const dirRuleDir = join(tmpdir(), `sop-kit-dirrule-${process.pid}`);
  rmSync(dirRuleDir, { recursive: true, force: true });
  mkdirSync(join(dirRuleDir, "src"), { recursive: true });
  mkdirSync(join(dirRuleDir, ".codebuddy", "rules", "my-baseline"), { recursive: true });
  writeFileSync(join(dirRuleDir, "package.json"), JSON.stringify({ name: "dirrule-demo", version: "1.0.0" }), "utf8");
  writeFileSync(join(dirRuleDir, "src", "a.ts"), "export const a = 1;\n", "utf8");
  writeFileSync(join(dirRuleDir, "CODEBUDDY.md"), "<!-- SOP-VERSION: 5.0 -->\n# 项目指引\n", "utf8");
  writeFileSync(
    join(dirRuleDir, ".codebuddy", "rules", "my-baseline", "RULE.mdc"),
    "---\ndescription: 人工基线\nalwaysApply: true\n---\n# 人工写的铁律\n- 金额只用整数分\n",
    "utf8"
  );
  mkdirSync(join(dirRuleDir, "scripts", "lib"), { recursive: true });
  cpSync(join(kitDir, "skills/sop-init/scripts/sop-check.mjs"), join(dirRuleDir, "scripts", "sop-check.mjs"));
  cpSync(join(kitDir, "skills/sop-init/scripts/lib/scan-lib.mjs"), join(dirRuleDir, "scripts", "lib", "scan-lib.mjs"));

  const r = JSON.parse(run(process.execPath, [join(dirRuleDir, "scripts", "sop-check.mjs"), "--json"], { cwd: dirRuleDir }).stdout || "{}");
  if ((r.fails || []).some((f) => /没有任何 .mdc 规则/.test(f))) {
    fail("门禁把目录形式的规则判成「没有任何 .mdc 规则」");
  } else ok();
  if ((r.fails || []).some((f) => /缺少必要规则文件/.test(f))) {
    fail("门禁把目录形式的 baseline 判成「缺少必要规则」");
  } else ok();
  if ((r.metrics || {}).rulesFileCount !== 1) {
    fail(`门禁未统计到目录形式规则（rulesFileCount=${(r.metrics || {}).rulesFileCount}，应为 1）`);
  } else ok();
  if (!((r.metrics || {}).rulesChars > 0)) {
    fail("门禁未把目录形式规则计入常驻字符统计（减负指标失真）");
  } else ok();

  // gen-rules 必须识别目录形式的人工规则，不能盖在它的职责位上
  const scanR = run(process.execPath, [join(kitDir, "skills/sop-init/scripts/scan-repo.mjs")], { cwd: dirRuleDir });
  if (scanR.status !== 0) {
    fail(`scan-repo 在目录形式样本上失败：${(scanR.stderr || scanR.stdout || "").slice(0, 200)}`);
  } else {
    const genR = run(process.execPath, [join(kitDir, "skills/sop-init/scripts/gen-rules.mjs"), "--out", dirRuleDir], { cwd: dirRuleDir });
    if (genR.status !== 0) {
      fail(`gen-rules 在目录形式样本上失败：${(genR.stderr || genR.stdout || "").slice(0, 200)}`);
    } else {
      const humanRule = join(dirRuleDir, ".codebuddy", "rules", "my-baseline", "RULE.mdc");
      const humanText = readText(humanRule) || "";
      if (!humanText.includes("金额只用整数分")) {
        fail("gen-rules 覆盖了目录形式的人工规则");
      } else ok();
      if (!existsSync(join(dirRuleDir, ".codebuddy", "rules", "baseline.auto.mdc"))) {
        fail("gen-rules 未把脚本稿另存为 *.auto.mdc（人工规则存在时应避让）");
      } else ok();
    }
  }

  rmSync(dirRuleDir, { recursive: true, force: true });
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. 减负指标（防止倒退）
// ═══════════════════════════════════════════════════════════════════════════
{
  const rules = walk(join(kitDir, "skills/sop-work/principles")).filter((p) => p.endsWith(".md"));
  const playbooks = walk(join(kitDir, "skills/sop-work/playbooks")).filter((p) => p.endsWith(".md"));
  const ruleChars = rules.reduce((s, p) => s + readText(p).length, 0);
  const pbChars = playbooks.reduce((s, p) => s + readText(p).length, 0);

  if (rules.length < 12) fail(`原则数量 ${rules.length} < 12，覆盖不足`);
  else ok();

  if (playbooks.length < 4) fail(`剧本数量 ${playbooks.length} < 4`);
  else ok();

  for (const p of rules) {
    const n = readText(p).length;
    if (n > 400) fail(`原则 ${relative(kitDir, p)} 体量 ${n} > 400——应保持微型`);
  }
  ok();

  if (ruleChars + pbChars > 12000) fail(`sop-work 总体量 ${ruleChars + pbChars} > 12000，减负目标未达成`);
  else ok();

  const tplRoot = join(kitDir, "skills/sop-init-frontend/templates");
  if (existsSync(tplRoot)) {
    const tpls = walk(tplRoot).filter((p) => p.endsWith(".template"));
    if (tpls.length > 25) warn(`v4 模板仍有 ${tpls.length} 个——迁移完成后应清理`);
    else ok();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. 兼容层：v4 入口存在且标记废弃
// ═══════════════════════════════════════════════════════════════════════════
{
  const legacy = readText(join(kitDir, "skills/sop-init-frontend/SKILL.md")) || "";
  if (!/废弃/.test(legacy)) fail("sop-init-frontend 未标记废弃");
  else ok();
  if (!/sop-init/.test(legacy)) fail("v4 入口未指向 sop-init");
  else ok();
}

// 清理沙箱
rmSync(sandbox, { recursive: true, force: true });

// ── 输出 ────────────────────────────────────────────────────────────────────
console.log("── kit 自检 v" + KIT_VERSION + " ──");
console.log(`  通过 ${pass} 项，失败 ${fails.length} 项，警告 ${warns.length} 项`);
if (fails.length) {
  console.log("");
  console.log("  FAIL:");
  for (const f of fails) console.log("    ✘ " + f);
}
if (warns.length) {
  console.log("");
  console.log("  WARN:");
  for (const w of warns) console.log("    ⚠ " + w);
}
console.log("");
process.exit(fails.length ? 1 : 0);
