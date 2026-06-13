import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { imageGenProxy } from "./vite-plugin-image-gen.js";
import { config as dotenvConfig } from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
dotenvConfig({ path: path.resolve(__dirname, ".env") });

const AGNES_API_KEY = process.env.AGNES_API_KEY || process.env.QINIU_API_KEY || "";
if (!AGNES_API_KEY) {
  console.warn("[vite] ⚠️ AGNES_API_KEY 未配置 — 文生图功能不可用");
} else {
  console.log("[vite] ✅ 文生图 API Key 已加载");
}

/**
 * @excalidraw/* 包源码解析插件
 *
 * 所有 @excalidraw 包都指向 workspace packages/ 下的 TS 源码，
 * 避免依赖未构建的 dist/ 目录。
 *
 * 子路径映射规则（以 @excalidraw/excalidraw 为例）：
 *   @excalidraw/excalidraw          → packages/excalidraw/index.tsx
 *   @excalidraw/excalidraw/foo/bar  → packages/excalidraw/foo/bar.ts
 *                                     packages/excalidraw/foo/bar.tsx
 *                                     packages/excalidraw/foo/bar/index.ts
 */
function excalidrawSourcePlugin() {
  const PKG_MAP = {
    "@excalidraw/excalidraw":            { dir: "packages/excalidraw",         main: "index.tsx" },
    "@excalidraw/element":               { dir: "packages/element",            main: "src/index.ts" },
    "@excalidraw/common":                { dir: "packages/common",             main: "src/index.ts" },
    "@excalidraw/math":                  { dir: "packages/math",               main: "src/index.ts" },
    "@excalidraw/utils":                 { dir: "packages/utils",              main: "src/index.ts" },
    "@excalidraw/fractional-indexing":   { dir: "packages/fractional-indexing", main: "src/index.ts" },
    // laser-pointer, mermaid-to-excalidraw 在 node_modules 中有 dist，走默认解析即可
  };

  // 已知的 CSS 路径（覆盖源文件）
  const CSS_OVERRIDES = {
    "@excalidraw/excalidraw/index.css": "packages/excalidraw/css/styles.scss",
  };

  return {
    name: "excalidraw-source-resolver",
    enforce: "pre",

    resolveId(source, importer) {
      // CSS 覆盖优先
      if (CSS_OVERRIDES[source]) {
        return path.resolve(ROOT, CSS_OVERRIDES[source]);
      }

      for (const [pkgName, { dir, main }] of Object.entries(PKG_MAP)) {
        if (source === pkgName) {
          // 主入口
          return path.resolve(ROOT, dir, main);
        }
        if (source.startsWith(pkgName + "/")) {
          const subPath = source.slice(pkgName.length + 1); // e.g. "foo/bar"
          const candidates = [
            path.resolve(ROOT, dir, subPath + ".ts"),
            path.resolve(ROOT, dir, subPath + ".tsx"),
            path.resolve(ROOT, dir, subPath + ".js"),
            path.resolve(ROOT, dir, subPath + ".mjs"),
            path.resolve(ROOT, dir, subPath, "index.ts"),
            path.resolve(ROOT, dir, subPath, "index.tsx"),
            path.resolve(ROOT, dir, "src", subPath + ".ts"),
            path.resolve(ROOT, dir, "src", subPath + ".tsx"),
            path.resolve(ROOT, dir, "src", subPath, "index.ts"),
            path.resolve(ROOT, dir, "src", subPath, "index.tsx"),
          ];
          for (const c of candidates) {
            if (fs.existsSync(c)) {
              return c;
            }
          }
          // 回退到不带扩展名，让 Vite 自己探测
          return path.resolve(ROOT, dir, subPath);
        }
      }
      return null; // 继续默认解析
    },
  };
}

export default defineConfig({
  plugins: [react(), imageGenProxy(AGNES_API_KEY), excalidrawSourcePlugin()],

  server: {
    port: 3000,
    open: true,
    fs: { allow: [ROOT, __dirname] },
  },

  publicDir: "public",

  css: {
    preprocessorOptions: {
      scss: {
        // variables.module.scss 被 @use 引用时需要的路径
        includePaths: [path.resolve(ROOT, "packages/excalidraw/css")],
      },
    },
  },

  optimizeDeps: {
    esbuildOptions: { target: "es2022" },
  },
});
