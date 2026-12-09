// ==============================================================================
// scan-lib.mjs — 扫描与门禁共用的底层逻辑
//
// 为什么独立成文件（v5.0）：
//   scan-repo.mjs 生成的存量基线，必须与 sop-check.mjs 门禁报出的数字同口径。
//   v4.x 时期两者各写一套正则 → 基线 102 处、门禁 40 处，用户无法判断哪个是真的。
//   口径不一致的基线比没有基线更糟：它会让人误判"已经修好了"。
//   任何一方改动扫描规则，另一方自动跟随。
//
// 本模块只做纯函数，不读文件系统、不依赖 cwd。
// ==============================================================================

// ── 颜色字面量识别 ──────────────────────────────────────────────────────────
// 代码层：Tailwind 任意值形态 -[#E1514C] / -[rgb(0,0,0,.04)] / -[hsl(0,0%,0%)]
// 不误伤：-[var(--color-primary)]（token 引用）、-[min(420px,92vw)]、-[11px]、-[calc(...)]
export const COLOR_LIT_RE = /-\[(#[0-9a-fA-F]{3,8}|rgba?\([^)\]]*\)|hsla?\([^)\]]*\))\]/g;

// 样式层：原生 CSS 声明形态 color: #fff; / background: rgba(0,0,0,.06);
export const STYLE_COLOR_RE = /(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))/g;

// 变量定义行判定：色值左侧最后一个冒号前若是变量名 → 该色值是 token 真源定义，不算违规
// 允许任意选择器前缀（.b { --my-token: #d7000f; }）
export const CSS_VAR_DEF_RE = /(--[A-Za-z0-9_-]+|@[A-Za-z0-9_-]+|\$[A-Za-z0-9_-]+):$/;

const HEX_ONLY_RE = /^#[0-9a-fA-F]{3,8}$/;

/** 样式文件里的注释行（整行注释） */
export function isCommentLine(line) {
  const t = line.trim();
  return !t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*");
}

/**
 * 扫描一行代码中的 Tailwind 任意值色值。
 * @returns {Array<{val:string, index:number}>}
 */
export function scanCodeLineColors(line) {
  const out = [];
  for (const m of line.matchAll(COLOR_LIT_RE)) out.push({ val: m[0], index: m.index });
  return out;
}

/**
 * 扫描一行样式代码中的原生色值，排除 token 定义与 url(#id) 片段引用。
 * @returns {Array<{val:string, index:number}>}
 */
export function scanStyleLineColors(line) {
  const out = [];
  for (const m of line.matchAll(STYLE_COLOR_RE)) {
    // url(#id) 是片段引用，不是颜色
    if (HEX_ONLY_RE.test(m[0]) && /url\(\s*$/.test(line.slice(0, m.index))) continue;
    // token 定义：取色值之前最后一个冒号，左侧是变量名 → 真源定义
    const before = line.slice(0, m.index);
    const colon = before.lastIndexOf(":");
    if (colon >= 0 && CSS_VAR_DEF_RE.test(before.slice(0, colon + 1).trim())) continue;
    out.push({ val: m[0], index: m.index });
  }
  return out;
}

/**
 * 构造色值豁免判定。
 *
 * v4.x 缺陷：sop-check 把 colorAllowPatterns 一律当**路径 glob** 处理，
 * 于是 `transparent` / `currentColor` / `inherit` 这类**色值**模式永远匹配不到路径，
 * 写进配置也从不生效——看起来豁免了，实际没豁免。
 * v5.0 拆成两个字段，语义互不重叠：
 *   - colorAllowPaths  路径 glob（token 真源文件、例外模块目录）
 *   - colorAllowValues 色值字面量或正则（transparent / currentColor / rgba(0,0,0,0)）
 * 旧的 colorAllowPatterns 仍可读：按「像不像路径」分流，避免存量项目升级即失效。
 *
 * @param {{paths?:string[], values?:string[], legacy?:string[]}} cfg
 * @returns {(relPath:string, val:string)=>boolean}
 */
export function makeColorAllowChecker(cfg = {}) {
  const pathRes = (cfg.paths || []).map(globToRegExp);
  const legacyPaths = [];
  const valueRes = [];
  for (const p of cfg.values || []) {
    try { valueRes.push(new RegExp(p, "i")); } catch { valueRes.push(new RegExp(escapeRe(p), "i")); }
  }
  for (const p of cfg.legacy || []) {
    // 判定语义：含路径分隔符或通配符 → 路径；否则 → 色值
    if (/[\\/]|\*|\./.test(p)) legacyPaths.push(globToRegExp(p));
    else {
      try { valueRes.push(new RegExp(p, "i")); } catch { valueRes.push(new RegExp(escapeRe(p), "i")); }
    }
  }
  const allPaths = [...pathRes, ...legacyPaths];
  return (relPath, val) => {
    if (allPaths.some((re) => re.test(relPath))) return true;
    if (val && valueRes.some((re) => re.test(val))) return true;
    return false;
  };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 统计一组文件里的色值，按「值」聚合（同一色值多次出现 = 该建 token 的信号）。
 * @param {Array<{p:string, rel:string}>} codePaths
 * @param {Array<{p:string, rel:string}>} stylePaths
 * @param {(rel:string, val:string)=>boolean} isAllowed 豁免判定
 * @returns {{code:Array, style:Array, byValue:Map<string,number>, total:number}}
 */
export function collectColorDebt(codePaths, stylePaths, isAllowed, readText) {
  const code = [];
  const style = [];
  for (const { p, rel } of codePaths) {
    const txt = readText(p);
    if (!txt) continue;
    txt.split(/\r?\n/).forEach((line, i) => {
      for (const { val } of scanCodeLineColors(line)) {
        if (isAllowed && isAllowed(rel, val)) continue;
        code.push({ at: `${rel}:${i + 1}`, val });
      }
    });
  }
  for (const { p, rel } of stylePaths) {
    const txt = readText(p);
    if (!txt) continue;
    txt.split(/\r?\n/).forEach((line, i) => {
      if (isCommentLine(line)) return;
      for (const { val } of scanStyleLineColors(line)) {
        if (isAllowed && isAllowed(rel, val)) continue;
        style.push({ at: `${rel}:${i + 1}`, val });
      }
    });
  }
  const byValue = new Map();
  for (const h of [...code, ...style]) {
    const k = h.val.toLowerCase();
    byValue.set(k, (byValue.get(k) || 0) + 1);
  }
  return { code, style, byValue, total: code.length + style.length };
}

/**
 * 按值聚合的重复色值排行（≥2 次）。
 * @returns {Array<{value:string, count:number}>}
 */
export function repeatColorRanking(byValue, limit = 10) {
  return [...byValue.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }));
}

// ── glob → RegExp（供豁免规则使用）────────────────────────────────────────
export function globToRegExpSource(g) {
  return String(g)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    // 单次扫描处理通配符，避免用哨兵字符把 "**" 暂存再还原。
    // 早期实现用 NUL 字节当哨兵，导致本文件被 git/grep 视为二进制——
    // 任何改动都只能看到 "Binary files differ"，无法 review。
    .replace(/\*\*|\*|\?/g, (m) => (m === "**" ? ".*" : m === "*" ? "[^/]*" : "[^/]"));
}
export function globToRegExp(g) {
  return new RegExp("^" + globToRegExpSource(g) + "$");
}
