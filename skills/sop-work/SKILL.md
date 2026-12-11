---
name: sop-work
description: 前端开发的通用工作方法库——原则（principles）与剧本（playbooks），用户级安装一次，所有项目共用。当任务需要判断"该怎么做"（而非"这个项目有什么规矩"）时使用。触发词：sop-work、以什么姿势做、怎么排查、怎么做重构、怎么验证。也可作为其他 Skill 的引用源。
---

<!-- SOP-VERSION: 5.1 -->

# sop-work — 通用工作方法

这个 Skill 只回答**「怎么做事」**，不回答**「这个项目有什么规矩」**。

| 问题 | 归属 |
|------|------|
| 怎么排查一个 bug | → 本 Skill |
| 改完怎么证明它真的好了 | → 本 Skill |
| 这个项目的金额为什么用整数分 | → 项目侧 `.codebuddy/rules/` |
| 这个项目能不能 mock | → 项目侧 `.codebuddy/rules/` |

分清楚这两者，是这套 SOP 减负的前提。把项目规矩写进通用方法，或把通用方法复制进每个项目，两者都会让总量翻倍。

---

## 怎么用

### 原则（principles）——一句话规则，被触发时才读

原则是**判断依据**，不是步骤。它回答"在这类任务里该倾向什么"。

读取规则：**先看下面的索引，按当前决策需要读取适用原则的文件，不规定条数**。没有适用项就不额外加载；不要一次性全读——那是把省下来的上下文又还回去。

索引（点 principle 名 → 读对应文件）：

| 原则 | 触发时机 |
|------|----------|
| [attack-the-premise](principles/attack-the-premise.md) | 需求膨胀、验收标准矛盾；或指标改善却没有实际收益 |
| [encode-lessons-in-structure](principles/encode-lessons-in-structure.md) | 你发现自己在**第二次**写同一条提醒 |
| [minimize-reader-load](principles/minimize-reader-load.md) | 代码难读、层次多、隐藏状态多 |
| [prove-it-works](principles/prove-it-works.md) | 准备说"做完了"之前 |
| [fix-root-causes](principles/fix-root-causes.md) | 排查 bug、定位异常 |
| [blast-radius-before-merge](principles/blast-radius-before-merge.md) | 改动看着不大但你不放心 |
| [test-behavior-not-implementation](principles/test-behavior-not-implementation.md) | 写或改测试 |
| [model-the-domain](principles/model-the-domain.md) | 状态逻辑分散、if 满天飞 |
| [boundary-discipline](principles/boundary-discipline.md) | 接入外部数据、参数校验、错误处理 |
| [idempotent-operations](principles/idempotent-operations.md) | 重试、重复提交、生命周期回调 |
| [migrate-then-delete](principles/migrate-then-delete.md) | 引入新 API，旧调用方还在 |
| [token-single-source](principles/token-single-source.md) | 写样式、定义颜色与间距 |
| [separate-state-from-view](principles/separate-state-from-view.md) | 组件状态混乱、props 过多 |
| [explain-the-number](principles/explain-the-number.md) | 要报告一个测出来的数字 |
| [never-block-on-human](principles/never-block-on-human.md) | 犹豫要不要问人 |
| [guard-context-window](principles/guard-context-window.md) | 要读大量文件、上下文快满了 |
| [subtract-before-add](principles/subtract-before-add.md) | 加功能 / 重构前 |

### 剧本（playbooks）——步骤清单，照着做

剧本是**执行路径**。匹配到就打开对应文件，把步骤抄进待办清单。

| 剧本 | 什么时候用 |
|------|-----------|
| [bug-fix](playbooks/bug-fix.md) | 修一个已知缺陷 |
| [feature](playbooks/feature.md) | 新增或改变行为 |
| [refactor](playbooks/refactor.md) | 不改行为的结构整理 |
| [verify](playbooks/verify.md) | 交付前自证 |
| [investigate](playbooks/investigate.md) | 只读问题："X 怎么工作的" |
| [visual-parity](playbooks/visual-parity.md) | 像素级还原另一个实现 |
| [multi-phase](playbooks/multi-phase.md) | 跨模块/阶段且存在依赖的任务 |
| [review](playbooks/review.md) | 只读评审已有 diff、分支或 PR |
| [shipping](playbooks/shipping.md) | 交付前核验，不代替授权执行外部动作 |
| [session-pickup](playbooks/session-pickup.md) | 接续未完成任务并核实当前现场 |

### 参考（references）——按需查，非触发即读

前两节是**判断依据**和**执行路径**，判定完就该动手。references 是**查阅材料**，只有明确命中下面场景才打开：

| 文档 | 什么时候读 |
|------|-----------|
| [prompting](references/prompting.md) | 要把需求/委托说清楚；或要给 AI 一句精确转向的指令 |
| [worker](references/worker.md) | **要启动子代理之前**——子代理是独立上下文，不继承本 Skill 的规则 |
| [eval](references/eval.md) | 要改规则、提示词、剧本这层东西，想判断改完是不是真的更好 |

> **启动子代理时必须先读 [worker](references/worker.md)**，并按它的要求把自身绝对路径写进 kickoff 第一行：
> `Read <worker.md 的绝对路径>`。没有这一句，子代理就不知道任务边界、完成标准和报告格式。

---

## 自主性

**直接做**——目标和验收已明确、影响可逆时，不要为常规步骤等确认。重构、跑测试、改代码、提交本地分支。

**先澄清**——重要业务含义、用户偏好或授权范围无法从仓库和证据中确定，且不同答案会改变行为或交付时，不要猜。

**必须先停**——不可逆或有外部影响：推送到共享分支、部署、删数据、发消息给客户。除非用户已明确授权该项动作，否则先确认。

**被问到方案时给判断，不要给附和。** 说"这个不值得做"、"我建议换一种"，比说"好的"有用。推荐是判断，不是确认。

**不要在同一条回复里既做决策又替用户背书。**

---

## 回复格式

- 结论先行：先说对用户意味着什么，再补过程。
- 每个论断要么带证据（`file:line`、命令输出、实测数字），要么明确标注是**推断**还是**猜测**。
- 不给用户一个你自己都没跑过的检查。
- 短句。不写"首先我们来看一下"这类过渡语。

---

## 与项目侧 SOP 的关系

| | sop-work（本 Skill） | 项目侧 SOP |
|---|---|---|
| 安装位置 | 用户级 `~/.workbuddy/skills/` | 项目内 `.codebuddy/rules/` |
| 内容 | 通用工作方法 | 项目私有约定 |
| 变更时机 | 很少变 | 随项目演进 |
| 谁维护 | kit 维护者 | 项目团队 |

**项目侧 SOP 永远优先于本 Skill 的通用建议。** 项目约定覆盖通用做法。

若项目侧 rules 与本 Skill 冲突：按项目侧的来，并在回复里指出这处冲突，让用户决定是否要改本 Skill。

---

## 演进规则

**新增一条规则前先问：它能不能变成 lint、类型、脚本或 hook？**

能 → 变成机器检查，不要写成文字。
不能（需要判断力）→ 才写成原则。

每修一次"AI 又犯同样的错"，问自己：这条错误能不能被**结构性地**排除？答案是能，就不要写进本 Skill。

详见 [encode-lessons-in-structure](principles/encode-lessons-in-structure.md)。
