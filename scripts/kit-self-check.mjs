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
import { join, relative, basename } from "node:path";
import { pathToFileURL } from "node:url";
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
function readJSON(p) { try { return JSON.parse(readText(p) || "{}"); } catch { return {}; } }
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
// 0. 静态卫生：死代码与二进制污染
// ═══════════════════════════════════════════════════════════════════════════
// 这类问题不会被任何行为测试抓到——脚本照常跑通，只是白占一份认知负担。
// 但它们有真实代价：
//   · 未使用的 import/变量 → AI 读源码时被误导，以为那段逻辑有用。
//   · NUL 字节 → git 视文件为二进制，改动永远只显示 "Binary files differ"，
//     无法 review、无法 blame、无法定位是哪一行改的。
//     实测：scan-lib.mjs 曾用 NUL 当正则替换的哨兵，代价是这个文件在 git
//     里彻底不可 review——改一行也只能重写整个文件。
//
// 扫描范围：sop-init/scripts、scripts、templates/hooks 下的 .mjs。
//   刻意**不含** skills/sop-init-frontend/_archive/——那是 v4 历史快照，
//   不参与安装、不该被维护。扫它会诱导人去改归档，反而破坏归档的意义。
{
  const scriptFiles = [
    ...walk(join(kitDir, "skills", "sop-init", "scripts")),
    ...walk(join(kitDir, "scripts")),
    ...walk(join(kitDir, "templates", "hooks")),
  ].filter((f) => f.endsWith(".mjs"));

  for (const f of scriptFiles) {
    const rel = relative(kitDir, f).replace(/\\/g, "/");
    const src = readText(f) || "";

    // 0.1 不得含 NUL 字节（会让 git/grep 把源码当二进制）
    const nul = Buffer.from(src, "utf8").filter((b) => b === 0).length;
    if (nul > 0) fail(`${rel} 含 ${nul} 个 NUL 字节——git/grep 会视其为二进制，改动无法 review`);
    else ok();

    // 0.2 不得有未使用的具名 import
    const importRe = /import\s*\{([^}]+)\}\s*from\s*["'][^"']+["']/g;
    let im;
    while ((im = importRe.exec(src))) {
      for (const raw of im[1].split(",")) {
        const name = raw.trim().split(/\s+as\s+/).pop()?.trim();
        if (!name) continue;
        // 出现次数 <= 1 表示只有 import 本身用到它
        const uses = (src.match(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g")) || []).length;
        if (uses <= 1) fail(`${rel} 导入了未使用的 ${name}`);
        else ok();
      }
    }

    // 0.3 不得有声明后从未使用的顶层变量
    //     只查「单行 const/let = 简单值」这种最确定的形态，避免误报。
    const declRe = /^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/gm;
    let dm;
    while ((dm = declRe.exec(src))) {
      const name = dm[1];
      const uses = (src.match(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g")) || []).length;
      if (uses <= 1) fail(`${rel} 声明了未使用的顶层变量 ${name}`);
      else ok();
    }

    // 0.4 不得有未使用的**非导出**顶层函数
    //     只查 function 声明（不查箭头函数——箭头函数常被当作值传递，
    //     静态判断不可靠）。export function 一律跳过：它对外暴露，
    //     可能被本仓库其他文件导入使用（本文件内只出现 1 次是正常的）。
    //     实测：漏掉这一条会漏掉 scan-lib.mjs 里的 stripLineComment——
    //     一个从未被调用的导出函数，纯靠 import/变量两条规则抓不到。
    const funcRe = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm;
    let fm;
    while ((fm = funcRe.exec(src))) {
      const name = fm[1];
      const uses = (src.match(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g")) || []).length;
      if (uses <= 1) fail(`${rel} 声明了未使用的顶层函数 ${name}`);
      else ok();
    }
  }
}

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
  { file: "skills/sop-init-frontend/SKILL.md", re: /SOP-VERSION:\s*([\d.]+)/ },
];
for (const v of versionSources) {
  const t = readText(join(kitDir, v.file));
  if (!t) { fail(`无法读取 ${v.file}`); continue; }
  const m = t.match(v.re);
  if (!m) fail(`${v.label || v.file} 缺少版本声明`);
  else if (m[1] !== KIT_VERSION) fail(`${v.label || v.file} 版本为 ${m[1]}，应为 ${KIT_VERSION}`);
  else ok();
}

// install.sh 不再硬编码版本号（v4.5 写死 "v4.5"，仓库升到 v5.0 后仍对外宣称 v4.5）。
// 改为运行时从 SOP-VERSION 派生——所以这里断言的是「没有硬编码」，而不是「硬编码且正确」。
{
  const sh = readText(join(kitDir, "scripts/install.sh")) || "";
  // 文件头若仍声明版本，必须与 KIT_VERSION 一致（防止有人加回硬编码却忘了同步）
  const hardcoded = sh.match(/^#\s*fe-sop-kit 互动式安装脚本\s+v([\d.]+)/m);
  if (hardcoded) {
    if (hardcoded[1] !== KIT_VERSION) fail(`install.sh 文件头硬编码版本 ${hardcoded[1]}，应为 ${KIT_VERSION}`);
    else ok();
  } else ok(); // 期望状态：不硬编码

  // 必须真的从 SOP-VERSION 派生，而不是删掉版本显示
  if (!/SOP-VERSION:\s*\[0-9\.\]\+/.test(sh)) fail("install.sh 未从 SOP-VERSION 派生版本号");
  else ok();
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. 行为测试：真跑 install.sh 到沙箱 HOME，断言实际磁盘结果
//    （v4.5 时期这里只是 grep 源码里的 "sop-work" 字样——写了字样不等于装得上）
// ═══════════════════════════════════════════════════════════════════════════
const installSh = readText(join(kitDir, "scripts/install.sh")) || "";
const skillDirs = readdirSync(join(kitDir, "skills")).filter((d) =>
  statSync(join(kitDir, "skills", d)).isDirectory()
);

// 3.1 skills/ 下的每个目录都必须在 install.sh 的 SELF_SKILLS 列表里。
//     反向也成立：列表里不能有 skills/ 下不存在的目录（否则是幽灵条目）。
{
  const listMatch = installSh.match(/SELF_SKILLS=\(([\s\S]*?)\)/);
  if (!listMatch) {
    fail("install.sh 缺少 SELF_SKILLS 列表");
  } else {
    const listed = [...listMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    for (const d of skillDirs) {
      if (!listed.includes(d)) fail(`skills/${d} 未被 install.sh 收录——装不上`);
      else ok();
    }
    for (const l of listed) {
      if (!skillDirs.includes(l)) fail(`install.sh 收录了不存在的 Skill：${l}`);
      else ok();
    }
  }
}

// 3.2 真跑一遍安装
const installSandbox = join(tmpdir(), `sop-kit-install-test-${process.pid}`);
{
  rmSync(installSandbox, { recursive: true, force: true });
  mkdirSync(join(installSandbox, ".workbuddy", "skills"), { recursive: true });

  // 预置两个「应该被清掉」的残留：
  //   - ui-skill-router：已从 kit 移除，升级后仍留在用户级目录里 → AI 会读到废弃模板
  //   - sop-work/OLD-LEFTOVER.md：版本碎片（cp -R 是合并复制，不删就会残留）
  mkdirSync(join(installSandbox, ".workbuddy", "skills", "ui-skill-router"), { recursive: true });
  writeFileSync(join(installSandbox, ".workbuddy", "skills", "ui-skill-router", "SKILL.md"),
    "已废弃的调度器\n", "utf8");
  mkdirSync(join(installSandbox, ".workbuddy", "skills", "sop-work"), { recursive: true });
  writeFileSync(join(installSandbox, ".workbuddy", "skills", "sop-work", "OLD-LEFTOVER.md"),
    "旧版残留\n", "utf8");

  const sh = process.platform === "win32" ? "bash" : "bash";
  const res = run(sh, [join(kitDir, "scripts/install.sh"), "workbuddy"], {
    cwd: kitDir,
    env: { ...process.env, HOME: installSandbox, USERPROFILE: installSandbox },
    input: "4\n", // 选「跳过官方 Skill」，避免打印外部安装命令
  });
  const out = (res.stdout || "") + (res.stderr || "");

  if (res.status !== 0) fail(`install.sh 在沙箱执行失败（退出码 ${res.status}）：${out.slice(0, 300)}`);
  else ok();

  const installedRoot = join(installSandbox, ".workbuddy", "skills");

  // 每个自有 Skill 都要真的装上
  for (const d of skillDirs) {
    if (existsSync(join(installedRoot, d, "SKILL.md"))) ok();
    else fail(`install.sh 执行后 ~/.workbuddy/skills/${d}/SKILL.md 不存在——装不上`);
  }

  // 已移除的 Skill 必须被主动清理，而不是留在那儿等 AI 去读
  if (existsSync(join(installedRoot, "ui-skill-router"))) {
    fail("ui-skill-router 残留未被清理——AI 扫描用户级 Skill 时会读到已废弃的调度器");
  } else ok();

  // 版本碎片必须清掉
  if (existsSync(join(installedRoot, "sop-work", "OLD-LEFTOVER.md"))) {
    fail("sop-work 里的旧版残留文件未被清理——cp -R 是合并复制，残留的废弃模板比没升级更危险");
  } else ok();

  // v4 历史归档不该装进用户级目录（归档里的 v4 模板含已废弃内容）
  if (existsSync(join(installedRoot, "sop-init-frontend", "_archive"))) {
    fail("_archive 被装进了用户级目录——v4 历史归档（含废弃模板）会干扰 AI");
  } else ok();

  // 对外显示的版本必须是真的（v4.5 曾印 "v4.5" 而仓库已是 v5.0）
  if (!out.includes(`fe-sop-kit v${KIT_VERSION}`)) {
    fail(`install.sh 输出未显示正确版本 v${KIT_VERSION}：${out.slice(0, 200)}`);
  } else ok();

  // 溯源信息要真的写进安装产物
  for (const s of ["sop-init", "sop-init-frontend"]) {
    const ks = readJSON(join(installedRoot, s, "kit-source.json"));
    if (!ks.version) fail(`${s} 缺少 kit-source.json 版本信息`);
    else if (ks.version !== KIT_VERSION) fail(`${s} kit-source.json 版本为 ${ks.version}，应为 ${KIT_VERSION}`);
    else ok();
  }

  rmSync(installSandbox, { recursive: true, force: true });
}

// 3.3 畸形 HOME 必须被拒绝。
//     实测事故：HOME 若是盘符形态（含被吃掉反斜杠的 C:\Users\xxx → C:/Users/xxx），
//     mkdir -p "$HOME/..." 会在**当前目录**造出畸形目录树——本仓库就曾留下过
//     C:Usersdianshang/ 这种垃圾。守卫必须让它明确报错退出。
//     注意：MSYS 只在**进程启动时**转换 env 里的盘符路径，所以从 Node 传 env
//     会先被转成 /c/... 而绕过守卫。真实用户从终端跑 bash 时 HOME 是原样的，
//     因此这里必须用 bash 包一层来设置 HOME，才能复现真实路径。
{
  const junkSandbox = join(tmpdir(), `sop-kit-badhome-${process.pid}`);
  rmSync(junkSandbox, { recursive: true, force: true });
  mkdirSync(junkSandbox, { recursive: true });
  // 盘符形态 HOME：这正是产出 C:Usersdianshang/ 垃圾的那一类
  const badHome = "C:Usersdianshang";
  const shPath = join(kitDir, "scripts/install.sh").replace(/\\/g, "/");
  const res = run("bash", ["-c", `HOME='${badHome}' bash '${shPath}' workbuddy <<< 4`], {
    cwd: junkSandbox,
  });
  const out = (res.stdout || "") + (res.stderr || "");

  if (res.status === 0) {
    fail(`install.sh 接受了畸形 HOME（${badHome}）并继续执行——会在当前目录造出垃圾目录树`);
  } else ok();

  if (!/HOME/.test(out)) fail("畸形 HOME 的报错信息未提及 HOME，用户不知道该改什么");
  else ok();

  // 当前目录不能被污染
  const junk = readdirSync(junkSandbox).filter((n) => /^[A-Za-z]:/.test(n) || n.includes("Users") || n.startsWith(badHome));
  if (junk.length) {
    fail(`畸形 HOME 在当前目录留下了垃圾：${junk.join("、")}`);
  } else ok();

  rmSync(junkSandbox, { recursive: true, force: true });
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
  const tsxPath = join(sandbox, "src", "components", "Button.tsx");
  const cssOrig = readText(cssPath);
  const tsxOrig = readText(tsxPath);
  const cssWithExtra = cssOrig + "\n.d { color: #123456; }\n";
  writeFileSync(cssPath, cssWithExtra, "utf8");
  const withNew = JSON.parse(run(process.execPath, [projectChecker, "--json"], { cwd: sandbox }).stdout || "{}");
  // 新增必须判 FAIL，不能只是 WARN。
  // README 承诺「只挡新增，不挡存量」——若新增只是 WARN，
  // 它就会被接受，这正是 v4「WARN 属已知接受项」的病根。
  // 基线机制的全部意义就是让「新增」可精确识别并拦住。
  const newFails = (withNew.fails || []).filter((f) => /比基线多/.test(f));
  if (!newFails.length) {
    fail("新增违规未触发「比基线多」——且必须判 FAIL 而非 WARN（否则会被接受，等于没有门禁）");
  } else ok();

  // 单向棘轮：新增时基线**不得**自动上调。
  // 自动上调 = 自动把新增接受为存量 = 门禁自我解除武装，
  // 这正是 v4「告警被接受 → 等于没有告警」的病根。
  const baseAfterUp = readJSON(join(sandbox, ".sop", "baseline.json")) || {};
  const baseTotal = Number(baseAfterUp.totalColorCount);
  const curTotal = Number((withNew.metrics || {}).totalColorCountCurrent);
  if (curTotal > baseTotal && baseTotal !== Number((withNew.metrics || {}).totalColorCountBaseline)) {
    fail("新增违规后基线被自动上调——自动接受新增等于门禁失效");
  } else if (baseTotal > curTotal) {
    fail("基线被自动下调但当前并未下降——棘轮方向反了");
  } else ok();

  writeFileSync(cssPath, cssOrig, "utf8");

  // 自动收敛：清理掉色值后，不带 --refresh 也应把基线降下来。
  // README 承诺「低于基线 → 自动收敛基线」；若不自动，
  // 团队清理了成果却仍被旧基线保护——清理等于白做。
  //
  // 构造方式：先把含额外色值的版本刷进基线（让基线高于当前），
  // 再删掉它们，制造真实下降。
  // CSS 和 TSX 都动——只有 style 降而 code 不降的话，
  // 「分项同步」这个断言就没有区分度，坏了也测不出来。
  const tsxWithExtra = tsxOrig + `\nexport const X = <i className="bg-[#abcdef]" />;\n`;
  writeFileSync(cssPath, cssWithExtra, "utf8");
  writeFileSync(tsxPath, tsxWithExtra, "utf8");
  run(process.execPath, [projectChecker, "--refresh"], { cwd: sandbox });
  const baseBefore = readJSON(join(sandbox, ".sop", "baseline.json")) || {};
  const totalBefore = Number(baseBefore.totalColorCount);
  writeFileSync(cssPath, cssOrig, "utf8");
  writeFileSync(tsxPath, tsxOrig, "utf8");
  const convergeRun = run(process.execPath, [projectChecker, "--json"], { cwd: sandbox });
  const convergeRes = JSON.parse(convergeRun.stdout || "{}");
  const baseAfter = readJSON(join(sandbox, ".sop", "baseline.json")) || {};
  const totalAfter = Number(baseAfter.totalColorCount);
  if (!(convergeRes.metrics || {}).baselineConverged) {
    fail(`存量下降后基线未自动收敛（${totalBefore} → ${totalAfter}）——README 承诺的「低于基线自动收敛」未实现`);
  } else ok();
  if (!(totalAfter < totalBefore)) {
    fail(`基线未下降（${totalBefore} → ${totalAfter}）——收敛必须让数字变小`);
  } else ok();

  // 三个字段必须同步收敛，且内部自洽（style + code === total）。
  // 只改 total 会让基线自相矛盾：total 降了但分项停在旧值，
  // 下次对比拿分项算出来的数和 total 对不上。
  //
  // 判定口径：分项必须跟着降（不能停在旧值），
  // 且降后的分项和必须等于降后的 total。
  const styleBefore = Number(baseBefore.styleColorCount);
  const codeBefore = Number(baseBefore.codeColorCount);
  const styleAfter = Number(baseAfter.styleColorCount);
  const codeAfter = Number(baseAfter.codeColorCount);
  if (styleAfter > styleBefore || codeAfter > codeBefore) {
    fail(`基线分项未同步收敛（style ${styleBefore} → ${styleAfter}，code ${codeBefore} → ${codeAfter}）——分项不能比旧值大`);
  } else ok();
  if (styleAfter + codeAfter !== totalAfter) {
    fail(`基线内部不自洽：style(${styleAfter}) + code(${codeAfter}) ≠ total(${totalAfter})`);
  } else ok();
  // 前提检查：两个分项必须真的都降了，否则上面的断言恒真。
  if (!(styleAfter < styleBefore) || !(codeAfter < codeBefore)) {
    fail(`测试前提不成立：style ${styleBefore}→${styleAfter}、code ${codeBefore}→${codeAfter}，分项同步断言会恒真，测不出问题`);
  } else ok();

  // --refresh --json 的 stdout 必须是纯 JSON。
  // 曾经直接 console.log 刷屏，导致 JSON.parse 失败——
  // CI 脚本和 hook 都按 JSON 消费这个输出。
  const refreshJson = run(process.execPath, [projectChecker, "--refresh", "--json"], { cwd: sandbox });
  try {
    JSON.parse(refreshJson.stdout || "");
    ok();
  } catch (e) {
    fail(`--refresh --json 的 stdout 不是纯 JSON：${(refreshJson.stdout || "").slice(0, 120)}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 8b-2. 存量债账本（debt.mdc）与实际必须一致
//
// 背景：debt.mdc 是「给人看的存量账本」，.sop/baseline.json 是「机器判回归用的基线」。
// 两者是同一份现实的两处投影。
//
// v5.0 的缺陷：gen-rules 从 scan.json 渲染 debt.mdc（一次性快照），
// sop-check --refresh 只更新 baseline.json，从不回头改 debt.mdc。
// 于是代码改了、基线自动收敛了，账本却永远停在生成那一刻。
// air-chat 实测账本写 87 处 console，门禁实测 84 处。
//
// 为什么必须 FAIL：会骗人的账本比没有账本更糟——
// 人和 AI 都拿它当判断依据（"还剩 87 处，清理压力不大"），而它已经不准了。
// ═══════════════════════════════════════════════════════════════════════════
{
  const debtPath = join(sandbox, ".codebuddy", "rules", "debt.mdc");

  // 前提：沙箱里必须有 console 和 any，否则「代码熵」区块根本不会被渲染
  // （renderDebtSections 在两个数都为 0 时不产出该区块），
  // 账本里就找不到 console 数字，下面的断言会恒失败。
  // 造一处 console + 一处 any，写进真实的源码文件。
  const btnPath = join(sandbox, "src", "components", "Button.tsx");
  const btnOrig = readText(btnPath);
  writeFileSync(btnPath,
    btnOrig + `\nexport function debug(): void {\n  console.log("x");\n  const y: any = 1;\n  void y;\n}\n`, "utf8");

  const debtOrig = readText(debtPath);

  // --refresh 必须同步账本，且账本数字必须与基线一致。
  run(process.execPath, [projectChecker, "--refresh"], { cwd: sandbox });
  const afterRefresh = readText(debtPath);
  const baseNow = readJSON(join(sandbox, ".sop", "baseline.json")) || {};
  if (!/- `console\.\*`：\d+ 处/.test(afterRefresh)) {
    fail("--refresh 后账本里找不到 console 数字——账本同步没生效");
  } else ok();

  // 前提检查：基线里 console 必须 > 0，否则下面的对比没有区分度。
  if (!(Number(baseNow.consoleCount) > 0)) {
    fail(`测试前提不成立：基线 console=${baseNow.consoleCount}，应为正数`);
  } else ok();

  // 账本数字必须等于基线数字（同一份现实的两处投影）。
  const ledgerConsole = Number((/`console\.\*`：(\d+) 处/.exec(afterRefresh) || [])[1]);
  if (ledgerConsole !== Number(baseNow.consoleCount)) {
    fail(`账本 console(${ledgerConsole}) 与基线(${baseNow.consoleCount}) 不一致——两处投影必须同源`);
  } else ok();

  // 账本比现实乐观（写少了）→ 必须 FAIL。
  // 这是 v4 的老毛病：账面好看，实际在烂。
  const optimistic = afterRefresh.replace(/- `console\.\*`：\d+ 处/, "- `console.*`：0 处");
  writeFileSync(debtPath, optimistic, "utf8");
  const optRes = JSON.parse(run(process.execPath, [projectChecker, "--json"], { cwd: sandbox }).stdout || "{}");
  if (!(optRes.fails || []).some((f) => /存量债账本/.test(f))) {
    fail("账本比现实乐观（数字写少）未判 FAIL——文档在骗人却无人拦截");
  } else ok();

  // 账本比现实悲观（写多了）→ 也必须 FAIL。
  // 会让人误以为还欠着债，白花清理成本。
  const pessimistic = afterRefresh.replace(/- `console\.\*`：\d+ 处/, "- `console.*`：999 处");
  writeFileSync(debtPath, pessimistic, "utf8");
  const pessRes = JSON.parse(run(process.execPath, [projectChecker, "--json"], { cwd: sandbox }).stdout || "{}");
  if (!(pessRes.fails || []).some((f) => /存量债账本/.test(f))) {
    fail("账本比现实悲观（数字写多）未判 FAIL");
  } else ok();

  // 两个方向都要判 FAIL，不能只拦一个——
  // 只拦乐观方向的话，「账本过期」这个状态照样会长期存在并误导人。
  const optFails = (optRes.fails || []).filter((f) => /存量债账本/.test(f)).length;
  const pessFails = (pessRes.fails || []).filter((f) => /存量债账本/.test(f)).length;
  if (!optFails || !pessFails) {
    fail(`账本校验只覆盖了一个方向（乐观 ${optFails} 条 / 悲观 ${pessFails} 条）`);
  } else ok();

  // 人工补充的内容必须原样保留（账本不是脚本的私产）。
  writeFileSync(debtPath, afterRefresh + "\n## 人工备注\n\n这段是人写的，刷新时不能丢。\n", "utf8");
  run(process.execPath, [projectChecker, "--refresh"], { cwd: sandbox });
  const keptNote = readText(debtPath);
  if (!/这段是人写的，刷新时不能丢。/.test(keptNote)) {
    fail("--refresh 同步账本时把人工补充的内容弄丢了");
  } else ok();

  // 补区块不能引入连续空行。
  // 实测踩过：填内容时没吃掉标题后原有的占位空行，
  // 结果账本里出现 3 个连续空行——纯 diff 噪声，没人看得出问题。
  const noBlankRun = !/\n\n\n/.test(keptNote);
  if (!noBlankRun) {
    fail("--refresh 补区块后产生了连续空行——diff 噪声，且说明补区块逻辑没吃掉原有占位空行");
  } else ok();

  // 「文末追加区块」这条路径必须单独测。
  //
  // 上一条断言在多数情况下测不到这条路径——因为账本里本来就有色值区块，
  // 不会触发追加。而追加路径的坑恰恰在这里：
  // split 之后原文末尾的换行会变成一个空元素，
  // 若不剥干净就 push("")，会多出一个空行。
  //
  // 构造方式：用**干净的原图**——只删掉两个区块的正文（连同它们前面的空行），
  // 不能留下残余空行，否则测到的连续空行是构造出来的，不是 refresh 造成的。
  const ciOnly = afterRefresh
    .replace(/\n## 硬编码色值\n[\s\S]*?(?=\n## )/, "")
    .replace(/\n## 代码熵\n[\s\S]*?(?=\n## )/, "");
  if (/\n\n\n/.test(ciOnly)) {
    fail("测试构造有误：裁剪后的账本自带连续空行，测的不是 refresh 的问题");
  } else ok();
  writeFileSync(debtPath, ciOnly, "utf8");
  run(process.execPath, [projectChecker, "--refresh"], { cwd: sandbox });
  const appended = readText(debtPath);
  if (/\n\n\n/.test(appended)) {
    fail(`文末追加区块后产生了连续空行：${JSON.stringify(appended.match(/.{30}\n\n\n.{30}/s))}`);
  } else ok();
  if (!/- `console\.\*`：\d+ 处/.test(appended)) {
    fail("文末追加路径没有补上代码熵区块");
  } else ok();
  if (!/\| \*\*合计\*\* \| \*\*\d+\*\* \|/.test(appended)) {
    fail("文末追加路径没有补上色值表");
  } else ok();

  // 直接测 updateDebtNumbers 的两个补区块路径。
  //
  // 为什么不用 refresh 间接测：
  //   refresh 只在「现状与账本不匹配」时才走补区块路径，
  //   而沙箱里账本与代码恰好一致 → 那条路径根本不会被触发。
  //   变异测试证实了这一点：破坏补区块的逻辑，自检仍然全绿。
  //
  // 所以这里直接调函数，构造三种输入：
  //   a) 区块标题在、内容行缺 → 就地填入（不得另起同名章节）
  //   b) 整块都没有 → 文末追加
  //   c) 完整区块 → 只替换数字
  // 三种都必须：无连续空行、无重复标题、console 数字正确。
  const libPath = join(kitDir, "skills", "sop-init", "scripts", "lib", "scan-lib.mjs");
  // ESM 的 import 必须是 file:// URL——Windows 上直接给绝对路径会报
  // ERR_UNSUPPORTED_ESM_URL_SCHEME。用 pathToFileURL 转一下。
  const libUrl = pathToFileURL(libPath).href;
  const probe = `
    import { updateDebtNumbers } from ${JSON.stringify(libUrl)};
    const d = { styleColorCount: 108, codeColorCount: 25, totalColorCount: 133, consoleCount: 84, anyCount: 49 };
    const cases = {
      fill: "# t\\n\\n## 代码熵\\n\\n\\n## 强制层\\n\\n**x**\\n",
      append: "# t\\n\\n## 强制层\\n\\n**x**\\n",
      intact: "# t\\n\\n## 代码熵\\n\\n- \\\`console.*\\\`：5 处\\n- \\\`any\\\`：3 处\\n\\n## 强制层\\n\\n**x**\\n",
    };
    const out = {};
    for (const [k, v] of Object.entries(cases)) out[k] = updateDebtNumbers(v, d);
    process.stdout.write(JSON.stringify(out));
  `;
  const probeFile = join(sandbox, "probe-debt.mjs");
  writeFileSync(probeFile, probe, "utf8");
  const probeRun = run(process.execPath, [probeFile], { cwd: sandbox });
  let probeOut = {};
  try { probeOut = JSON.parse(probeRun.stdout || "{}"); } catch {}
  for (const [name, text] of Object.entries(probeOut)) {
    if (typeof text !== "string") {
      fail(`updateDebtNumbers 探针未返回 ${name} 的结果`);
      continue;
    }
    if (/\n\n\n/.test(text)) {
      fail(`updateDebtNumbers(${name}) 产生了连续空行`);
    }
    if ((text.match(/^## 代码熵$/gm) || []).length > 1) {
      fail(`updateDebtNumbers(${name}) 产生了重复的「## 代码熵」标题`);
    }
    if (!/- `console\.\*`：84 处/.test(text)) {
      fail(`updateDebtNumbers(${name}) 没有正确写入 console 数字`);
    }
    // 标题在但内容行缺 → 读者以为这块是干净的（漏项比数字错更危险）。
    // 变异测试证实这条必须有：把「就地填入」整个禁掉后，
    // 标题仍在、内容消失，而「重复标题」断言抓不到（因为没有重复）。
    //
    // 注意：search() 返回的是相对偏移，必须加回基准位置，
    // 否则切出来的 section 只有两个字符（曾因此让这条断言恒真）。
    const titleIdx = text.indexOf("## 代码熵");
    if (titleIdx >= 0) {
      const rest = text.slice(titleIdx + "## 代码熵".length);
      const rel = rest.search(/\n## /);
      const section = rel >= 0 ? rest.slice(0, rel) : rest;
      if (!/- `console\.\*`/.test(section)) {
        fail(`updateDebtNumbers(${name}) 的「## 代码熵」标题下没有内容行——读者会以为这块是干净的`);
      }
    }
  }
  if (Object.keys(probeOut).length === 3) ok(); else fail("updateDebtNumbers 探针未覆盖三种场景");
  rmSync(probeFile, { force: true });

  // 补区块不能产生重复标题。
  // 「## 代码熵」出现两次 = 一个空的 + 一个满的，读者会看到两个同名章节。
  const entropyTitles = (keptNote.match(/^## 代码熵$/gm) || []).length;
  if (entropyTitles > 1) {
    fail(`账本里出现了 ${entropyTitles} 个「## 代码熵」标题——补区块时另起了同名章节`);
  } else ok();

  // 缺区块的场景：标题在但内容行被删 → refresh 必须就地补上，
  // 而不是另起一个同名章节（那样会得到「空标题 + 满标题」两份）。
  const gutted = afterRefresh.replace(/-\s*`console\.\*`：[^\n]*\n/, "").replace(/-\s*`any`：[^\n]*\n/, "");
  writeFileSync(debtPath, gutted, "utf8");
  run(process.execPath, [projectChecker, "--refresh"], { cwd: sandbox });
  const refilled = readText(debtPath);
  if (!/- `console\.\*`：\d+ 处/.test(refilled)) {
    fail("账本缺内容行时 refresh 没补上——读者会以为这块是干净的（漏项比数字错更危险）");
  } else ok();
  if ((refilled.match(/^## 代码熵$/gm) || []).length > 1) {
    fail("缺内容行时 refresh 另起了同名章节，而不是就地补");
  } else ok();

  // 同步必须幂等：连跑两次 refresh，账本内容不变。
  const once = readText(debtPath);
  run(process.execPath, [projectChecker, "--refresh"], { cwd: sandbox });
  if (readText(debtPath) !== once) {
    fail("账本同步不幂等——连跑两次 --refresh 内容会变");
  } else ok();

  // refresh 之后门禁必须通过（不能出现「刚刷新完就报账本不一致」的自相矛盾）。
  const afterSync = JSON.parse(run(process.execPath, [projectChecker, "--json"], { cwd: sandbox }).stdout || "{}");
  if ((afterSync.fails || []).some((f) => /存量债账本/.test(f))) {
    fail("--refresh 同步账本后仍判账本不一致——自相矛盾");
  } else ok();

  writeFileSync(debtPath, debtOrig, "utf8");
  writeFileSync(btnPath, btnOrig, "utf8");
  // 沙箱源码恢复后，基线与账本需一并回退，否则后续测试会带着脏状态跑。
  run(process.execPath, [projectChecker, "--refresh"], { cwd: sandbox });
}

// ═══════════════════════════════════════════════════════════════════════════
// 8c. 基线必须入库（否则 CI 永远红）
//
// 背景：.sop/ 里有两个文件，性质完全不同——
//   scan.json    机器产物，随时可重新生成 → 应该忽略
//   baseline.json 团队共享的存量契约     → 必须入库
//
// 如果整个 .sop/ 被 gitignore：CI 全新检出拿不到 baseline.json，
// 于是所有存量全部裸报 → --strict 退出码 1 → 流水线永远红。
// 团队的唯一出路是关掉检查——这正是 v4「检查形同虚设」的重演。
// ═══════════════════════════════════════════════════════════════════════════
{
  const giDir = join(tmpdir(), `sop-kit-gitignore-${process.pid}`);
  rmSync(giDir, { recursive: true, force: true });
  mkdirSync(join(giDir, "src", "styles"), { recursive: true });
  mkdirSync(join(giDir, ".codebuddy", "rules"), { recursive: true });
  mkdirSync(join(giDir, "scripts", "lib"), { recursive: true });
  writeFileSync(join(giDir, "package.json"), JSON.stringify({ name: "gi-demo", version: "1.0.0" }), "utf8");
  writeFileSync(join(giDir, "CODEBUDDY.md"), "<!-- SOP-VERSION: 5.0 -->\n# 项目指引\n", "utf8");
  writeFileSync(join(giDir, ".codebuddy", "rules", "baseline.mdc"), "---\ndescription: t\nalwaysApply: true\n---\n# t\n", "utf8");
  writeFileSync(join(giDir, "src", "styles", "app.css"), ".a { color: #ff0000; }\n", "utf8");
  cpSync(join(kitDir, "skills/sop-init/scripts/sop-check.mjs"), join(giDir, "scripts", "sop-check.mjs"));
  cpSync(join(kitDir, "skills/sop-init/scripts/lib/scan-lib.mjs"), join(giDir, "scripts", "lib", "scan-lib.mjs"));

  const giChecker = join(giDir, "scripts", "sop-check.mjs");

  // 场景 A：.sop/ 整个被忽略 → 基线视为未入库 → 必须 FAIL
  writeFileSync(join(giDir, ".gitignore"), ".sop/\n", "utf8");
  run("git", ["init", "-q"], { cwd: giDir });
  const rA = JSON.parse(run(process.execPath, [giChecker, "--json"], { cwd: giDir }).stdout || "{}");
  if ((rA.fails || []).some((f) => /gitignore/.test(f))) {
    ok();
  } else {
    fail("基线被 .gitignore 忽略时未判 FAIL——CI 全新检出拿不到基线，--strict 会永远红");
  }

  // 场景 B：只忽略 scan.json，基线入库 → 不应报这条 FAIL
  writeFileSync(join(giDir, ".gitignore"), ".sop/scan.json\n", "utf8");
  const rB = JSON.parse(run(process.execPath, [giChecker, "--json"], { cwd: giDir }).stdout || "{}");
  if ((rB.fails || []).some((f) => /gitignore/.test(f))) {
    fail("基线未被忽略时仍误报 gitignore FAIL");
  } else ok();

  // 场景 C：基线文件**存在**但被忽略 → 仍必须 FAIL。
  // 这是 air-chat 的真实状态：本地一切正常，CI 全新检出才炸。
  // 如果只在「基线缺失」分支里检查，这个缺陷在本地完全看不见。
  writeFileSync(join(giDir, ".gitignore"), ".sop/\n", "utf8");
  mkdirSync(join(giDir, ".sop"), { recursive: true });
  writeFileSync(join(giDir, ".sop", "baseline.json"),
    JSON.stringify({ totalColorCount: 1, styleColorCount: 1, codeColorCount: 0 }, null, 2), "utf8");
  const rC = JSON.parse(run(process.execPath, [giChecker, "--json"], { cwd: giDir }).stdout || "{}");
  if ((rC.fails || []).some((f) => /gitignore/.test(f))) {
    ok();
  } else {
    fail("基线存在但被 .gitignore 忽略时未判 FAIL——本地看不见、CI 才炸的缺陷");
  }

  rmSync(giDir, { recursive: true, force: true });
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
      // auto 稿必须降级为按需加载。
      // 沿用源文件的 alwaysApply: true 会让人工稿和脚本稿一起常驻注入，
      // 两份职责重叠的内容同时进上下文——v5 减负目标直接归零。
      const autoText = readText(join(dirRuleDir, ".codebuddy", "rules", "baseline.auto.mdc")) || "";
      if (/alwaysApply:\s*true/.test(autoText)) {
        fail("gen-rules 生成的 *.auto.mdc 仍是 alwaysApply: true（脚本稿与人工稿双重常驻注入）");
      } else ok();
      if (!/alwaysApply:\s*false/.test(autoText)) {
        fail("gen-rules 生成的 *.auto.mdc 缺少 alwaysApply: false");
      } else ok();

      // 门禁必须把「常驻的 auto 稿」判 FAIL，而不是只提醒。
      // 这是纯浪费状态，不是值得提醒的小瑕疵。
      writeFileSync(
        join(dirRuleDir, ".codebuddy", "rules", "baseline.auto.mdc"),
        autoText.replace(/alwaysApply:\s*false/, "alwaysApply: true"),
        "utf8"
      );
      const r2 = JSON.parse(run(process.execPath, [join(dirRuleDir, "scripts", "sop-check.mjs"), "--json"], { cwd: dirRuleDir }).stdout || "{}");
      if ((r2.fails || []).some((f) => /常驻的脚本生成稿/.test(f))) {
        ok();
      } else {
        fail("门禁未把常驻的 *.auto.mdc 判为 FAIL（应视为纯浪费，而非仅提醒）");
      }
    }
  }

  rmSync(dirRuleDir, { recursive: true, force: true });
}

// ═══════════════════════════════════════════════════════════════════════════
// 9b. CI 命令不得用 --strict
//
// 为什么这条要断言：
//   v5 的分层是「存量不阻断，新增才阻断」——新增已经判 FAIL，
//   CI 用默认模式就能拦住回归。
//   而 --strict 会把「能力缺失」类（强制层未接入、验证技能缺失、
//   CI/hook 未接入）也变成阻断。这些是「还没搭建」的一次性工作，
//   在团队动手之前就红屏 —— 唯一出路是关掉检查，
//   回到 v4「没人跑检查」。air-chat 实测：--strict 退出码 1，流水线永远红。
//
//   所以「CI 该用什么命令」不是文档措辞问题，是会导致检查被关掉的结构问题。
// ═══════════════════════════════════════════════════════════════════════════
{
  const ciCmdSources = [
    "README.md",
    "skills/sop-init/SKILL.md",
    "skills/sop-init/scripts/gen-rules.mjs",
    "skills/sop-init/scripts/migrate-v4-to-v5.mjs",
  ];
  for (const rel of ciCmdSources) {
    const t = readText(join(kitDir, rel)) || "";
    // 只看「作为 CI 命令推荐」的写法：sop:check script / CI 用
    const asCiCmd = t.split("\n").filter((line) =>
      /sop:check"?\s*:\s*"[^"]*--strict/.test(line) ||
      /sop-check\.mjs --strict\s*#.*CI/.test(line)
    );
    if (asCiCmd.length) {
      fail(`${rel} 仍把 --strict 作为 CI 命令推荐：${asCiCmd[0].trim().slice(0, 80)}——会让「能力缺失」类阻断，团队动手前就红屏，只能关掉检查`);
    } else ok();
  }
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

  // 索引完整性：sop-work 下的每份文档都必须在 SKILL.md 里被引用。
  // 「写了但没人读」= 死文档，等于白占磁盘却从不生效——
  // agent 只会读 SKILL.md 里点名的文件，没被点名的等于不存在。
  const workDocs = [
    ...walk(join(kitDir, "skills/sop-work/principles")),
    ...walk(join(kitDir, "skills/sop-work/playbooks")),
    ...walk(join(kitDir, "skills/sop-work/references")),
  ].filter((p) => p.endsWith(".md"));
  const skillMd = readText(join(kitDir, "skills/sop-work/SKILL.md"));
  const orphans = workDocs.filter((p) => !skillMd.includes(basename(p)));
  if (orphans.length) {
    fail(`sop-work 有 ${orphans.length} 份文档未被 SKILL.md 索引，agent 永远不会读：${orphans.map((p) => relative(kitDir, p)).join("、")}`);
  } else ok();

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
