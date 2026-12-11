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

// ── debt.mdc 数字区块 ───────────────────────────────────────────────────────
//
// 为什么抽到这里：
//   debt.mdc 里的数字是「给人看的存量债账本」，而 .sop/baseline.json 是
//   「机器判回归用的基线」。两者是同一份现实的两处投影。
//
//   v5.0 的 bug：gen-rules 从 scan.json 渲染 debt.mdc（一次性快照），
//   而 sop-check --refresh 只更新 baseline.json，从不回头改 debt.mdc。
//   于是代码改了、baseline 自动收敛了，debt.mdc 里的数字却永远停在生成那一刻——
//   实测 debt.mdc 写 87，门禁实测 84，差 3 处。
//   这不是小数点问题：**一个会骗人的账本比没有账本更糟**，
//   因为人和 AI 都会拿它当依据做判断（"还剩 87 处，清理压力不大"）。
//
//   修法不是让两边各自实现一遍渲染（那等于把分叉固化下来），
//   而是把渲染收进本模块：gen-rules 生成时用它，sop-check --refresh 刷新时也用它。
//   同一份输入必然得到同一份输出，两处不可能再分叉。

/**
 * 从 debt.mdc 的 Markdown 文本里解析出存量数字。
 *
 * 只解析「脚本生成的数字区块」——这些区块的格式由 renderDebtSections 固定，
 * 人工补充的内容（表格、说明）不在解析范围内，因此不会被误读。
 *
 * @param {string} text  debt.mdc 全文
 * @returns {{ styleColorCount: number|null, codeColorCount: number|null,
 *             totalColorCount: number|null, consoleCount: number|null,
 *             anyCount: number|null }}
 */
export function parseDebtNumbers(text) {
  const num = (re) => {
    const m = text.match(re);
    if (!m) return null;
    const v = parseInt(m[1], 10);
    return Number.isFinite(v) ? v : null;
  };
  return {
    styleColorCount: num(/\|\s*样式层\s*\|\s*(\d+)\s*\|/),
    codeColorCount: num(/\|\s*代码层\s*\|\s*(\d+)\s*\|/),
    totalColorCount: num(/\|\s*\*\*合计\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|/),
    consoleCount: num(/`console\.\*`[：:]\s*(\d+)\s*处/),
    anyCount: num(/`any`[：:]\s*(\d+)\s*处/),
  };
}

/**
 * 渲染 debt.mdc 的数字区块（色值表 + 代码熵）。
 *
 * 只产出「数字区块」，不产出整个文件——因为 debt.mdc 里还有强制层、CI、
 * 超长文件等区块，那些内容与存量数字无关，不该被 refresh 顺手改掉。
 * 人工在文件里补充的任何内容也原样保留。
 *
 * @param {{ styleColorCount:number, codeColorCount:number, totalColorCount:number,
 *           consoleCount:number, anyCount:number }} d
 * @param {{ value:string, count:number }[]} [repeatColors] 重复色值排名（可选）
 * @returns {string}
 */
export function renderDebtSections(d, repeatColors = []) {
  const out = [];
  if (d.totalColorCount > 0) {
    out.push("## 硬编码色值");
    out.push("");
    out.push("| 位置 | 数量 |");
    out.push("|---|---|");
    out.push(`| 样式层 | ${d.styleColorCount} |`);
    out.push(`| 代码层 | ${d.codeColorCount} |`);
    out.push(`| **合计** | **${d.totalColorCount}** |`);
    out.push("");
    if (repeatColors.length) {
      out.push("重复色值（出现 ≥2 次，应提升为 token）：");
      out.push("");
      out.push("| 色值 | 次数 |");
      out.push("|---|---|");
      for (const r of repeatColors.slice(0, 8)) {
        out.push(`| \`${r.value}\` | ${r.count} |`);
      }
      out.push("");
    }
  }
  if (d.consoleCount > 0 || d.anyCount > 0) {
    out.push("## 代码熵");
    out.push("");
    out.push(`- \`console.*\`：${d.consoleCount} 处`);
    out.push(`- \`any\`：${d.anyCount} 处`);
    out.push("");
  }
  return out.join("\n");
}

/**
 * 把 debt.mdc 里已存在的数字区块替换为新值。
 *
 * 用「按行匹配区块标题 → 重写该区块」的方式，而不是全文正则替换：
 *   - 人工在文件里加的表格、说明、注释一律保留；
 *   - 区块不存在时不凭空插入（避免把一个精简过的 debt.mdc 撑回模板形态）。
 *
 * @param {string} text    debt.mdc 原文
 * @param {object} d       新数字（同 renderDebtSections 的入参）
 * @returns {string} 更新后的文本
 */
/**
 * 把 debt.mdc 里的数字区块更新为新值。
 *
 * 用「按行匹配区块标题 → 重写该区块」的方式，而不是全文正则替换：
 *   - 人工在文件里加的表格、说明、注释一律保留；
 *   - 区块缺失时**会补上**——见下方「为什么必须补」。
 *
 * 为什么必须补区块（而不是只替换已有的行）：
 *   早期版本只做「替换已存在的行」，于是账本里少了整个区块时，
 *   refresh 会静默跳过——账本继续缺项，而门禁判它「通过」。
 *   实测：删掉 debt.mdc 的「## 代码熵」区块后跑 refresh，
 *   账本里 console 出现 0 次，门禁照样 ✔ 通过。
 *
 *   漏项比数字错更危险：数字错读者会怀疑，漏项读者根本不会知道有这回事
 *   （账本没提 console，读者就以为这块是干净的）。
 *   账本是「当前事实的投影」——现实中存在的东西，账本必须提到。
 *
 * @param {string} text    debt.mdc 原文
 * @param {object} d       新数字（同 renderDebtSections 的入参）
 * @param {{only?: string[], allowAppend?: boolean}} [opts]
 *   only        只改这些字段，其余行**原样保留**。自动收敛用：只同步真正变了的数字，
 *               不顺手改掉与本次收敛无关的内容——更不能把「新增回归」写进账本
 *               （那等于把回归记成已接受的存量）。
 *   allowAppend 是否允许补区块（默认 true，保持 --refresh 的原行为）。
 *               自动收敛必须传 false：账本缺区块是**真实缺口**，该由门禁判 FAIL
 *               让人去修，不该被一次清债顺手补上——那会掩盖问题。
 * @returns {string} 更新后的文本
 */
export function updateDebtNumbers(text, d, opts = {}) {
  const only = Array.isArray(opts.only) ? new Set(opts.only) : null;
  const allowAppend = opts.allowAppend !== false;
  const on = (k) => !only || only.has(k);
  const lines = text.split(/\r?\n/);
  const out = [];
  let i = 0;
  // 各区块的存在状态：
  //   标题在不在 —— 决定是「就地填」还是「文末追加」
  //   内容行在不在 —— 决定要不要补行
  let hasColorSection = false;
  let hasEntropySection = false;
  let hasEntropyRows = false;

  while (i < lines.length) {
    const line = lines[i];

    // ── 色值区块 ──
    if (/^##\s*硬编码色值\s*$/.test(line)) {
      hasColorSection = true;
      out.push(line);
      i++;
      // 标题与表格之间的内容（空行、表头）原样保留
      while (i < lines.length && !/^\|/.test(lines[i])) {
        out.push(lines[i]);
        i++;
      }
      // 表格行：只替换「样式层 / 代码层 / 合计」三行的数字
      while (i < lines.length && /^\|/.test(lines[i])) {
        const row = lines[i];
        if (/^\|\s*样式层\s*\|/.test(row)) {
          out.push(on("styleColorCount") ? `| 样式层 | ${d.styleColorCount} |` : row);
        } else if (/^\|\s*代码层\s*\|/.test(row)) {
          out.push(on("codeColorCount") ? `| 代码层 | ${d.codeColorCount} |` : row);
        } else if (/^\|\s*\*\*合计\*\*/.test(row)) {
          out.push(on("totalColorCount") ? `| **合计** | **${d.totalColorCount}** |` : row);
        } else out.push(row);
        i++;
      }
      continue;
    }

    // ── 代码熵区块 ──
    if (/^##\s*代码熵\s*$/.test(line)) {
      hasEntropySection = true;
      out.push(line);
      i++;
      // 区块内容到下一个 ## 标题为止
      while (i < lines.length && !/^##\s/.test(lines[i])) {
        const l = lines[i];
        if (/^-\s*`console\.\*`/.test(l)) {
          out.push(on("consoleCount") ? `- \`console.*\`：${d.consoleCount} 处` : l);
          hasEntropyRows = true;
        } else if (/^-\s*`any`/.test(l)) {
          out.push(on("anyCount") ? `- \`any\`：${d.anyCount} 处` : l);
          hasEntropyRows = true;
        } else out.push(l);
        i++;
      }
      continue;
    }

    // ── 游离的 console/any 行（没有区块标题时也要能更新）──
    if (/^-\s*`console\.\*`/.test(line)) {
      out.push(on("consoleCount") ? `- \`console.*\`：${d.consoleCount} 处` : line);
      hasEntropyRows = true;
      i++;
      continue;
    }
    if (/^-\s*`any`/.test(line)) {
      out.push(on("anyCount") ? `- \`any\`：${d.anyCount} 处` : line);
      hasEntropyRows = true;
      i++;
      continue;
    }

    out.push(line);
    i++;
  }

  // needX 必须尊重 only：不在 only 里的字段**不是本轮实测结果**，
  // 不能拿它的值去决定「要不要补区块」——否则会用保留的旧值补出一个新区块，
  // 等于把「上次扫到的数」盖章成「这次扫到的数」。
  const needColor = on("totalColorCount") && d.totalColorCount > 0;
  const needEntropy = (on("consoleCount") && d.consoleCount > 0) || (on("anyCount") && d.anyCount > 0);

  // ── 情况 2：区块标题在，但内容行不在 → 就地填进那个区块 ──
  //
  // 实测踩过的坑：只看标题会以为区块齐全，于是不补，
  // 账本里「## 代码熵」标题下空着，读者以为这块是干净的。
  // 必须区别于情况 3——另起一个同名标题会得到「空标题 + 满标题」两份。
  if (allowAppend && needEntropy && hasEntropySection && !hasEntropyRows) {
    const filled = [];
    for (let k = 0; k < out.length; k++) {
      const l = out[k];
      filled.push(l);
      if (!/^##\s*代码熵\s*$/.test(l)) continue;
      // 跳过标题后原有的空行——它们原本是「给内容让位」的占位。
      // 不吃掉的话，填入内容后会多出连续空行（实测出现过 3 个）。
      while (k + 1 < out.length && out[k + 1].trim() === "") k++;
      filled.push("");
      filled.push(`- \`console.*\`：${d.consoleCount} 处`);
      filled.push(`- \`any\`：${d.anyCount} 处`);
      filled.push("");
    }
    out.length = 0;
    out.push(...filled);
  }

  // ── 情况 3：整个区块都没有 → 追加到文末 ──
  //
  // 放文末的理由：账本的区块顺序（色值 → 代码熵 → 超长文件 → 强制层 → CI）
  // 是给人读的阅读顺序；插到中间会打乱顺序，也更容易撞上人工区块。
  // 文末追加对已有内容零扰动，是最保守的改法。
  const appendColor = needColor && !hasColorSection;
  const appendEntropy = needEntropy && !hasEntropySection;

  if (allowAppend && (appendColor || appendEntropy)) {
    // 剥掉尾部空行。
    //
    // 注意：split 之后，原文末尾的换行会变成最后一个空字符串元素。
    // 直接 pop 掉它，再 push("") 补回，最终 join 出来就是原文末尾
    // 换行 + 一个额外空行 → 出现「\n\n\n」（实测：账本里出现连续 3 个空行）。
    //
    // 正确做法：剥掉所有尾部空元素，然后统一 push 一个空行作为分隔，
    // 最后再 push 一个空元素代表文件末尾的换行。
    while (out.length && out[out.length - 1].trim() === "") out.pop();
    if (out.length) out.push("");   // 与已有内容之间隔一个空行
    if (appendColor) {
      out.push("## 硬编码色值");
      out.push("");
      out.push("| 位置 | 数量 |");
      out.push("|---|---|");
      out.push(`| 样式层 | ${d.styleColorCount} |`);
      out.push(`| 代码层 | ${d.codeColorCount} |`);
      out.push(`| **合计** | **${d.totalColorCount}** |`);
    }
    if (appendEntropy) {
      if (appendColor) out.push("");
      out.push("## 代码熵");
      out.push("");
      out.push(`- \`console.*\`：${d.consoleCount} 处`);
      out.push(`- \`any\`：${d.anyCount} 处`);
    }
    out.push("");   // 文件末尾的换行
  }

  return out.join("\n");
}

// ── CI 接入判定 ─────────────────────────────────────────────────────────────
// 为什么放在这里：scan-repo 产出的事实会渲染进 debt.mdc（「已接入 sop-check：是」），
// sop-check 的告警也基于同一判断。两处各写一套 = 迟早分叉，
// 而分叉的代价是：账本说「已接入」、门禁说「没接入」，用户不知道该信谁。
//
// 本模块保持纯函数：文件系统由调用方注入（exists / listDir），
// 这样判定逻辑可以脱离磁盘直接测。

export const CI_CANDIDATES = [
  [".github/workflows", "GitHub Actions"], [".gitlab-ci.yml", "GitLab CI"],
  ["Jenkinsfile", "Jenkins"], ["azure-pipelines.yml", "Azure Pipelines"],
  [".circleci/config.yml", "CircleCI"], [".saga.drone.yml", "Drone"], [".drone.yml", "Drone"],
  ["bitbucket-pipelines.yml", "Bitbucket"],
];

const WORKFLOW_FILE_RE = /\.(ya?ml)$/i;
const GATE_RE = /sop-check|sop:check/;
const SCRIPT_REF_RE = /\b(?:npm\s+run(?:-script)?|pnpm\s+(?:run\s+)?|yarn(?:\s+run)?|bun\s+run)\s+([A-Za-z0-9:._-]+)/g;

/**
 * 把候选路径展开成**真实配置文件**。
 *
 * 为什么必须展开：`.github/workflows` 是目录。旧实现拿它当文件读，
 * readFileSync 抛 EISDIR 被 catch 成空串 → 就算 workflow 真的跑了门禁也判为未接入。
 * 这是一个静默的假阴性：用户明明接好了，门禁却一直说没接。
 *
 * @param {Array<[string,string]>} candidates
 * @param {{exists:(p:string)=>boolean, listDir?:(p:string)=>string[]}} io
 * @returns {{path:string, name:string}[]}
 */
export function expandCiFiles(candidates, { exists, listDir }) {
  const out = [];
  for (const [p, name] of candidates || []) {
    if (!exists(p)) continue;
    let entries = null;
    if (listDir) {
      try { entries = listDir(p); } catch { entries = null; } // 不是目录 → 当文件处理
    }
    if (!entries) { out.push({ path: p, name }); continue; }
    for (const e of [...entries].sort()) {
      if (!WORKFLOW_FILE_RE.test(e)) continue;
      out.push({ path: `${p}/${e}`, name });
    }
  }
  return out;
}

/**
 * 去掉整行注释（YAML 的 #、Jenkinsfile 的 //）。
 *
 * 为什么必须去掉：被注释掉的那一行恰恰是「看起来接入了、实际没跑」的典型形态
 * （`# - run: npm run sop:check`）。只做整行判定；行内尾随注释不动——
 * 误判为未接入的代价（多一条提示）低于误判为已接入的代价（漏检）。
 */
export function stripCommentLines(text) {
  return String(text || "")
    .split(/\r?\n/)
    .filter((l) => {
      const t = l.trim();
      return !(t.startsWith("#") || t.startsWith("//"));
    })
    .join("\n");
}

/**
 * 判断 CI 配置里是否**真的调用了**门禁。
 *
 * 「提供了命令」和「有人执行命令」是两件事：
 *   · package.json 里有 sop:check 脚本 → 只是提供了命令
 *   · 某个 CI 配置文件里真的调用了它    → 才算接入
 * 旧实现把前者当成后者的证据：CI 从不跑门禁，告警却被抑制。
 *
 * 两级判定：
 *   1. 配置文本里直接出现 sop-check / sop:check
 *   2. 配置里 `npm run X`，而 package.json 的 X 脚本值里含门禁命令（间接调用）
 *
 * @param {{path:string, text:string}[]} ciFiles 已展开成真实文件的 CI 配置
 * @param {Record<string,string>} pkgScripts package.json 的 scripts
 */
export function detectGateInvocation(ciFiles, pkgScripts = {}) {
  const gateScriptKeys = Object.entries(pkgScripts || {})
    .filter(([k, v]) => /^sop[-:]?check$/i.test(k) || (typeof v === "string" && GATE_RE.test(v)))
    .map(([k]) => k);

  for (const f of ciFiles || []) {
    const text = stripCommentLines(f.text || "");
    if (GATE_RE.test(text)) {
      return { invoked: true, via: f.path, how: "直接调用门禁命令", gateScriptKeys };
    }
    SCRIPT_REF_RE.lastIndex = 0;
    let m;
    while ((m = SCRIPT_REF_RE.exec(text))) {
      if (gateScriptKeys.includes(m[1])) {
        return { invoked: true, via: f.path, how: `经 package.json 的 "${m[1]}" 脚本间接调用`, gateScriptKeys };
      }
    }
  }
  return { invoked: false, via: null, how: null, gateScriptKeys };
}
