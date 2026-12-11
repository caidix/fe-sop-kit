#!/usr/bin/env bash
# ==============================================================================
# fe-sop-kit 互动式安装脚本
#
# 版本不在这里硬编码——运行时从 skills/*/SKILL.md 的 SOP-VERSION 派生。
# v4.5 时期这里写死 "v4.5"，仓库升到 v5.0 后安装脚本仍对外宣称 v4.5。
#
# 自有 Skill（本仓库维护，始终安装）：
#   - sop-mode        — 非平凡工程任务的轻量分流入口
#   - sop-work        — 通用工作方法（原则 + 剧本），用户级装一次，所有项目共用
#   - sop-init        — 项目 SOP 初始化（扫描真实代码 → 生成原生 .mdc 规则）
#   - sop-verify      — 按需生成项目级真实行为验证技能
#   - sop-init-frontend — v4.x 兼容入口（v5.0 起标记为废弃，自动转发到 sop-init）
#
# 推荐外部 Skill（按需选择）：
#   React 生态：npx skills add vercel-labs/agent-skills
#     react-best-practices / web-design-guidelines / composition-patterns
#   Vue 生态：npx skills add vuejs-ai/skills
#     vue-best-practices / vue-router-best-practices / vue-pinia-best-practices
#     create-adaptable-composable / vue-testing-best-practices / vue-debug-guides 等
#
# 用法：
#   Windows：直接双击或用 cmd/PowerShell 运行  scripts\install.bat
#   Git Bash / Terminal：          bash scripts/install.sh
#   非互动模式（CI，装到两个工具）：bash scripts/install.sh --all-react|--all-vue|--all
#   只装单个工具（仍会问框架）：    bash scripts/install.sh workbuddy|codebuddy
#   帮助：                          bash scripts/install.sh --help
# ==============================================================================

set -euo pipefail

# ── 环境守卫：必须是 bash（避免 sh / dash 因数组和 [[ ]] 报语法错）──
if [ -z "${BASH_VERSION:-}" ]; then
  echo "❌ 本脚本需要 bash 运行。" >&2
  echo "   请用以下任一方式：" >&2
  echo "     • Git Bash / Terminal 中执行： bash scripts/install.sh" >&2
  echo "     • Windows cmd/PowerShell 中执行： scripts\\install.bat" >&2
  exit 1
fi

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# ── HOME 守卫：目标路径必须是真绝对路径 ──
# 实测机制：Git Bash 会把 HOME="C:\Users\xxx" 里的反斜杠吃掉，变成 "C:/Users/xxx"。
# 这在 POSIX 语义下**不是绝对路径**（不以 / 开头），于是 mkdir -p "$HOME/..." 会在
# **当前目录**造出 "C:/Users/xxx" 这样的畸形目录树——本仓库就曾留下过
# "C:Users<用户名>/" 这种垃圾。
# 判据不选 HOME 的字面形态（各层环境转换规则不一，靠猜），而是直接验证
# 「拼出来的目标路径是不是绝对路径」——这才是会不会造垃圾的真正原因。
if [ -z "${HOME:-}" ]; then
  echo "❌ 未检测到 HOME 环境变量，无法确定安装目录。" >&2
  exit 1
fi
case "$HOME/.workbuddy" in
  /*) : ;;                       # /home/xxx、/c/Users/xxx —— 正常
  *)
    echo "❌ HOME 不是有效路径：$HOME" >&2
    echo "   Git Bash 里 HOME 应形如 /c/Users/<用户名>。" >&2
    echo "   当前形态会让安装目录被创建到「当前目录」下，产生畸形目录树。" >&2
    echo "   可先执行：export HOME=\"/c/Users/<用户名>\"" >&2
    exit 1
    ;;
esac

# ── 版本单一真源：从 skills/*/SKILL.md 的 SOP-VERSION 派生 ──
# 之前这里硬编码 "v4.5"，仓库升到 v5.0 后安装脚本仍对外宣称 v4.5。
# 改为派生后，对外显示的版本永远跟得上。
read_kit_version() {
  local v
  v="$(grep -rhoE 'SOP-VERSION: [0-9.]+' "$KIT_DIR"/skills/*/SKILL.md 2>/dev/null | head -1 | awk '{print $2}')"
  [ -z "$v" ] && v="unknown"
  printf '%s' "$v"
}
KIT_VERSION="$(read_kit_version)"

# 自有 Skill（本仓库维护，始终安装）。
# 注释里写明各自职责——安装提示从 SELF_SKILLS 自动生成，
# 不要再在别处手抄一份列表（v4.5 的 UI 面板就漏写了 sop-work / sop-init / sop-verify）。
SELF_SKILLS=(
  "sop-mode"
  "sop-work"
  "sop-init"
  "sop-verify"
  "sop-init-frontend"
)

# 已从 kit 移除的 Skill：安装时从用户级目录**主动删除**。
# 不删的后果：升级后 ~/.workbuddy/skills/ui-skill-router/ 仍在，
# AI 扫描用户级 Skill 时会读到已废弃的模板——比「没升级」更危险。
# 注意：只列 kit 自有的名字。react-best-practices / vue-best-practices 虽已废弃，
# 但官方生态用的是**同名** Skill（npx skills add），自动删会误伤，只能提示手动清理。
REMOVED_SKILLS=(
  "ui-skill-router"
)

# 每个自有 Skill 的一句话说明（bash 3.2 无关联数组，用 case 实现）
skill_desc() {
  case "$1" in
    sop-mode)          echo "非平凡工程任务的轻量分流入口" ;;
    sop-work)          echo "通用工作方法（原则 + 剧本），用户级装一次，所有项目共用" ;;
    sop-init)          echo "项目 SOP 初始化（扫描真实代码 → 生成原生 .mdc 规则）" ;;
    sop-verify)        echo "按需生成项目级真实行为验证技能" ;;
    sop-init-frontend) echo "v4.x 兼容入口（已废弃，自动转发到 sop-init）" ;;
    *)                 echo "" ;;
  esac
}

# 推荐外部 Skill 安装命令
REACT_SKILL_CMD="npx skills add vercel-labs/agent-skills"
VUE_SKILL_CMD="npx skills add vuejs-ai/skills"

# ── 安装用户级 Skill ──
# 记录 kit 溯源信息：项目初始化时要把真实 commit 写进 AGENTS.md 的 SOP-KIT-COMMIT，
# 才能支持「比对远端 commit 判断 git 上是否已有新版本」。没有这个信息，
# 版本检测只能退化成比版本号——那会漏掉「版本号未变但模板已改」的情况。
write_kit_source() {
  local skill_dir="$1"
  local commit repo
  commit="$(git -C "$KIT_DIR" rev-parse HEAD 2>/dev/null || echo unknown)"
  repo="$(git -C "$KIT_DIR" config --get remote.origin.url 2>/dev/null || echo unknown)"
  [ -z "$commit" ] && commit="unknown"
  [ -z "$repo" ] && repo="unknown"
  cat > "$skill_dir/kit-source.json" <<EOF
{
  "version": "$KIT_VERSION",
  "commit": "$commit",
  "repo": "$repo",
  "installedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF
}

install_to() {
  local tool="$1"
  local skills_dir

  case "$tool" in
    workbuddy) skills_dir="$HOME/.workbuddy/skills" ;;
    codebuddy) skills_dir="$HOME/.codebuddy/skills" ;;
    *) echo "❌ 未知工具: $tool（可选: workbuddy / codebuddy）" >&2; return 1 ;;
  esac

  mkdir -p "$skills_dir"

  # 清理已从 kit 移除的 Skill 残留。
  # 为什么必须主动删：升级只覆盖 kit 仍在维护的 Skill，已移除的会留在
  # ~/.workbuddy/skills/ 里被 AI 读到——「残留旧模板」比「没升级」更危险。
  for skill in "${REMOVED_SKILLS[@]}"; do
    local removed_dst="$skills_dir/$skill"
    if [[ -d "$removed_dst" ]]; then
      rm -rf "$removed_dst"
      echo "  ✗ $skill（已移除，清理残留）"
    fi
  done

  for skill in "${SELF_SKILLS[@]}"; do
    local src="$KIT_DIR/skills/$skill"
    if [[ ! -d "$src" ]]; then
      echo "  ⚠️  跳过 $skill（源目录不存在: $src）"
      continue
    fi
    # 先删后装，不能直接 cp 覆盖：cp -R 是「合并」，新版删掉的文件会留在旧目录里
    # （版本碎片）。实测：v4.5 删掉的模板文件在升级后依然存在于 ~/.workbuddy/skills/，
    # 而 Skill 目录一旦残留旧文件，AI 可能读到已废弃的模板——比「没升级」更危险。
    local dst="$skills_dir/$skill"
    rm -rf "$dst"
    cp -Rf "$src" "$dst"
    # _archive 是 v4 的历史归档（275K），只用于 kit 仓库内回退，不装进用户级目录：
    # 归档里的 v4 模板（含已废弃的 ui-skill-router 说明）一旦进了 ~/.workbuddy/skills/，
    # AI 扫描用户级 Skill 时就会读到——正是「归档是为了不干扰 AI」要防的事。
    if [[ -d "$dst/_archive" ]]; then
      rm -rf "$dst/_archive"
      echo "    ↳ 已排除 _archive（v4 历史归档，不装入用户级）"
    fi
    echo "  ✓ $skill"
  done

  # 溯源信息：sop-init 与 sop-init-frontend 都会向项目写入 SOP-VERSION/COMMIT，
  # 需要 kit-source.json 才能支持「比对远端 commit 判断是否有新版本」。
  # 源目录与目标目录相同时跳过，避免在 kit 仓库里生成脏文件。
  for skill in "sop-init" "sop-init-frontend"; do
    local installed_sop="$skills_dir/$skill"
    if [[ -d "$installed_sop" && "$installed_sop" != "$KIT_DIR/skills/$skill" ]]; then
      write_kit_source "$installed_sop"
      echo "    ↳ $skill 溯源：$(cat "$installed_sop/kit-source.json" 2>/dev/null | tr -d '\n' | sed 's/  */ /g' | cut -c1-110)"
    fi
  done

  echo "✅ 自有 Skill 已安装到 $skills_dir"
}

# ── 互动式选择框架 ──
interactive_choose() {
  echo ""
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "  fe-sop-kit v${KIT_VERSION} — Skill 安装"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo ""
  echo "  自有 Skill（始终安装）："
  # 从 SELF_SKILLS 自动生成，避免手抄一份列表后与实际安装内容脱节
  local skill
  for skill in "${SELF_SKILLS[@]}"; do
    echo "    • $skill — $(skill_desc "$skill")"
  done
  echo ""
  echo "  你主要开发哪些框架？"
  echo "    [1] React 项目为主（安装 Vercel 官方 Skill）"
  echo "    [2] Vue 项目为主（安装 Vue 官方 Skill）"
  echo "    [3] 两者都装"
  echo "    [4] 跳过官方 Skill，只装自有 Skill"
  echo ""

  local choice=""
  read -r -p "  请选择 [1-4] (默认: 3): " choice || choice=""
  choice="${choice:-3}"

  case "$choice" in
    1) EXTRA_SKILLS="react" ;;
    2) EXTRA_SKILLS="vue" ;;
    3) EXTRA_SKILLS="both" ;;
    4) EXTRA_SKILLS="none" ;;
    *) echo "  ⚠️  无效选择，默认跳过官方 Skill"; EXTRA_SKILLS="none" ;;
  esac
}

# ── 输出推荐安装指令 ──
print_skill_suggestions() {
  case "${EXTRA_SKILLS:-none}" in
    react)
      echo ""
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      echo "  📦 React 官方 Skill（建议安装）"
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      echo ""
      echo "  安装命令（复制到终端执行）："
      echo ""
      echo "    $REACT_SKILL_CMD"
      echo ""
      echo "  包含：react-best-practices（40+ 性能规则）"
      echo "        web-design-guidelines（100+ UI 审查规则）"
      echo "        composition-patterns（组件 API 设计）"
      echo "  安装后 SOP 自动检测并激活，不安装也可正常开发（会降级）。"
      ;;
    vue)
      echo ""
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      echo "  📦 Vue 官方 Skill（建议安装）"
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      echo ""
      echo "  安装命令（复制到终端执行）："
      echo ""
      echo "    $VUE_SKILL_CMD"
      echo ""
      echo "  包含：vue-best-practices / vue-router-best-practices"
      echo "        vue-pinia-best-practices / create-adaptable-composable"
      echo "        vue-testing-best-practices / vue-debug-guides（共 8 个）"
      echo "  安装后 SOP 自动检测并激活，不安装也可正常开发（会降级）。"
      ;;
    both)
      echo ""
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      echo "  📦 React + Vue 官方 Skill（建议安装）"
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      echo ""
      echo "  安装命令（复制到终端执行）："
      echo ""
      echo "    $REACT_SKILL_CMD    # React 生态（3 个 Skill）"
      echo "    $VUE_SKILL_CMD      # Vue 生态（8 个 Skill）"
      echo ""
      echo "  React 包含：react-best-practices / web-design-guidelines / composition-patterns"
      echo "  Vue 包含：vue-best-practices / vue-router / vue-pinia / composable 等 8 个"
      echo "  安装后 SOP 自动检测并激活，不安装也可正常开发（会降级）。"
      ;;
    none)
      echo ""
      echo "  ℹ️  跳过官方 Skill。需要时手动执行："
      echo "    React: $REACT_SKILL_CMD"
      echo "    Vue:   $VUE_SKILL_CMD"
      ;;
  esac
}

# ── 参数解析 ──
arg="${1:-}"
TOOLS=()
EXTRA_SKILLS=""
SKIP_TOOL_PROMPT=0

case "$arg" in
  # 非交互模式的工具维度统一为「两个都装」：CI 里只装一半工具几乎总是意外。
  # 只想装单个工具时用显式的 workbuddy / codebuddy 参数。
  --all-react) TOOLS=(workbuddy codebuddy); EXTRA_SKILLS="react" ;;
  --all-vue)   TOOLS=(workbuddy codebuddy); EXTRA_SKILLS="vue" ;;
  --all)       TOOLS=(workbuddy codebuddy); EXTRA_SKILLS="both" ;;
  workbuddy)   TOOLS=(workbuddy);     SKIP_TOOL_PROMPT=1 ;;
  codebuddy)   TOOLS=(codebuddy);     SKIP_TOOL_PROMPT=1 ;;
  -h|--help)   TOOLS=(); SKIP_TOOL_PROMPT=1; SHOW_HELP=1 ;;
  "")          : ;;  # 互动模式：工具 + 框架都问
  *) echo "❌ 未知参数: $arg" >&2
     echo "   用法: bash scripts/install.sh [--all-react|--all-vue|--all|workbuddy|codebuddy]" >&2
     exit 1 ;;
esac

if [[ "${SHOW_HELP:-0}" -eq 1 ]]; then
  cat <<'HELP'
用法: bash scripts/install.sh [参数]

  （无参数）           互动模式：依次选择 AI 工具与框架
  workbuddy           只装到 WorkBuddy（框架仍会询问）
  codebuddy           只装到 CodeBuddy（框架仍会询问）
  --all-react         两个工具 + React 生态建议（CI 用）
  --all-vue           两个工具 + Vue 生态建议（CI 用）
  --all               两个工具 + React/Vue 生态建议
  -h, --help          显示本帮助

说明：Skill 安装在用户级（~/.workbuddy/skills 与 ~/.codebuddy/skills），
      升级一次所有项目通用；框架官方 Skill 只会打印安装命令，不会自动执行。
HELP
  exit 0
fi

# 互动模式：先选工具（除非已用 workbuddy/codebuddy 指定），再选框架
if [[ ${#TOOLS[@]} -eq 0 ]]; then
  echo ""
  echo "  安装到哪个 AI 工具？"
  echo "    [w] WorkBuddy（默认）"
  echo "    [c] CodeBuddy"
  echo "    [a] 两者都装"
  tool_choice=""
  read -r -p "  请选择 [w/c/a] (默认: w): " tool_choice || tool_choice=""
  tool_choice="${tool_choice:-w}"
  case "$tool_choice" in
    w|W) TOOLS=(workbuddy) ;;
    c|C) TOOLS=(codebuddy) ;;
    a|A) TOOLS=(workbuddy codebuddy) ;;
    *) echo "  ⚠️  无效，默认 WorkBuddy"; TOOLS=(workbuddy) ;;
  esac
  interactive_choose
elif [[ $SKIP_TOOL_PROMPT -eq 1 ]]; then
  # workbuddy / codebuddy 直装，但框架仍需选择
  interactive_choose
fi

# 执行安装
for tool in "${TOOLS[@]}"; do
  install_to "$tool"
done

print_skill_suggestions

# 清理旧版 Skill
echo ""
echo "  🧹 如之前安装过本仓库 v3.x 的旧版 Skill，需手动清理："
echo "     （它们与官方 Skill 同名，脚本不能替你删——删错会连官方的一起没了）"
if [[ -d "$HOME/.workbuddy/skills/react-best-practices" ]]; then
  echo "    rm -rf ~/.workbuddy/skills/react-best-practices  # v3.0 废弃 → 改用 vercel-labs/agent-skills"
fi
if [[ -d "$HOME/.workbuddy/skills/vue-best-practices" ]]; then
  echo "    rm -rf ~/.workbuddy/skills/vue-best-practices    # v3.2 废弃 → 改用 vuejs-ai/skills"
fi

echo ""
echo "🎉 安装完成！"
echo "   1. 重启对应的 AI 工具"
echo "   2. 在任意前端项目输入「初始化 SOP」→ 生成项目规范"
echo "   3. 已初始化项目输入「更新 SOP」→ 同步最新 rules"
echo "   4. 更新 kit 本体：git -C <kit 目录> pull && bash scripts/install.sh"
echo "      （Skill 是用户级安装，升级一次所有项目通用）"
echo ""
echo "   💡 未在本机安装 Skill 的同事，也能升级项目内的 SOP："
echo "      git clone --depth 1 https://github.com/caidix/fe-sop-kit.git <临时目录>"
echo "      然后执行："
echo "        node <临时目录>/skills/sop-init/scripts/migrate-v4-to-v5.mjs --dry-run"
echo "        node <临时目录>/skills/sop-init/scripts/migrate-v4-to-v5.mjs"
echo "      （项目内的 ai-context/sop-upgrade.md 也有该流程说明）"
