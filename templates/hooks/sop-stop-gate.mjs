#!/usr/bin/env node
// ==============================================================================
// sop-stop-gate.mjs — Stop hook：AI 说"做完了"之前强制过门禁
//
// 为什么用 Stop 而不是 CI：
//   CI 在 push 之后才发现问题；Stop hook 在 agent 宣布完成的那一刻就拦。
//   更早 = 更便宜。
//
// 输出协议（CodeBuddy Code）：
//   阻止停止 → stdout 输出 {"continue": false, "reason": "..."} 并 exit 0
//   放行     → exit 0 无输出
//
// 用法：node .codebuddy/hooks/sop-stop-gate.mjs
// ==============================================================================

import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { join, dirname, resolve } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectDir = process.env.CODEBUDDY_PROJECT_DIR || resolve(__dirname, "..", "..");

// 找到门禁脚本：优先 scripts/sop-check.mjs，退回 skills 内置副本
const candidates = [
  join(projectDir, "scripts", "sop-check.mjs"),
  join(projectDir, "skills", "sop-init", "scripts", "sop-check.mjs"),
];
const checker = candidates.find((p) => existsSync(p));

if (!checker) {
  // 找不到门禁脚本 → 放行，不要因为配置缺失把 agent 卡死
  process.exit(0);
}

const res = spawnSync(process.execPath, [checker, "--json"], {
  cwd: projectDir,
  encoding: "utf8",
  timeout: 60000,
  windowsHide: true,
});

if (res.error || res.status !== 0 && !res.stdout) {
  // 门禁自身崩了 → 放行，但把错误写到 stderr（stderr 不影响阻塞判定）
  process.stderr.write(`[sop-stop-gate] 门禁执行异常，放行：${res.error?.message || res.stderr || "未知错误"}\n`);
  process.exit(0);
}

let report;
try {
  report = JSON.parse(res.stdout);
} catch {
  process.stderr.write("[sop-stop-gate] 门禁输出无法解析，放行。\n");
  process.exit(0);
}

const fails = report.fails || [];
const warns = report.warns || [];

// 策略：只有 FAIL 阻断停止；WARN 不阻断。
// 理由：存量债会让 WARN 长期存在，若 WARN 也阻断，agent 会被永远卡住，
// 最终团队会关掉整个 hook —— 那等于回到"没人跑检查"的状态。
// FAIL 才是真正不能交付的问题（占位符没填、必要规则缺失、门禁自身失效）。
if (fails.length === 0) {
  process.exit(0);
}

const lines = [];
lines.push("SOP 门禁未通过，不能宣布完成。请修复后重跑。");
lines.push("");
for (const f of fails.slice(0, 10)) lines.push(`- ${f}`);
if (fails.length > 10) lines.push(`- …… 另有 ${fails.length - 10} 条`);
if (warns.length) {
  lines.push("");
  lines.push(`（另有 ${warns.length} 条 WARN，不阻断，但建议一并处理）`);
}
lines.push("");
lines.push(`检查命令：node scripts/sop-check.mjs`);

process.stdout.write(JSON.stringify({ continue: false, reason: lines.join("\n") }));
process.exit(0);
