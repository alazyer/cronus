import http from 'node:http'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { isSignoffReportClean, readSafeSignoffFile } from '@cronus/evidence'
import { CronusKernelContext } from './kernel.js'
import { DeliveryPipeline } from './delivery-pipeline.js'
import { loadCronusConfig } from './config.js'

export interface DashboardOptions {
  port?: number
  targetDir?: string
}

export class CronusDashboardServer {
  private server: http.Server | null = null
  private pipeline: DeliveryPipeline

  constructor(private ctx: CronusKernelContext, private targetDir: string = process.cwd()) {
    if (typeof targetDir !== 'string' || !targetDir.trim() || targetDir.includes('\0')) {
      throw new Error('Dashboard target directory must be a non-empty path')
    }
    this.targetDir = path.resolve(targetDir)
    this.pipeline = new DeliveryPipeline(ctx)
  }

  async start(port: number = 3030): Promise<{ port: number; url: string; close: () => Promise<void> }> {
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error('Dashboard port must be an integer between 0 and 65535')
    }
    if (this.server !== null) throw new Error('Dashboard server already started')
    return new Promise((resolve, reject) => {
      let actionRunning = false
      const server = http.createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('X-Frame-Options', 'DENY')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        const json = (status: number, data: unknown) => {
          const body = JSON.stringify(data, (_key, value: unknown) =>
            typeof value === 'string' ? this.ctx.guard.redact(value).text : value)
          res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(body)
        }
        const address = server.address()
        const actualPort = address && typeof address !== 'string' ? address.port : port
        const host = req.headers.host
        const origin = `http://${host}`
        const site = req.headers['sec-fetch-site']
        let matchingReferer = true
        if (req.headers.referer !== undefined) {
          try { matchingReferer = new URL(req.headers.referer).origin === origin } catch { matchingReferer = false }
        }
        if (!host || ![`127.0.0.1:${actualPort}`, `localhost:${actualPort}`].includes(host) ||
            (req.headers.origin !== undefined && req.headers.origin !== origin) ||
            !matchingReferer || (site !== undefined && site !== 'same-origin' && site !== 'none')) {
          json(403, { error: 'Dashboard requests must use a local host and matching origin' })
          return
        }
        let url: URL
        try {
          url = new URL(req.url ?? '/', origin)
        } catch {
          json(400, { error: 'Invalid dashboard request URL' })
          return
        }
        if (url.origin !== origin || url.username || url.password) {
          json(403, { error: 'Dashboard request URL must match the local host' })
          return
        }
        const isAction = url.pathname === '/api/action/ground' || url.pathname === '/api/action/verify'
        const isHtml = url.pathname === '/' || url.pathname === '/index.html'
        if (!isAction && !isHtml && url.pathname !== '/api/status') {
          json(404, { error: 'Not Found' })
          return
        }
        const allow = isAction ? 'POST, OPTIONS' : 'GET, HEAD, OPTIONS'
        res.setHeader('Allow', allow)
        if (req.method === 'OPTIONS') {
          res.statusCode = 204
          res.end()
          return
        }
        if (!(isAction ? req.method === 'POST' : req.method === 'GET' || req.method === 'HEAD')) {
          json(405, { error: 'Method Not Allowed' })
          return
        }
        if (isAction) {
          if (req.headers.origin !== origin || (site !== undefined && site !== 'same-origin')) {
            json(403, { error: 'Dashboard actions require a matching Origin header' })
            return
          }
          // Actions take no input: reject framed bodies before starting workspace work.
          if (req.headers['transfer-encoding'] !== undefined ||
              (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) {
            res.setHeader('Connection', 'close')
            json(413, { error: 'Dashboard actions do not accept request bodies' })
            req.resume()
            return
          }
          if (actionRunning) {
            json(409, { error: 'A dashboard action is already running' })
            return
          }
          actionRunning = true
        }
        try {
          if (isHtml) {
            const nonce = randomBytes(18).toString('base64')
            res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(req.method === 'HEAD' ? undefined : this.renderHtml(nonce))
          } else if (url.pathname === '/api/status') {
            const report = this.ctx.intel.scanDirectory(this.targetDir)
            const { config } = loadCronusConfig(this.targetDir)
            const signoff = readSafeSignoffFile(path.resolve(this.targetDir, config.evidenceDir ?? '.cronus-evidence'))
            const signoffContent = signoff?.content ?? ''
            json(200, {
              targetDir: this.targetDir,
              scannedFilesCount: report.scannedFilesCount,
              stacks: report.topologySummary.frameworksDetected,
              routes: report.routes,
              components: report.components,
              types: report.types,
              signoffExists: Boolean(signoffContent),
              signoffPassed: Boolean(signoff) && isSignoffReportClean(signoffContent),
              signoffSummary: this.ctx.guard.redact(signoffContent).text.slice(0, 500)
            })
          } else if (url.pathname === '/api/action/ground') {
            const gate1 = await this.pipeline.executeGate1(this.targetDir)
            json(200, { ok: true, report: gate1.report })
          } else {
            const { config } = loadCronusConfig(this.targetDir)
            json(200, await this.ctx.verifier.verify({
              cwd: this.targetDir,
              stages: config.stages ?? ['typecheck', 'test']
            }))
          }
        } catch (err: unknown) {
          json(500, { ok: false, error: String(err) })
        } finally {
          if (isAction) actionRunning = false
        }
      })
      this.server = server
      server.requestTimeout = 10_000
      const onStartError = (err: Error) => {
        this.server = null
        reject(err)
      }
      server.once('error', onStartError)
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', onStartError)
        const address = server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('Dashboard server has no TCP address'))
          return
        }
        const actualPort = address.port
        const serverUrl = `http://127.0.0.1:${actualPort}`
        let closing: Promise<void> | undefined
        resolve({
          port: actualPort,
          url: serverUrl,
          close: () => closing ??= new Promise<void>((r, fail) => {
            server.close(err => {
              if (err) { fail(err); return }
              if (this.server === server) this.server = null
              r()
            })
          })
        })
      })
    })
  }

  isRunning(): boolean {
    return this.server !== null && this.server.listening
  }

  private renderHtml(nonce: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Cronus SDLC Delivery Dashboard</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style nonce="${nonce}">
    :root {
      --bg: #0d1117;
      --card-bg: #161b22;
      --border: #30363d;
      --text: #c9d1d9;
      --heading: #f0f6fc;
      --primary: #58a6ff;
      --success: #3fb950;
      --danger: #f85149;
      --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: var(--font);
      margin: 0;
      padding: 24px;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-bottom: 20px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 24px;
    }
    h1 {
      color: var(--heading);
      margin: 0;
      font-size: 24px;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .badge {
      background: #238636;
      color: #fff;
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 12px;
      font-weight: 600;
    }
    #stacks { margin-bottom: 12px; }
    #stacks .badge { background: #1f6feb; margin-right: 6px; }
    .workspace { font-size: 13px; color: #8b949e; }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 20px;
      margin-bottom: 24px;
    }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 20px;
    }
    .card h2 {
      color: var(--heading);
      font-size: 16px;
      margin-top: 0;
      border-bottom: 1px solid var(--border);
      padding-bottom: 10px;
      display: flex;
      justify-content: space-between;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    th, td {
      text-align: left;
      padding: 8px;
      border-bottom: 1px solid var(--border);
    }
    th {
      color: var(--primary);
    }
    .btn {
      background: #21262d;
      border: 1px solid var(--border);
      color: var(--heading);
      padding: 8px 16px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 14px;
      font-weight: 500;
      transition: all 0.2s;
    }
    .btn:hover {
      background: #30363d;
      border-color: #8b949e;
    }
    .btn-primary {
      background: #1f6feb;
      border-color: #388bfd;
      color: #fff;
    }
    .btn-primary:hover {
      background: #388bfd;
    }
    #verify-output {
      display: none;
      background: #090d13;
      padding: 12px;
      border-radius: 6px;
      font-family: monospace;
      font-size: 12px;
      white-space: pre-wrap;
      max-height: 200px;
      overflow-y: auto;
      margin-top: 10px;
    }
  </style>
</head>
<body>
  <header>
    <h1>🛡️ Cronus SDLC Delivery Dashboard <span class="badge">Gate Engine Active</span></h1>
    <div>
      <button id="run-verify" class="btn btn-primary">🧪 Run Gate 4 Verify</button>
      <button id="run-ground" class="btn">🔄 Refresh Topology</button>
    </div>
  </header>

  <div class="grid">
    <div class="card">
      <h2>🌐 Detected Architecture Stack <span id="files-count">0 files</span></h2>
      <div id="stacks"></div>
      <p class="workspace">Workspace Root: <code id="root-path">...</code></p>
    </div>

    <div class="card">
      <h2>📜 Verification & Signoff Status</h2>
      <div id="signoff-status">Checking...</div>
      <div id="verify-output"></div>
    </div>
  </div>

  <div class="grid">
    <div class="card">
      <h2>🛣️ API Endpoints (<span id="route-count">0</span>)</h2>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Framework</th></tr>
        </thead>
        <tbody id="route-table">
          <tr><td colspan="3">Loading...</td></tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>🧱 Core Domain Types (<span id="type-count">0</span>)</h2>
      <table>
        <thead>
          <tr><th>Name</th><th>Kind</th><th>Fields</th></tr>
        </thead>
        <tbody id="type-table">
          <tr><td colspan="3">Loading...</td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <script nonce="${nonce}">
    function element(tag, text) {
      const node = document.createElement(tag)
      node.textContent = text
      return node
    }
    function row(values) {
      const node = document.createElement('tr')
      node.replaceChildren(...values.map(value => element('td', value)))
      return node
    }
    async function requestJson(url, options) {
      const res = await fetch(url, options)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Dashboard request failed')
      return data
    }
    function showError(err) {
      const out = document.getElementById('verify-output')
      out.style.display = 'block'
      out.style.color = 'var(--danger)'
      out.textContent = String(err)
    }
    async function loadStatus() {
      const data = await requestJson('/api/status')
      document.getElementById('root-path').textContent = data.targetDir
      document.getElementById('files-count').textContent = data.scannedFilesCount + ' files'
      document.getElementById('stacks').replaceChildren(...data.stacks.map(s => {
        const node = element('span', s)
        node.className = 'badge'
        return node
      }))

      document.getElementById('route-count').textContent = data.routes.length
      document.getElementById('route-table').replaceChildren(...data.routes.map(r =>
        row([r.method, r.path, r.framework])
      ))

      document.getElementById('type-count').textContent = data.types.length
      document.getElementById('type-table').replaceChildren(...data.types.slice(0, 15).map(t =>
        row([t.name, t.kind, t.properties.length ? t.properties.join(', ') : '-'])
      ))

      const signoffEl = document.getElementById('signoff-status')
      if (data.signoffExists) {
        signoffEl.textContent = data.signoffPassed ? '✅ DELIVERY_SIGNOFF.md Passed' : '❌ DELIVERY_SIGNOFF.md Not passed'
        signoffEl.style.color = data.signoffPassed ? 'var(--success)' : 'var(--danger)'
      } else {
        signoffEl.textContent = 'No signoff report generated yet.'
        signoffEl.style.color = '#8b949e'
      }
    }

    async function runVerify() {
      const out = document.getElementById('verify-output')
      out.style.display = 'block'
      out.textContent = 'Running Gate 4 verification (tsc, test)...'
      const data = await requestJson('/api/action/verify', { method: 'POST' })
      if (data.ok) {
        out.textContent = '✅ ' + data.summary
        out.style.color = 'var(--success)'
      } else {
        out.textContent = '❌ ' + data.summary + '\\n\\n' + (data.feedbackPrompt || '')
        out.style.color = 'var(--danger)'
      }
      await loadStatus()
    }

    async function runGround() {
      await requestJson('/api/action/ground', { method: 'POST' })
      await loadStatus()
    }

    document.getElementById('run-verify').addEventListener('click', () => runVerify().catch(showError))
    document.getElementById('run-ground').addEventListener('click', () => runGround().catch(showError))
    loadStatus().catch(showError)
  </script>
</body>
</html>`
  }
}

export const FdeDashboardServer = CronusDashboardServer
