---
name: sop-init
description: 为前端项目生成轻量 SOP——原生 .codebuddy/rules + CODEBUDDY.md + 门禁脚本 + 验证技能。触发词：初始化 SOP、给项目加 AI 规范、生成项目上下文、sop-init。也用于把 v4.x 的旧式 SOP（ai-context/rules 大文件集）迁移到 v5 轻量结构。
---

<!-- SOP-VERSION: 5.1 -->

# sop-init — 项目 SOP 初始化

## 目标

给项目一份**AI 真的会用、且不占上下文**的规范。

v4.x 的做法是生成 10 个大 md 文件 + 67 个占位符让 AI 填。填漏了没人知道，填错了也查不出。**v5.0 换成：能用脚本读出来的，一个字都不问 AI。**

产出四样东西：

| 产出 | 位置 | 大小量级 | 谁维护 |
|---|---|---|---|
| 铁律 | `.codebuddy/rules/baseline.mdc` | ~800 字符，常驻 | 团队 |
| 技术栈与归属 | `.codebuddy/rules/stack.mdc` | ~1100 字符，按需 | 团队 |
| 存量债基线 | `.codebuddy/rules/debt.mdc` | ~900 字符，按需 | 脚本刷新 |
| 入口 | `CODEBUDDY.md` | ~650 字符 | 团队 |

外加门禁脚本与验证技能（可选但推荐）。

---

## 步骤

### 1. 扫描（只读，必须先跑）

```bash
node <kit>/skills/sop-init/scripts/scan-repo.mjs
```

产出 `.sop/scan.json`——框架、路由、状态、样式、token、目录分层、强制层、CI、存量债、代码风格，全部从真实代码读出。

**这一步不需要 AI 判断。** 不要手工去 grep 一遍，脚本已经做了。

扫完先看这三行，它们决定后面怎么写：

- `framework.category` —— React / Vue / 其他，决定生成哪套风格约定
- `enforcement.hasAny` —— 有没有机器强制层，决定要不要补
- `ci.detected` + `ci.hasSopCheck` —— 检查会不会被自动执行

### 2. 生成规则初稿

```bash
node <kit>/skills/sop-init/scripts/gen-rules.mjs
```

产出 4 个文件。**不要手写这些文件**——脚本已经读了真实代码，手写只会引入与代码不符的描述。

如果项目已有 `.codebuddy/rules/`，先看有没有内容需要保留；有则合并，不要直接覆盖。

### 3. 补脚本读不出来的部分 ★

**这一步才是你的主要工作。** 脚本读得出"用什么框架"，读不出"这个团队的红线是什么"。

**必做**——编辑 `baseline.mdc` 末尾的「需要人确认的红线」，把示例换成真红线：

- 金额/时间的单位口径（整数分？服务端时间？）
- 生产环境的硬约束（禁 mock？必须带鉴权？）
- 必须走特定流程的操作（发布？灰度？回滚？）
- 团队踩过的坑导致的具体禁止项

**按需**——新建 `.codebuddy/rules/traps.mdc`（`alwaysApply: false`）：

> 项目踩过的坑与历史陷阱。**只写脚本查不出来的东西**：某个组件库版本的坑、某个接口的历史行为、某个构建配置的坑。

不要在这里写通用最佳实践——那是 `sop-work` 的事，重复一遍只会让两边都过时。

### 4. 装门禁（推荐，但不强求）

把门禁脚本装进项目：

```bash
cp <kit>/skills/sop-init/scripts/sop-check.mjs <project>/scripts/
cp <kit>/skills/sop-init/scripts/lib/scan-lib.mjs <project>/scripts/lib/
```

然后在 `package.json` 加：

```json
{ "scripts": { "sop:check": "node scripts/sop-check.mjs" } }
```

**CI 用默认模式，不要加 `--strict`。** 新增回归已经判 FAIL，默认模式就能拦住。
`--strict` 会把「能力缺失」类（强制层未接入、验证技能缺失）也变成阻断——
那是「还没搭建」的一次性工作，在团队动手之前就红屏，只会逼他们关掉检查。
存量清干净、能力补齐后再收紧。

并接进 CI。**检查不被自动执行等于没有检查**——这是 v4.x 最大的断裂。

hook 接入见 `templates/settings.json.template`。

⚠️ **检查 `.gitignore`**：很多项目为了放本地配置忽略了整个 `.codebuddy/`。
规则文件必须入库，否则**团队其他人根本拿不到规范**——规则存在但等于没有。

```gitignore
# 保留：规则与门禁脚本要入库
.codebuddy/settings.local.json

# .sop/ 里两个文件性质不同，别一刀切
.sop/scan.json      # 机器产物，随时可重新生成 → 忽略
# .sop/baseline.json 必须入库！
```

**`.sop/baseline.json` 必须入库。** 它不是本地缓存，是**团队共享的存量契约**——
记录"当前有多少硬编码色值算存量、多少算新增"。

如果它被忽略，CI 全新检出时压根没有基线文件，于是：

1. 所有存量色值全部裸报（实测：133 处）；
2. `--strict` 退出码 1 → **流水线永远是红的**；
3. 团队的唯一出路是关掉检查 → 回到 v4「检查形同虚设」。

门禁会主动检测这个状态并判 FAIL（`git check-ignore` 判定，覆盖所有忽略来源）。

⚠️ **`.codebuddy/rules/debt.mdc` 也必须入库。**

它是 `.sop/baseline.json` 的「人读版」——同一份存量事实的两处投影：
一个给机器判回归用，一个给人和 AI 看。

**两处必须永远一致。** 账本会骗人：人和 AI 都拿它当判断依据
（"还剩 87 处，清理压力不大"），而它可能早就不准了。

门禁会校验两者是否一致，不一致判 FAIL（乐观、悲观、漏项三个方向都拦）。
`--refresh` 会同步账本——**基线刷新了账本没刷新，就是在制造一个骗人的文档**。

需要关掉这项校验时（`sop.config.json`）：

```json
{ "checks": { "debtDocConsistency": false } }
```

但不建议关：账本和基线分叉时，没有任何机制会发现。

### 5. 生成验证技能（按需）

只有用户要求建立可复用的行为验证能力，或当前初始化范围明确包含验证基建时，才运行 `sop-verify`。不要把它作为每次 SOP 初始化的默认附加项。

如果用户只是要求验证某次改动，优先复用项目已有测试、脚本和运行方式，不要因此新建一套验证技能。若生成过程需要新增依赖、连接外部服务或改变项目启动配置，先说明具体影响并取得同意。

### 6. 收尾

- 在 `CODEBUDDY.md` 顶部加 kit 溯源标记（`SOP-KIT-REPO` / `SOP-KIT-COMMIT`），供升级时比对。
- 告诉用户三件事：生成了什么、**还需要他补什么**、怎么跑门禁。

---

## 硬规则

1. **禁止手写脚本能读出来的东西。** 框架版本、目录结构、色值数量——这些写进去就会过时。
2. **禁止复制通用方法论进项目。** 通用方法在用户级 `sop-work` Skill 里。项目只放项目私有的。
3. **禁止用 `{{占位符}}`。** v4.x 的 67 个占位符是这套 SOP 最大的负担来源，已废弃。
4. **存量债要写下来。** 数字要能下降。新增同类问题算回归。
5. **规则要能触发。** 写一条规则前问：能不能变成 lint 或脚本？能就变。

---

## 迁移 v4.x → v5.0

老项目长这样：`AGENTS.md` + `ai-context/rules/*.md`（10 个大文件）+ `ai-context/` 一堆文档。

迁移器：

```bash
node <kit>/skills/sop-init/scripts/migrate-v4-to-v5.mjs --dry-run
node <kit>/skills/sop-init/scripts/migrate-v4-to-v5.mjs
```

它做三件事：
1. 跑扫描，生成 v5 的 4 个文件
2. 把 `ai-context/rules/*.md` 的**内容**按主题归并进新的 `.mdc`（内容不丢，只是换了载体）
3. 把 `ai-context/` 里其他文档移进 `ai-context/archive/`，不再常驻

**保留**：`ai-context/design-tokens.md`（token 真源是被代码引用的）、`sop-upgrade.md`（升级流程）。
**归档**：其余说明性文档。

迁移完跑一次门禁确认没漏。

---

## 不要做的事

- 不要为了"完整"而生成项目用不到的文件。
- 不要把所有历史文档都搬进 rules——搬进去就是搬进上下文。
- 不要在项目里写通用 React/Vue 最佳实践——装官方 Skill 或用 `sop-work`。
