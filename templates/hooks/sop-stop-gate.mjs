#!/usr/bin/env node
// ==============================================================================
// sop-stop-gate.mjs — Stop hook：AI 说"做完了"之前强制过门禁
//
// 为什么用 Stop 而不是 CI：
//   CI 在 push 之后才发现问题；Stop hook 在 agent 宣布完成的那一刻就拦。
//   更早 = 更便宜。
//
// ── 输出协议（严格按 CodeBuddy / WorkBuddy Code 的 Hook 规范）──────────────
//
// 官方文档对 Stop 事件给出两种反馈方式：
//
//   A. 通用 JSON 控制形式
//      stdout 输出 { "continue": false, "stopReason": "..." }。
//      字段名是 stopReason —— "reason" 是 SessionEnd 的**输入**字段，
//      用错会被静默忽略，agent 看不到为什么被拦。
//
//   B. Stop 专属反馈形式（文档明确标注）
//      反馈内容写 stderr，退出码 2。
//      此时 stdout 被忽略，stderr 注入下一条消息，agent 能看到要修什么。
//
// 本脚本两者都写、内容一致：
//   - stdout 给规范 JSON（字段名正确），兼容按 stdout 处理的 harness
//   - stderr 给人类可读的原因，走文档明确的 Stop 反馈通道
//   - 退出码 2，让 stderr 生效
// 无论 harness 走哪条路，阻止理由都送得到 agent。
//
// ── 防无限循环 ─────────────────────────────────────────────────────────────
//
// hook 输入里有 stop_hook_active：上次 Stop hook 已经拦过一次时为 true。
// 不检查的话，agent 修不好就被永远拦死在这里——比不装 hook 更糟。
// 所以：第一次拦（stop_hook_active=false）给完整理由；
// 第二次起放行，真正的强制力交给 CI（那里能 fail build、能卡合并）。
//
// 异常分支一律 exit 0：绝不让配置问题把 agent 卡死。
//
// 用法：node .codebuddy/hooks/sop-stop-gate.mjs
// ==============================================================================

import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { join, dirname, resolve } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectDir = process.env.CODEBUDDY_PROJECT_DIR || resolve(__dirname, "..", "..");

// ── 读 hook 输入（stdin 是 JSON）────────────────────────────────────────────
// 手动在终端跑时 stdin 是 TTY，不能阻塞等输入——直接跳过。
// 管道不关闭时最多等 300ms，绝不把 agent 卡住。
function readHookInput(timeoutMs = 300) {
  return new Promise((resolvePromise) => {
    if (process.stdin.isTTY) return resolvePromise({});
    let buf = "";
    let settled = false;
    const finish = (raw) => {
      if (settled) return;
      settled = true;
      try {
        resolvePromise(raw && raw.trim() ? JSON.parse(raw) : {});
      } catch {
        resolvePromise({});
      }
    };
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (d) => { buf += d; });
      process.stdin.on("end", () => finish(buf));
      process.stdin.on("error", () => finish(buf));
    } catch {
      return resolvePromise({});
    }
    const timer = setTimeout(() => finish(buf), timeoutMs);
    if (timer.unref) timer.unref();
  });
}

const input = await readHookInput();
const alreadyBlocked = input.stop_hook_active === true;

// ── 找到门禁脚本：优先 scripts/sop-check.mjs，退回 skills 内置副本 ─────────
const candidates = [
  join(projectDir, "scripts", "sop-check.mjs"),
  join(projectDir, "skills", "sop-init", "scripts", "sop-check.mjs"),
];
const checker = candidates.find((p) => existsSync(p));

if (!checker) {
  // 找不到门禁脚本 → 放行，不要因为配置缺失把 agent 卡死
  process.exit(0);
}

// ── 跑门禁 ─────────────────────────────────────────────────────────────────
const res = spawnSync(process.execPath, [checker, "--json"], {
  cwd: projectDir,
  encoding: "utf8",
  timeout: 60000,
  windowsHide: true,
});

if (res.error || (res.status !== 0 && !res.stdout)) {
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

// 已经拦过一次 → 放行，避免 agent 被永久困住。强制力由 CI 兜底。
if (alreadyBlocked) {
  process.stderr.write(
    `[sop-stop-gate] 门禁仍有 ${fails.length} 条 FAIL，但本轮已拦截过一次，放行由 CI 兜底。\n`
  );
  process.exit(0);
}

// ── 构造阻止理由 ───────────────────────────────────────────────────────────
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
lines.push("检查命令：node scripts/sop-check.mjs");

const reason = lines.join("\n");

// stdout：规范 JSON。字段名必须是 stopReason（reason 是 SessionEnd 的输入字段）。
process.stdout.write(
  JSON.stringify({
    continue: false,
    stopReason: reason,
    systemMessage: `SOP 门禁未通过（${fails.length} 条 FAIL），请修复后重试。`,
  })
);

// stderr：Stop 事件的文档明确反馈通道。退出码 2 让 stderr 注入下一条消息。
process.stderr.write(reason + "\n");
process.exit(2);
