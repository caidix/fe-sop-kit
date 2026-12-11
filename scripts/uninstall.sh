#!/usr/bin/env bash
# ==============================================================================
# fe-sop-kit 卸载脚本
#
# 只删除 kit 自己装进用户级目录的 Skill，**不碰任何别的东西**：
#   · 不碰第三方 Skill（react-best-practices / vue-best-practices 等同名官方 Skill）
#   · 不碰项目内的产物（CODEBUDDY.md、.codebuddy/rules/、scripts/sop-check.mjs、
#     .sop/、sop.config.json）——那些是项目的规范资产，删了等于删掉团队约定
#   · 不碰 skills 根目录本身（里面还有别人的 Skill）
#
# 为什么需要它：install.sh 是「先 rm -rf 再 cp」，装错了或想回退时，
# 让人手动敲 rm -rf ~/.workbuddy/skills/sop-* 风险很高——通配符一旦写错，
# 删掉的就是别人的 Skill。
#
# 用法：
#   预览（不删任何东西）：  bash scripts/uninstall.sh --dry-run
#   交互确认后删除：        bash scripts/uninstall.sh
#   非交互（CI / 脚本）：    bash scripts/uninstall.sh --yes
#   指定工具：              bash scripts/uninstall.sh workbuddy|codebuddy
#   Windows：               scripts\uninstall.bat
# ==============================================================================

set -euo pipefail

# ── 环境守卫：必须是 bash（避免 sh / dash 因数组和 [[ ]] 报语法错）──
if [ -z "${BASH_VERSION:-}" ]; then
  echo "❌ 本脚本需要 bash 运行。" >&2
  echo "   请用以下任一方式：" >&2
  echo "     • Git Bash / Terminal 中执行： bash scripts/uninstall.sh" >&2
  echo "     • Windows cmd/PowerShell 中执行： scripts\\uninstall.bat" >&2
  exit 1
fi

# ── HOME 守卫：目标路径必须是真绝对路径 ──
# 与 install.sh 同一条守卫，且**在卸载场景下更关键**：
# HOME 若是盘符形态（被吃掉反斜杠的 C:\Users\xxx → C:/Users/xxx），在 POSIX 语义下
# 不是绝对路径，rm -rf "$HOME/..." 会变成**相对路径删除**——删掉的是当前目录下
# 的同名目录。安装时造垃圾，卸载时删错东西，后者不可逆。
if [ -z "${HOME:-}" ]; then
  echo "❌ 未检测到 HOME 环境变量，无法确定卸载目录。" >&2
  exit 1
fi
case "$HOME/.workbuddy" in
  /*) : ;;                       # /home/xxx、/c/Users/xxx —— 正常
  *)
    echo "❌ HOME 不是有效路径：$HOME" >&2
    echo "   当前形态会让卸载目标变成相对路径，rm -rf 会删到当前目录下。" >&2
    echo "   可先执行：export HOME=\"/c/Users/<用户名>\"" >&2
    exit 1
    ;;
esac

# ── 待卸载清单 ──
# 必须与 install.sh 的 SELF_SKILLS 保持一致（自检里有断言比对两边）。
# 只列 kit 自有的名字——第三方同名 Skill 一律不动。
UNINSTALL_SKILLS=(
  "sop-mode"
  "sop-work"
  "sop-init"
  "sop-verify"
  "sop-init-frontend"
)

# kit 曾经安装、现已从仓库移除的 Skill 残留。
# install.sh 升级时会主动清理它们；卸载时一并清掉，避免留下没人维护的目录。
LEGACY_SKILLS=(
  "ui-skill-router"
)

# ── 参数解析 ──
DRY=0
ASSUME_YES=0
SHOW_HELP=0
TOOLS=()

for a in "$@"; do
  case "$a" in
    --dry-run)   DRY=1 ;;
    -y|--yes)    ASSUME_YES=1 ;;
    -h|--help)   SHOW_HELP=1 ;;
    workbuddy)   TOOLS+=(workbuddy) ;;
    codebuddy)   TOOLS+=(codebuddy) ;;
    *) echo "❌ 未知参数: $a" >&2
       echo "   用法: bash scripts/uninstall.sh [--dry-run] [--yes] [workbuddy|codebuddy]" >&2
       exit 1 ;;
  esac
done

if [[ "$SHOW_HELP" -eq 1 ]]; then
  cat <<'HELP'
用法: bash scripts/uninstall.sh [参数]

  （无参数）     交互模式：列出将删除的目录，确认后删除
  --dry-run      只列出将删除的目录，不删任何东西
  -y, --yes      跳过确认直接删除（CI / 脚本用）
  workbuddy      只卸载 WorkBuddy 侧
  codebuddy      只卸载 CodeBuddy 侧
  -h, --help     显示本帮助

说明：只删除 kit 自有的 Skill（sop-*）与 kit 已移除的残留（ui-skill-router）。
      第三方 Skill、skills 根目录、项目内的 CODEBUDDY.md / .codebuddy/ /
      scripts/sop-check.mjs / .sop/ / sop.config.json 都不会被触碰。
HELP
  exit 0
fi

skills_dir_of() {
  case "$1" in
    workbuddy) printf '%s' "$HOME/.workbuddy/skills" ;;
    codebuddy) printf '%s' "$HOME/.codebuddy/skills" ;;
    *) return 1 ;;
  esac
}

# ── 路径安全校验：三重门，全部通过才允许 rm -rf ──
# 1) 必须是绝对路径          —— 挡住 HOME 畸形导致的相对路径删除
# 2) 必须位于 skills 根目录下 —— 挡住任何越界路径
# 3) 目录名必须在白名单里     —— 挡住清单外的任何目录
assert_safe_target() {
  local p="$1" base allowed

  case "$p" in
    /*) : ;;
    *) echo "❌ 拒绝删除非绝对路径：$p" >&2; return 1 ;;
  esac

  case "$p" in
    "$HOME/.workbuddy/skills/"*|"$HOME/.codebuddy/skills/"*) : ;;
    *) echo "❌ 拒绝删除 skills 目录之外的路径：$p" >&2; return 1 ;;
  esac

  base="${p##*/}"
  for allowed in "${UNINSTALL_SKILLS[@]}" "${LEGACY_SKILLS[@]}"; do
    if [[ "$base" == "$allowed" ]]; then
      return 0
    fi
  done
  echo "❌ 拒绝删除白名单之外的目录：$p" >&2
  return 1
}

# ── 收集目标 ──
# 未指定工具时自动探测：哪个 skills 目录里确实装着 kit 的 Skill 就处理哪个。
if [[ ${#TOOLS[@]} -eq 0 ]]; then
  for t in workbuddy codebuddy; do
    d="$(skills_dir_of "$t")"
    [[ -d "$d" ]] || continue
    for s in "${UNINSTALL_SKILLS[@]}" "${LEGACY_SKILLS[@]}"; do
      if [[ -d "$d/$s" ]]; then
        TOOLS+=("$t")
        break
      fi
    done
  done
fi

TARGETS=()
for t in "${TOOLS[@]:-}"; do
  [[ -n "$t" ]] || continue
  d="$(skills_dir_of "$t")"
  [[ -d "$d" ]] || continue
  for s in "${UNINSTALL_SKILLS[@]}" "${LEGACY_SKILLS[@]}"; do
    if [[ -d "$d/$s" ]]; then
      TARGETS+=("$d/$s")
    fi
  done
done

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  echo "ℹ️  没有检测到已安装的 fe-sop-kit Skill，无需卸载。"
  exit 0
fi

# 先整体校验一遍，确认前不做任何删除
for p in "${TARGETS[@]}"; do
  if ! assert_safe_target "$p"; then
    echo "   已中止，未删除任何文件。" >&2
    exit 1
  fi
done

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  fe-sop-kit 卸载"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""
echo "  将删除以下目录（${#TARGETS[@]} 个）："
for p in "${TARGETS[@]}"; do
  echo "    · $p"
done
echo ""
echo "  不会触碰：第三方 Skill、skills 根目录、"
echo "            项目内的 CODEBUDDY.md / .codebuddy/ / scripts/sop-check.mjs /"
echo "            .sop/ / sop.config.json"
echo ""

if [[ "$DRY" -eq 1 ]]; then
  echo "  🔍 --dry-run：仅预览，未删除任何文件。"
  exit 0
fi

# ── 确认 ──
# 非交互环境（CI、管道、spawnSync）必须显式 --yes：
# 静默删除是这类脚本最典型的失败方式——没人看见提示，目录就没了。
if [[ "$ASSUME_YES" -eq 0 ]]; then
  if [[ ! -t 0 ]]; then
    echo "❌ 非交互环境必须显式加 --yes 才允许删除。" >&2
    echo "   先看要删什么：bash scripts/uninstall.sh --dry-run" >&2
    exit 1
  fi
  ans=""
  read -r -p "  确认删除以上目录？输入 y 继续，其他任意键取消: " ans || ans=""
  case "$ans" in
    y|Y|yes|YES) : ;;
    *) echo ""; echo "  已取消，未删除任何文件。"; exit 0 ;;
  esac
fi

# ── 删除 ──
for p in "${TARGETS[@]}"; do
  rm -rf "$p"
  echo "  ✗ 已删除 $p"
done

echo ""
echo "✅ 卸载完成。重启对应的 AI 工具后生效。"
echo ""
echo "   项目内的 SOP 产物仍保留（它们属于项目，不属于 kit）："
echo "     CODEBUDDY.md / .codebuddy/rules/ / scripts/sop-check.mjs / .sop/ / sop.config.json"
echo "   如需一并清掉，请人工确认后逐个删除——脚本不替你做这个决定。"
echo ""
echo "   如之前装过 v3.x 的旧版同名 Skill（与官方 Skill 同名，脚本不会动）："
echo "     ~/.workbuddy/skills/react-best-practices"
echo "     ~/.workbuddy/skills/vue-best-practices"
