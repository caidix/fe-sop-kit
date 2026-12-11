<!-- SOP-VERSION: 5.1 -->

# fe-sop-kit — 前端项目 AI 协作规范

> **v5.1 —— 保留轻量三层治理，新增任务分流、交付剧本与前提检验**

一套**可复用的前端 AI 协作规范**。核心变化不是内容变多，而是**变少**：

| | v4.5 | v5.0 |
|---|---|---|
| 规则文件 | 10 个大 md，共 47K 字符 | 3 个原生 `.mdc`，常驻约 900 字符 |
| 占位符 | 67 个 `{{}}` 全靠 AI 填 | **0 个**——脚本从真实代码读出来 |
| AI-INSERT 标记 | 109 处，零校验 | 不需要 |
| 通用方法论 | 复制进每个项目 | 用户级 `sop-work`，装一次 |
| 门禁触发 | 靠人记得敲命令 | **Stop hook + CI 双通道** |
| 存量债 | 只报数字，越积越多 | **基线制**：存量豁免，新增判 FAIL 拦住 |
| 自检 | 40 条静态断言 | 行为测试（真跑脚本）+ 静态卫生检查 |

设计哲学借鉴 [cursor/plugins · pstack](https://github.com/cursor/plugins/tree/main/pstack)：
**规则要短到能被引用，经验要编码进结构而不是文字。**

---

## 入口与三层结构

`sop-mode` 是非平凡工程任务的轻量入口，只做分流；它不增加一层规则，也不替代平台已有的 Skill 选择。底下仍是三层治理：

```
┌─ sop-work（用户级，装一次，所有项目共用）─────────────┐
│  17 条原则（每个 ~150 字符）+ 10 个剧本 + 参考文档      │
│  回答：怎么做事                                         │
└───────────────────────────────────────────────────────┘
┌─ sop-init（项目级，生成）─────────────────────────────┐
│  扫描真实代码 → 生成 .codebuddy/rules/*.mdc + CODEBUDDY.md │
│  回答：这个项目有什么规矩                               │
└───────────────────────────────────────────────────────┘
┌─ sop-verify + 门禁（项目级）──────────────────────────┐
│  验证技能（启动/体检/驱动/证据/清理）+ Stop hook + CI   │
│  回答：怎么证明它真的能用                               │
└───────────────────────────────────────────────────────┘
```

**分层是减负的前提。** 把项目规矩写进通用方法，或把通用方法复制进每个项目，两边都会翻倍。

<details>
<summary>图示（三层如何协作）</summary>

![三层结构与协作流程](assets/functional-flow.png)

*矢量源文件：[assets/functional-flow.svg](assets/functional-flow.svg)*

</details>

---

## 安装

```bash
git clone https://github.com/caidix/fe-sop-kit.git
cd fe-sop-kit
bash scripts/install.sh          # Git Bash / Terminal
```

Windows 也可直接运行 `scripts\install.bat`（自动调用 Git Bash）。

安装到 `~/.workbuddy/skills/` 与 `~/.codebuddy/skills/`（两个工具共用一套目录结构）。
非交互模式：`bash scripts/install.sh --all`（CI 用）。

卸载：

```bash
bash scripts/uninstall.sh --dry-run   # 先看要删什么（零副作用）
bash scripts/uninstall.sh             # 交互确认后删除
bash scripts/uninstall.sh --yes       # 非交互（CI / 脚本）
```

只删除 kit 自有的 `sop-*` Skill 与 kit 已移除的残留；第三方 Skill、skills 根目录、
项目内的 `CODEBUDDY.md` / `.codebuddy/` / `scripts/sop-check.mjs` / `.sop/` / `sop.config.json`
都不会被触碰——那些是项目的规范资产，删不删由项目自己决定。
Windows 可直接运行 `scripts\uninstall.bat`。

安装的自有 Skill：

| Skill | 作用 |
|-------|------|
| `sop-mode` | 非平凡工程任务的轻量分流入口 |
| `sop-work` | 通用工作方法：原则 + 剧本 + 参考文档 |
| `sop-init` | 项目 SOP 初始化与 v4→v5 迁移 |
| `sop-verify` | 按需生成项目级真实行为验证技能 |
| `sop-init-frontend` | v4.x 兼容入口（已废弃，自动转发到 `sop-init`） |

---

## 用法

### 非平凡工程任务

使用 `sop-mode` 作为入口，它只选择一个最匹配的剧本，不重复加载整套规则。新增了多阶段任务、变更评审、交付前检查和未完成任务接续四个剧本；简单问答和小改动仍直接处理。

### 初始化项目

在项目根目录：

```
初始化 SOP
```

会依次完成：

1. **扫描**——`scan-repo.mjs` 读真实代码：框架、路由、状态、样式、token 真源、目录分层、强制层、CI、存量债、代码风格
2. **生成**——`gen-rules.mjs` 产出 3 个 `.mdc` + `CODEBUDDY.md` + `sop.config.json`
3. **补充**——你只需补脚本读不出来的部分：业务红线、历史陷阱
4. **装门禁**——脚本 + Stop hook + CI 接入

### 迁移 v4.x 项目

```bash
node <kit>/skills/sop-init/scripts/migrate-v4-to-v5.mjs --dry-run
node <kit>/skills/sop-init/scripts/migrate-v4-to-v5.mjs
```

旧内容不丢：按主题归并进新 `.mdc`，旧文件移到 `ai-context/archive/`。
大文件（>4000 字符）单独成为 `alwaysApply: false` 的按需文件，不占常驻上下文。

### 门禁

```bash
node scripts/sop-check.mjs            # 人看 / CI 用（FAIL 阻断，WARN 不阻断）
node scripts/sop-check.mjs --strict   # 连 WARN 也失败（存量清干净、能力补齐后再用）
node scripts/sop-check.mjs --refresh  # 建立/刷新存量基线
```

**CI 用默认模式，不用 `--strict`。** v5 的分层是「存量不阻断，新增才阻断」——
新增已经判 FAIL，默认模式就能拦住回归。而 `--strict` 会把「能力缺失」类
（强制层未接入、验证技能缺失）也变成阻断，那是「还没搭建」的一次性工作，
在团队动手之前就红屏，只会逼他们关掉检查。回到 v4「没人跑检查」。

**Stop hook** 让 AI 宣布「完成」时必须过门禁：

```json
{ "hooks": { "Stop": [{ "hooks": [{ "type": "command",
  "command": "node \"$CODEBUDDY_PROJECT_DIR\"/.codebuddy/hooks/sop-stop-gate.mjs",
  "timeout": 60 }] }] } }
```

---

## 存量账本与基线：同一份现实的两处投影

`.sop/baseline.json` 和 `.codebuddy/rules/debt.mdc` 描述的是**同一件事**：
当前项目欠多少存量债。一个给机器判回归用，一个给人看。

**两处必须永远一致。** 一个会骗人的账本比没有账本更糟——
人和 AI 都会拿它当判断依据（"还剩 87 处，清理压力不大"），而它其实已经不准了。

v5.0 早期这里是断的：`gen-rules` 从 `scan.json` 渲染账本（一次性快照），
`sop-check --refresh` 只更新基线，从不回头改账本。于是代码改了、基线自动收敛了，
账本却永远停在生成那一刻——在一个中大型 React 项目上实测，账本写 87 处 console，门禁实测 84 处。

现在：

- **门禁校验账本**：数字对不上判 **FAIL**（两个方向都拦）
  - 账本比现实乐观（写少了）→ v4 的老毛病，账面好看实际在烂
  - 账本比现实悲观（写多了）→ 会让人误以为还欠着债，白花清理成本
  - 账本漏了某个区块（实际有 console，账本没写）→ **漏项比数字错更危险**，读者根本不会知道有这回事
- **`--refresh` 同步账本**：改数字、补缺失区块，人工补充的内容原样保留

```bash
node scripts/sop-check.mjs --refresh   # 基线 + 账本一起刷新
```

---

## kit 自身的 CI

这个 kit 教别人「检查不被自动执行等于没有检查」——
那它自己的检查也不能只靠人记得手动敲。

真实教训：一个接入严格 ESLint 的项目在同步 kit 的门禁脚本时，抓出了 kit 里 3 处死变量。
那 3 处问题在 kit 里存在了很久没被发现——因为 kit 自己既没有 lint 配置也没有 CI。

现在 kit 仓库自带 GitHub Actions：

```bash
npm ci        # 只装 ESLint 等 devDependency，kit 本身零运行时依赖
npm run lint  # ESLint：只拦真实缺陷，不拦风格洁癖
npm test      # 行为测试 + 静态卫生检查
```

三条设计约束：

1. **只拦真实缺陷。** 一旦 ESLint 因为未使用变量、命名、import 顺序报红，
   开发者第一反应就是加 disable 注释或关掉规则，门禁随即失去意义。
   规则集只保留 `no-undef` / `no-dupe-keys` / `no-unreachable` 这类确定性高的缺陷。
2. **`_archive/` 不参与 lint。** 那是 v4 的历史快照，不是活代码，
   本来就不该被修改，对它跑 lint 只产生无意义告警。
3. **CI 里的安装器冒烟在 Linux 上跑。** 自检里的 `install.sh` 测试需要 Git Bash，
   CI 是 Linux，正好补上这个缺口——验证装出来的目录结构对、
   `_archive` 没泄漏进用户目录、已废弃的 Skill 没残留。

---

## 存量基线制

v4.x 的教训：某项目的 rules 曾达 49K，门禁持续告警，团队最终在文档里写「WARN 属已知接受项」——**接受了的告警就等于没有告警**。

v5.0 用基线解决：

```bash
node scripts/sop-check.mjs --refresh   # 建立基线（记录当前存量）
```

之后：

- 存量在基线内 → **不告警**（存量不阻断）
- 超过基线 → 判 **FAIL**「比基线多 N 处」（新增即回归，必须改）
- 低于基线 → **自动收敛基线**（无需 `--refresh`，跑一次门禁就降）

**只挡新增，不挡存量。** 这样门禁才能真正进 CI。

### 基线覆盖全部可量化存量

| 指标 | 说明 |
|---|---|
| `totalColorCount` | 硬编码色值（分 `styleColorCount` / `codeColorCount`） |
| `consoleCount` | console 残留 |
| `anyCount` | `any` 类型 |
| `oversizedCount` | 超长文件 |

为什么必须全覆盖：曾经只给色值开豁免，理由是「console/any 数量少、清理快」。
在一个中大型 React 项目上实测，console **84 处**、any **49 处**——一点都不少，
而且 any 的清理要逐处改类型，远不是「清理快」。
结果这些存量在 CI 里全部阻断 → 流水线永远红 → 团队只能关掉检查 → 回到 v4。

不进基线的项：强制层缺失、验证能力缺失、CI/hook 未接入——
这些不是「存量数字」，是「还没做」，无法用数字豁免。
它们默认 WARN，可用 `sop.config.json` 的 `checks.enforceAsFail: true` 升级为 FAIL。

### 三级分层：FAIL / 存量豁免 / 能力待办

| 类别 | 例子 | 门禁行为 |
|---|---|---|
| **回归** | 新增 1 处硬编码色值 | **FAIL** —— 必须改 |
| **存量** | 已有的 133 处色值 | 豁免 —— 不告警，但基线会自动下降 |
| **能力待办** | 强制层未接入 | WARN —— 一次性搭建，`enforceAsFail` 可升级 |

「存量不阻断」不等于「新增不阻断」。前者靠基线豁免，后者靠 FAIL 拦住——
若新增只是 WARN，它就会被接受，基线机制就成了数字装饰品。

### 基线是单向棘轮

| 方向 | 谁能做 | 为什么 |
|---|---|---|
| **下降** | 自动（跑一次门禁即生效） | 清理成果必须被承认，否则团队白干 |
| **上升** | 只能 `--refresh`（人工确认） | 自动上调 = 自动把新增接受为存量 = 门禁自我解除武装 |

若基线可自动上调，v4 的病根会原样复现：新增 → 告警 → 有人跑 `--refresh` 接受 →
基线抬高 → 再新增不再告警。**接受了的告警就等于没有告警。**

收敛时所有分项同步更新，基线内部保持自洽（style + code === total）。

### ⚠️ `.sop/baseline.json` 必须入库

`.sop/` 里两个文件性质不同，别一刀切：

```gitignore
.sop/scan.json      # 机器产物，随时可重新生成 → 忽略
# .sop/baseline.json 必须入库！
```

基线**不是本地缓存，是团队共享的存量契约**。它不入库的后果是连锁的：

1. CI 全新检出 → 没有基线文件；
2. 所有存量裸报（实测 133 处色值 + 84 处 console + 49 处 any）；
3. 退出码 1 → **流水线永远红**；
4. 团队唯一出路是关掉检查 → 回到 v4「检查形同虚设」。

门禁用 `git check-ignore` 主动检测这个状态并判 **FAIL**（不是提醒——这是必然导致
CI 失效的状态）。它覆盖所有忽略来源：多级 `.gitignore`、`.git/info/exclude`、
全局 `core.excludesFile`。

---

## 项目侧产物

```
.codebuddy/
├── rules/
│   ├── baseline.mdc        # 常驻铁律（~860 字符）
│   ├── stack.mdc           # 技术栈与归属（按需）
│   ├── debt.mdc            # 存量债基线（按需）
│   └── traps.mdc           # 历史陷阱（按需，AI 补）
├── hooks/
│   └── sop-stop-gate.mjs   # Stop 门禁
└── settings.json           # hook 配置
CODEBUDDY.md                # 入口指路（~800 字符）
sop.config.json             # 门禁配置 + kit 溯源
scripts/
├── sop-check.mjs
└── lib/scan-lib.mjs
```

⚠️ **检查 `.gitignore`**：不要忽略整个 `.codebuddy/`，规则必须入库，否则团队拿不到。

---

## 开发 kit 自身

```bash
node scripts/kit-self-check.mjs
```

**行为测试**——真跑 scan-repo / gen-rules / sop-check / Stop hook / 迁移器，断言输出而非源码文本；自检数量随覆盖范围演进，不在文档中固定计数。

> v4.x 的自检全是静态断言（grep 源码），能验证"脚本里写了 `git ls-remote`"，
> 但验证不了"这个 `git ls-remote` 真的能跑通"。v4.5 修的 `regressionGuards` 数组 bug
> 本质是行为 bug，却被静态断言漏掉。**能跑出来的，就不要去 grep。**

另有一组**静态卫生检查**（5 类规则，逐文件逐符号计数）：

| 检查 | 抓什么 | 为什么只能 grep |
|---|---|---|
| NUL 字节 | 源码被 git/grep 当二进制，改动无法 review | 脚本照常跑通，**不报错** |
| 未使用的 import | AI 读源码时被误导，以为那段逻辑有用 | 同上，跑起来没差别 |
| 未使用的顶层变量 | 同上 | 同上 |
| 未使用的顶层函数 | 同上 | 同上 |
| 恒等函数（参数原样返回） | 读者要多绕一层才发现它什么也没做 | 它「被使用」了，未使用检查抓不到 |

这五类问题的共性是：**它们不改变运行结果，所以行为测试永远抓不到**。
不 grep 就只能靠人眼，而人眼不会注意到"这个 import 从没用过"。

---

## 版本升级

```bash
git -C <kit> pull && bash scripts/install.sh
```

项目内也能自举（未装 Skill 的同事）：

```bash
git clone --depth 1 https://github.com/caidix/fe-sop-kit.git <临时目录>
node <临时目录>/skills/sop-init/scripts/migrate-v4-to-v5.mjs
```

---

## CHANGELOG

### v5.1 — 轻量任务分流 + 工作流补齐

**编排**
- 新增 `sop-mode`，只为非平凡工程任务选择现有剧本，不复制规则或引入模型绑定。
- 新增 `multi-phase`、`review`、`shipping`、`session-pickup` 四个剧本，复用 `sop-work` 的原则与既有验证流程。
- 将 `sop-mode` 接入安装器、自检与 CI 冒烟。

**审查修正**
- 调整“自主执行”边界：可逆且验收明确的工作直接推进；重要业务含义、用户偏好和授权范围不清时先澄清。
- 依赖源码只在版本行为影响结论且其他证据不足时核查，避免无关调查扩张。
- 验证技能改为按需创建，单次改动优先复用项目已有验证手段。
- 删除会漂移的自检数量表述，并让自检检查包版本与锁文件版本一致。

**借鉴 pstack 的补充**
- 新增 `attack-the-premise` 原则：需求、度量、验收标准本身也是待验的假设；任务膨胀或指标失真时先回头检验前提，不在错的题上加速。
- 强化 `encode-lessons-in-structure`：重复纠正优先升到结构层；验证检查能抓住违规且放过合法行为后，仅删已覆盖的重复提醒，并清理被替代的旧代码路径与示例。
- `sop-verify` 补上验证地图的维护循环：按影响面驱动、区分文档漂移/驱动缺口/产品回归、只更新实际失效的地图或脚本；维护步骤的编辑范围限验证技能目录。
- 新增 `references/eval.md`：先定判据、独立上下文配对对照、按需检查噪声与做消融；按目标选择稳定性或有限重试指标，明确小样本和未受控变量的结论边界。

**迁移修复**
- `migrate-v4-to-v5` 生成的 `legacy-*.mdc` 现在会补登记进 `CODEBUDDY.md` 的规则表。此前迁移只写文件不登记入口，几十 K 的按需规则成了「存在但没人知道」的隐形文件（`gen-rules` 在迁移之前就跑完，看不到它们）。已登记时重跑不重复插入。
- 入口文案由「另外两个由 harness 自动加载」改为「其余由 harness 自动加载」，避免规则文件增减后说错数量。

### v5.0 — 三层分离 + 行为测试

**结构**
- 新增 `sop-work`（用户级通用方法：16 条原则 + 6 个剧本 + prompting.md + worker.md）
- 新增 `sop-init`（项目初始化，脚本扫描代替 AI 填坑）
- 新增 `sop-verify`（验证技能生成器，借鉴 pstack 的 create-verification-skill）
- `sop-init-frontend` 标记废弃，转发到 `sop-init`
- 移除 `ui-skill-router`（harness 原生插件/Skill 机制已覆盖，自研路由必然过时）

**核心机制**
- `scan-repo.mjs`：从真实代码读出 40+ 项事实，消灭 67 个占位符
- `gen-rules.mjs`：生成原生 `.mdc`（`alwaysApply` 控制常驻 vs 按需）
- `scan-lib.mjs`：扫描与门禁共用逻辑，**保证基线数字与门禁数字同口径**
- 存量基线制：存量豁免不阻断，新增判 FAIL 拦住
- Stop hook：AI 宣布完成时强制过门禁
- `sop-check` v5.0：预算只管常驻层；新增「门禁接入」「验证能力」检查项

**修复**
- 修 `colorAllowPatterns` 语义混用（路径 vs 色值）导致色值豁免从不生效
- 修 `any` 计数口径（门禁按行、扫描按次数）
- 修 `console` 正则遗漏 `error`
- 修强制层检测的文件名覆盖缺口（`.cjs` / `config.cjs` 变体）
- 修版本提取对 scoped 包（`@radix-ui/...`）取错值
- 修依赖前缀匹配（查 `react` 命中 `react-router`）
- 修 TODO 否定语境词表缺「有无/不应」

**清理与安装加固**
- 真正删除 `skills/ui-skill-router/` 源码目录——CHANGELOG 声称已移除，实际源码仍在仓库里
- `install.sh` 不再硬编码版本号，改为从 `SOP-VERSION` 派生（此前对外仍宣称 "v4.5"）
- `install.sh` 安装时**主动清理**已移除 Skill 的用户级残留（旧 `ui-skill-router` 会被留在 `~/.workbuddy/skills/` 被 AI 读到）
- `install.sh` 安装时排除 `_archive`（v4 历史归档不进用户级目录，避免废弃模板干扰 AI）
- `install.sh` 交互面板的 Skill 列表改为从 `SELF_SKILLS` 自动生成（此前手抄一份，只列 2 个且都是废弃的）
- `install.sh` 增加 HOME 守卫：目标路径非绝对路径时明确报错，不再在当前目录造畸形目录树
- 重画架构图为 v5.0 三层结构（此前是 v4 图，含已废弃的 `ui-skill-router` 与 L0-L3 判级）
- 清理 6 处死代码：`migrate-v4-to-v5.mjs` 的 `existingRuleNames`、`sop-check.mjs` 的
  `basename` / `repeatColorRanking`、`scan-repo.mjs` 的 `allDeps` / `cssVarFiles`、
  `scan-lib.mjs` 的 `stripLineComment`
- 消除 `scan-lib.mjs` 的 NUL 字节——它用 NUL 当正则替换的哨兵，导致该文件在 git 里
  彻底不可 review（改动只显示 "Binary files differ"），在 grep 里也搜不到任何行

**自检**
- 从 40 条静态断言 → 459 项行为测试（新增：真跑 `install.sh` 到沙箱 HOME，断言实际磁盘结果）
- 新增 4 类静态卫生检查：NUL 字节、未使用的 import、未使用的顶层变量、未使用的顶层函数
  —— 这四类**不改变运行结果**，行为测试抓不到，只能 grep 源码

### v4.5 及更早

见 git 历史。
