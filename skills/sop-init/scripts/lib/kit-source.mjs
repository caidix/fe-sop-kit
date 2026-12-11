// ==============================================================================
// kit-source.mjs — 解析 kit 溯源信息（repo / commit / version）
//
// 为什么需要它：
//   gen-rules 早期只读 `process.env.SOP_KIT_COMMIT`，而**全仓没有任何脚本设置这个变量**，
//   于是每个生成的项目都写 `SOP-KIT-COMMIT: unknown` —— 门禁的
//   「kit commit 记录无效」告警常驻，「比对远端 commit 判断是否有新版本」
//   这条链路从未真正工作过。
//   而 install.sh 明明已经把真实 commit 写进了 kit-source.json，却没有任何脚本读它。
//
// 解析顺序（先到先得）：
//   1. 环境变量 SOP_KIT_COMMIT / SOP_KIT_REPO / SOP_KIT_VERSION —— CI 或显式指定
//   2. <skill>/kit-source.json —— install.sh 安装到用户级时写入
//   3. git —— 仅当处于 kit 仓库布局（存在 scripts/install.sh 且有 .git）
//   4. "unknown" —— 都不成立时如实标记，**不伪造**
//
// ⚠️ 第 3 步必须先确认是 kit 仓库布局：安装后的用户级目录是
//    ~/.workbuddy/skills/sop-init/，它的上上级是 ~/.workbuddy/skills/。
//    如果不加判据就在那里跑 `git rev-parse HEAD`，用户家目录若恰好在某个仓库里，
//    会取到**完全无关的 commit**——那比写 unknown 更糟：它看起来是真的。
// ==============================================================================

import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

// 本文件位于 <kit>/skills/sop-init/scripts/lib/，向上四层才是 kit 仓库根：
//   lib → scripts → sop-init → skills → <kit>
// 少算一层会读不到 SKILL.md 与 kit-source.json，溯源静默退化成 "unknown"——
// 正是这个缺陷本身的样子，所以这里必须写清层级。
const scriptDir = dirname(fileURLToPath(import.meta.url));
const skillDir = join(scriptDir, "..", ".."); // <kit>/skills/sop-init
const kitRoot = join(scriptDir, "..", "..", "..", ".."); // <kit>

// 只有真正的 kit 仓库布局才允许用 git 兜底
const isKitRepoLayout = existsSync(join(kitRoot, "scripts", "install.sh")) && existsSync(join(kitRoot, ".git"));

const IS_SHA = /^[0-9a-f]{7,40}$/i;

function readJSON(p) {
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
}

function git(args) {
  if (!isKitRepoLayout) return "";
  try {
    const r = spawnSync("git", ["-C", kitRoot, ...args], { encoding: "utf8", timeout: 8000, windowsHide: true });
    if (r.status !== 0) return "";
    return (r.stdout || "").trim();
  } catch {
    return "";
  }
}

export function resolveKitSource() {
  const file = readJSON(join(skillDir, "kit-source.json")) || {};

  let commit = process.env.SOP_KIT_COMMIT || file.commit || "";
  if (!IS_SHA.test(String(commit))) commit = git(["rev-parse", "HEAD"]);
  if (!IS_SHA.test(String(commit))) commit = "unknown";

  let repo = process.env.SOP_KIT_REPO || file.repo || "";
  if (!repo || repo === "unknown") repo = git(["config", "--get", "remote.origin.url"]);
  if (!repo || repo === "unknown") repo = "https://github.com/caidix/fe-sop-kit";

  return { commit, repo };
}

// 版本单一真源：<skill>/SKILL.md 的 SOP-VERSION（仓库布局与用户级布局都成立）
export function resolveKitVersion() {
  if (process.env.SOP_KIT_VERSION) return process.env.SOP_KIT_VERSION;
  try {
    const m = readFileSync(join(skillDir, "SKILL.md"), "utf8").match(/SOP-VERSION:\s*([\d.]+)/);
    if (m) return m[1];
  } catch { /* 读不到就返回空，由调用方决定怎么降级 */ }
  return "";
}
