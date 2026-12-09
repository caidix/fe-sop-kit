# _archive — v4.x 历史归档

**这里的内容是 v4.x 的历史快照，不是当前实现，不会被任何脚本读取。**

保留它的唯一目的：v4.x 项目回退时还能拿到当时的模板与脚本。

## 为什么留在仓库里

v4.x 的模板体系（10 个大 md + 67 个 `{{占位符}}` + 109 处 `AI-INSERT`）已被
`sop-init` 的「脚本扫描真实代码」取代。删干净最省事，但一旦有人需要回退，
就只能去翻 git 历史——而 git 历史里的模板不带任何「当时为什么这么做」的说明。

## 已知内容问题（**不要照抄**）

- `templates/ai-context/rules/skill-routing.md.template` 里的 `ui-skill-router` 段落
  描述的是 v4 时代的自研调度器。该 Skill 已从 v5.0 移除——harness 原生的
  Skill / 插件发现机制已覆盖它，自研路由必然过时。
- 模板里的 `L0-L3` 复杂度判级、`ai-context/` 大文件集、`AI-INSERT` 标记，
  在 v5.0 全部废弃。

## 相关事实

- 当前实现：`skills/sop-init/`（生成原生 `.codebuddy/rules/*.mdc` + `CODEBUDDY.md`）
- 迁移工具：`node skills/sop-init/scripts/migrate-v4-to-v5.mjs --dry-run`
- 安装脚本**不会**把本目录装进 `~/.workbuddy/skills/`（`install.sh` 显式排除 `_archive`），
  所以这里的废弃内容不会干扰 AI。
