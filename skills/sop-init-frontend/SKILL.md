---
name: sop-init-frontend
description: 【已废弃 → 请用 sop-init】v4.x 的旧入口，仅为兼容保留。功能已迁移到 sop-init（更轻量、更准：脚本扫描真实代码代替 AI 填占位符）。触发词：sop-init-frontend、v4 旧入口。通用请求一律走 sop-init，不要用本 Skill 承接。
---

<!-- SOP-VERSION: 5.1 -->

# sop-init-frontend（已废弃）

**v5.0 起本 Skill 只做转发。真正的实现是 `sop-init`。**

## 为什么废弃

v4.x 的做法：生成 10 个大 md 模板 + 67 个 `{{占位符}}` + 109 处 `AI-INSERT`，全部靠 AI 手工填。

问题不是"AI 填得不好"，而是**这套机制本身不该存在**：

| v4.x | v5.0 |
|---|---|
| 67 个占位符由 AI 填 | 0 个——脚本从真实代码读出来 |
| 109 处 AI-INSERT 标记零校验 | 不需要标记 |
| 10 个规则文件共 47K 字符 | 3 个 `.mdc` 共约 3K 字符 |
| 规则体量只增不减 | 存量债写成基线，数字只降不升 |
| 通用方法论复制进每个项目 | 通用方法在用户级 `sop-work`，项目只放私有知识 |

填漏了没人知道，填错了也查不出——**占位符机制让"AI 填的"和"脚本验的"之间存在一个无法消除的缺口**。

## 现在怎么做

用 `sop-init`。它会：

1. 跑 `scan-repo.mjs` 扫描真实代码（框架、目录分层、token 真源、存量债、强制层、CI）
2. 用 `gen-rules.mjs` 生成 3 个原生 `.codebuddy/rules/*.mdc` + `CODEBUDDY.md`
3. 装门禁脚本与 Stop hook
4. 提示你补充**脚本读不出来**的部分（业务红线、历史陷阱）

## 存量项目

用 `sop-init` 的迁移器：

```bash
node <kit>/skills/sop-init/scripts/migrate-v4-to-v5.mjs --dry-run
node <kit>/skills/sop-init/scripts/migrate-v4-to-v5.mjs
```

旧内容不会丢——会归并进新的 `.mdc`，旧文件移到 `ai-context/archive/`。

## 仍然支持的能力

「更新 SOP」（版本升级）能力保留在 `sop-init` 的迁移器与项目侧 `ai-context/sop-upgrade.md` 中。
未安装 Skill 的同事仍可从 kit 的 git 仓库自举取得脚本——流程不变。
