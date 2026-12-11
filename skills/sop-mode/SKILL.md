---
name: sop-mode
description: fe-sop-kit 的轻量工程任务入口。用于非平凡的前端工程任务，选择一个最匹配的现有剧本并按步骤执行；不替代项目专属 Skill，也不处理简单问答。触发词：sop-mode、按 SOP 完成工程任务、帮我完整处理这个开发任务。
---

<!-- SOP-VERSION: 5.1 -->

# sop-mode — 工程任务入口

**只负责分流，不复制原则、步骤或项目规则。** 先读用户目标，再选一个最贴近的路径；简单、局部、低风险任务直接做，不为流程而流程。

## 路由

| 用户目标 | 路径 |
|---|---|
| 只读解释、定位调用链 | [investigate](../sop-work/playbooks/investigate.md) |
| 修复已知缺陷 | [bug-fix](../sop-work/playbooks/bug-fix.md) |
| 新增或改变可观察行为 | [feature](../sop-work/playbooks/feature.md) |
| 保持行为不变地整理结构 | [refactor](../sop-work/playbooks/refactor.md) |
| UI 对齐、视觉回归 | [visual-parity](../sop-work/playbooks/visual-parity.md) |
| 跨阶段、跨模块或依赖多个交付单元 | [multi-phase](../sop-work/playbooks/multi-phase.md) |
| 评审一个已有 diff / PR | [review](../sop-work/playbooks/review.md) |
| 为交付做最终检查 | [shipping](../sop-work/playbooks/shipping.md) |
| 接手上次未完成的工作 | [session-pickup](../sop-work/playbooks/session-pickup.md) |
| 为项目生成或迁移 SOP | [sop-init](../sop-init/SKILL.md) |
| 项目缺少可复用的真实行为验证手段 | [sop-verify](../sop-verify/SKILL.md) |

选择一个主剧本协调任务；在需要的阶段按需引用其他剧本的相关步骤，不必等主剧本结束，也不局限于 `verify`。合并重复步骤，复用仍适用于当前改动的验证证据；改动使证据失效时重新验证。项目侧 `.codebuddy/rules/` 与仓库内已有流程优先于通用建议。

## 执行

1. 用一句话确认目标；只有歧义会改变行为、范围或交付结果时才询问。能从仓库、测试或运行结果确认的事实，先自行查证。
2. 读取所选剧本，按当前决策需要加载相关原则，不规定条数。没有适用原则时无需额外加载；不要为凑流程读取整套原则库。
3. 按剧本推进。多步骤工作用当前平台的待办能力；没有待办工具时，维护一份简短清单。每个单元结束时验证，再进入下一单元。
4. 仅在子任务彼此独立、工具支持且并行不会争用共享状态时委派。启动前读取 [`worker.md`](../sop-work/references/worker.md)，把它的绝对路径放在委派说明第一行。
5. 结束时报告改动、实际验证证据、未验证项和仍需处理的风险。不要把推断写成实测。

## 边界

- 不为简单问答、单行改动或纯文本编辑强制运行完整剧本。
- 不重复项目规则、现有测试或其他 Skill 已提供的能力；先复用，再补缺口。
- 不假定平台存在特定模型、命令、待办工具、代理类型或 PR 服务；按当前环境可用能力适配。
- 未获明确授权，不推送共享分支、不合并、不部署、不删除数据、不向外部发送消息。
- 需求涉及重要业务含义、用户偏好或授权范围且仓库无法判定时，暂停该决策并询问；不以“自主执行”为由猜测。

## 完成标准

所选剧本的验收条件已满足，或明确说明卡点；报告只包含真实检查结果与证据。