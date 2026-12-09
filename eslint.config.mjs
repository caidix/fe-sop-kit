import js from "@eslint/js";
import globals from "globals";

/**
 * ESLint 扁平配置（flat config）
 *
 * 设计原则：**只拦真实缺陷，不拦风格洁癖。**
 *
 * 为什么：
 *   这个 kit 教别人「检查不被自动执行等于没有检查」——
 *   那它自己的检查就不能因为风格偏好被绕过。
 *   一旦 ESLint 开始因为未使用变量、命名、import 顺序报红，
 *   开发者第一反应就是加 disable 注释或关掉规则，
 *   门禁随即失去意义（这正是 v4「WARN 属已知接受项」的病根）。
 *
 *   所以规则分两类：
 *     · 真实缺陷（未定义变量、重复键、不可达代码、误赋值…）→ error
 *     · 风格与偏好（未使用变量、console、缩进…）→ 不开
 *
 *   唯一主动开启的风格类规则是 `no-unused-vars`——
 *   因为它在本 kit 里不是风格问题而是**语义问题**：
 *   一个从未被调用的函数（本 kit 历史上就有过 `stripLineComment`）
 *   会让 AI 读源码时误以为那段逻辑有用，白占一份认知负担。
 *   但仍然只报 error 而非 warning，且允许 `_` 前缀豁免。
 *
 * 覆盖范围：
 *   - skills/sop-init/scripts/    生产脚本（安装到用户目录的那些）
 *   - skills/sop-init-frontend/_archive/  历史快照，不参与安装
 *     → **排除**：归档里的代码是 v4 的历史状态，不是活代码。
 *       对它跑 lint 会产生一堆无意义告警，而它本来就不该被修改。
 *   - scripts/                    kit 自身的安装器与自检
 *   - templates/hooks/            会被复制到项目里的 hook 模板
 */
export default [
  {
    ignores: [
      "node_modules/**",
      ".git/**",
      ".workbuddy/**",
      // v4 历史归档：不是活代码，不参与安装，不该被 lint 拦
      "skills/sop-init-frontend/_archive/**",
      // 静态资源
      "assets/**",
    ],
  },

  js.configs.recommended,

  {
    files: ["**/*.mjs", "**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // ── 未使用变量：本 kit 视为语义问题而非风格问题 ──
      // 详见文件头说明。允许 `_` 前缀豁免（约定即忽略）。
      "no-unused-vars": [
        "error",
        {
          args: "none",       // 函数参数常有意未用（如 readText 的兜底 catch）
          varsIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],

      // ── 真实缺陷类 ──
      "no-undef": "error",                    // 用了未定义的变量
      "no-dupe-keys": "error",                // 对象重复键 → 前一个被静默覆盖
      "no-dupe-args": "error",
      "no-dupe-class-members": "error",
      "no-unreachable": "error",              // 不可达代码
      "no-constant-condition": ["error", { checkLoops: false }],
      "no-self-compare": "error",
      "no-unsafe-finally": "error",
      "no-unsafe-negation": "error",
      "no-cond-assign": "error",
      "no-func-assign": "error",
      "no-import-assign": "error",
      "no-setter-return": "error",
      "no-obj-calls": "error",
      "use-isnan": "error",                   // isNaN(x === x) 恒为 false
      "valid-typeof": "error",
      "no-sparse-arrays": "error",
      "no-with": "error",
      "no-octal": "error",
      "no-delete-var": "error",
      "no-async-promise-executor": "error",
      "no-misleading-character-class": "error", // 字符类里的不可见字符
      "no-irregular-whitespace": "error",
      "no-control-regex": "error",

      // ── 空 catch 允许 ──
      // 「catch {}」在本 kit 里是刻意的降级模式，不是遗漏：
      //   · JSON.parse 失败 → 降级成 {}，让后续断言给出可读的错误
      //   · 清理暂存目录失败 → 无所谓，继续往下走
      // 逐处加 disable 注释反而是噪声（7 处），
      // 而且会让「真的漏写了 catch 体」和「有意为空」混为一谈。
      // 真要区分，应该在 catch 体里写注释说明为什么可以为空。
      "no-empty": ["error", { allowEmptyCatch: true }],
      "require-atomic-updates": "off",        // 脚本里无并发场景
      "no-await-in-loop": "off",              // 脚本里顺序执行是刻意的
      "no-bitwise": "off",

      // ── 调试友好项：不拦 ──
      // 脚本里 console 是刻意的输出手段（门禁要打印结果给人看）。
      "no-console": "off",
      "no-debugger": "off",
    },
  },
];
