/** @type {import('next').NextConfig} */
import { fileURLToPath } from 'node:url'

const nextConfig = {
  // 隔离构建出口（2026-09-06 E-17）：dev server 运行时 `next build` 覆盖 .next
  // 会把 dev 打成全站 500 —— `NEXT_DIST_DIR=.next-build pnpm build:isolated`
  // 写到别处，dev 的 .next 原封不动（Dockerfile 构建走默认 .next 不受影响）。
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Workspace packages (@dagents/shared, @dagents/contracts, …) are ESM-only. Next
  // transpiles them so the server runtime can import them without a separate
  // build step.
  transpilePackages: ['@dagents/shared', '@dagents/contracts'],
  reactStrictMode: true,
  // 关闭 dev 浮动指示器：它停靠左下角，与侧栏页脚（设置/主题/语言）重叠
  // 并拦截指针事件 —— e2e 点击「设置」被 nextjs-portal 遮挡（2026-08-29
  // Workflow-First IA 的 UC-NAV-07 定位）。仅影响 dev，生产无此浮层。
  devIndicators: false,
  // Standalone build: bundles a self-contained server.js + only the node_modules
  // it traces, under .next/standalone. Required for the Docker image, which
  // copies that server (not the full node_modules) into the runtime stage.
  output: 'standalone',
  // 客户端 bundle 不解析 node 内建（2026-09-08）：canvas 页的 CANVAS_NODES
  // 元数据链会把 @dagents/workflow dist 拉进浏览器图，其中 CustomFunction 的
  // user-code-exec.ts 静态 import worker_threads —— 该代码只在网关侧执行，
  // 浏览器里永远不会 new Worker，置空模块即可（否则 canvas 全页 500：
  // Module not found: Can't resolve 'worker_threads'）。
  // 双路：webpack（next build / 裸 next dev）走下面的 fallback 置空；
  // Turbopack（pnpm dev 的 --turbopack）忽略 webpack() 配置，走 resolveAlias
  // 指到空模块替身（src/stubs/worker-threads-stub.js），两路等价。
  webpack: (config, { isServer, dev }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        'node:worker_threads': false,
        worker_threads: false,
      }
    }
    // dev 监视器忽略 Playwright 产物目录（2026-12-26）。e2e 的 `next dev`
    // 是 webpack 模式，trace 分块运行期间实时写进 test-results/，落在监视
    // 范围里 —— 每写一块触发一次空重建 + HMR 热更新，把进行中的客户端跳转
    // 冲掉（18-runs-page RN-03：首页点侧栏「运行」停在原地；关掉 trace 3/3 过）。
    // Next 自己的 watchOptions 是冻结的、只对外认 pollIntervalMs，只能在
    // 用户 webpack 钩子里整份换掉；webpack 的 schema 只认 glob / RegExp /
    // glob 数组，所以内置的那几项（node_modules / .git / 构建目录）得照抄。
    // 只影响 dev，生产构建无 watchOptions。
    if (dev) {
      config.watchOptions = {
        ...config.watchOptions,
        ignored: [
          '**/node_modules/**',
          '**/.git/**',
          // 构建目录的三种在用形态：dev 的 .next、e2e 的 .next-e2e、隔离构建的 .next-build
          '**/.next/**',
          '**/.next-*/**',
          '**/test-results/**',
          '**/playwright-report/**',
        ],
      }
    }
    return config
  },
  turbopack: {
    resolveAlias: {
      worker_threads: './src/stubs/worker-threads-stub.js',
      'node:worker_threads': './src/stubs/worker-threads-stub.js',
    },
  },
  // The repo is a pnpm workspace with its own lockfile; the host home dir
  // also has a pnpm-lock.yaml, which makes Next infer the wrong workspace
  // root (and trace the whole home dir). Pin tracing to the monorepo root so
  // only the files this app actually uses ship with the build.
  // fileURLToPath（非 .pathname）：win 上 URL.pathname 是「/C:/…」带前导斜杠的
  // 形态，path.win32.relative 会算出错误相对路径——standalone 产物被静默写进
  // apps/projects/… 垃圾树且构建仍 exit 0（2026-10-07 本机实测复现）。
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
}

export default nextConfig
