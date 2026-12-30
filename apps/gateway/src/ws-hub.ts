/**
 * ws-hub — gateway WebSocket hub for run realtime events.
 *
 *   - 浏览器连到 /ws，可选在 URL query 带 ?run=<id> 订阅特定 run
 *   - hub 维护 WebSocket Set，每个 socket 声明自己订阅的 runId 集合
 *   - broadcastRun(runId, frame) 只推给订阅了该 runId 的 sockets
 *   - 未声明订阅的 socket 不收任何帧（避免噪音）
 *
 * 事件协议：
 *   - run-updated — run 生命周期（状态终态/挂起等），发射单点在
 *     lib/run-notify.ts（幂等 claim + superseded 抑制），本模块只负责定向投递
 *
 * 每个 frame 是 JSON 字符串：{ type: 'run-updated', runId, status, flowId?, stopReason? }
 * 客户端可发 { type: 'subscribe'|'unsubscribe', runId } 动态切换订阅；
 * `runId: '*'`（或 `?run=*`）为通配订阅——全局运行页收任意 run 的帧。
 * （2026-11：chat 维度的事件与订阅随聊天面移除一并删除。）
 */
import { WebSocketServer, WebSocket } from 'ws'
import { createLogger } from '@dagents/shared'
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { authConfigured, verifyApiKey, originAllowed } from './auth.js'

const log = createLogger({ svc: 'gateway:ws-hub' })

/** run 生命周期帧（R9b）。 */
export interface RunUpdatedFrame {
  type: 'run-updated'
  runId: string
  status: string
  flowId?: string
  stopReason?: string
}

/**
 * 通配订阅：全局运行页订阅 `*`，收到任意 run 的 run-updated 帧（据此即时刷新
 * 列表与「运行中」角标）。按 runId 的定向订阅（画布旁观）不受影响。
 */
export const WILDCARD_RUN_SUBSCRIPTION = '*'

interface ClientConn {
  ws: WebSocket
  /** 订阅的 runId 集合：run-updated 帧的定向广播维度。空集合 = 不收任何帧。 */
  subscribedRuns: Set<string>
}

class WsHub {
  private clients = new Set<ClientConn>()
  private wss: WebSocketServer | null = null

  /** 把 WebSocketServer 挂到已有的 HTTP server 上，处理 /ws 升级请求。 */
  attachToServer(server: Server): void {
    this.wss = new WebSocketServer({ noServer: true })

    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const reject = (): void => {
        // 必须显式拒绝：注册了 upgrade 监听后 Node 不再自动销毁未处理
        // 的连接，半开 socket 会一直挂着（连接耗尽向量）。
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        socket.destroy()
      }

      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }

      // 浏览器 WebSocket 握手不受同源策略约束（cross-site WebSocket
      // hijacking）：本机模式下任何网页都能连 ws://127.0.0.1:8080/ws 偷看
      // 运行事件流。Origin 校验默认模式也生效（同源/环回/GATEWAY_ALLOWED_ORIGINS，
      // 见 auth.ts originAllowed —— 非浏览器客户端无 Origin 不受影响）；
      // 配置了 GATEWAY_API_KEY 时额外要求 token（query 或 header）。
      const origin = req.headers.origin
      if (origin && !originAllowed(origin, req.headers.host ?? '')) {
        reject()
        return
      }
      if (authConfigured()) {
        const token =
          url.searchParams.get('token') ??
          req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() ??
          ''
        if (!verifyApiKey(token)) {
          reject()
          return
        }
      }

      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.wss!.emit('connection', ws, req)
      })
    })

    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
      // 初始订阅：从 ?run=<id> query 解析（支持多个）——画布旁观 / 运行页
      // 按 runId 订阅。
      const initialRuns = url.searchParams.getAll('run')
      const conn: ClientConn = {
        ws,
        subscribedRuns: new Set(initialRuns),
      }
      this.clients.add(conn)
      log.info('ws client connected', {
        count: this.clients.size,
        initialRuns: initialRuns.length,
      })

      ws.on('message', (raw) => {
        // 客户端可发 subscribe/unsubscribe 帧动态切换订阅
        try {
          const msg = JSON.parse(raw.toString())
          if (msg.type === 'subscribe' && typeof msg.runId === 'string') {
            conn.subscribedRuns.add(msg.runId)
            log.info('ws subscribe run', { runId: msg.runId, totalClients: this.clients.size })
          } else if (msg.type === 'unsubscribe' && typeof msg.runId === 'string') {
            conn.subscribedRuns.delete(msg.runId)
            log.info('ws unsubscribe run', { runId: msg.runId })
          }
        } catch {
          // 忽略非 JSON 或格式错误的消息
        }
      })

      ws.on('close', () => {
        this.clients.delete(conn)
        log.info('ws client disconnected', { count: this.clients.size })
      })

      ws.on('error', (err) => {
        log.warn('ws client error', { error: err.message })
        this.clients.delete(conn)
      })
    })
  }

  /** 广播 run 生命周期帧给所有订阅了该 runId 的客户端。发射单点在
   *  lib/run-notify.ts（幂等 claim + superseded 抑制），本方法只负责定向投递。 */
  broadcastRun(runId: string, frame: RunUpdatedFrame): void {
    const payload = JSON.stringify(frame)
    let delivered = 0
    for (const conn of this.clients) {
      if (
        (conn.subscribedRuns.has(runId) || conn.subscribedRuns.has(WILDCARD_RUN_SUBSCRIPTION)) &&
        conn.ws.readyState === WebSocket.OPEN
      ) {
        try {
          conn.ws.send(payload)
          delivered += 1
        } catch (err) {
          log.warn('ws run send failed', { error: String(err) })
        }
      }
    }
    if (delivered === 0) {
      // 无订阅者是常态（旁观页已关/直接轮询端）——debug 级留痕，不告警。
      log.info('broadcastRun: no subscribed client', {
        runId,
        status: frame.status,
        totalClients: this.clients.size,
      })
    }
  }

  /** 当前连接数（测试用）。 */
  get clientCount(): number {
    return this.clients.size
  }

  /** 优雅停机：给每个客户端发一帧关门通知后统一关闭（幂等）。 */
  shutdown(): void {
    const bye = JSON.stringify({ type: 'gateway-shutdown' })
    for (const conn of this.clients) {
      try {
        if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(bye)
        conn.ws.terminate()
      } catch {
        // best-effort — terminate 本身不抛
      }
    }
    this.clients.clear()
    this.wss?.close()
  }
}

/** 全局单例。lib/run-notify 经它定向投递 run-updated 帧。 */
export const wsHub = new WsHub()
