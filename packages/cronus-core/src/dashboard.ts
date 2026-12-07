import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import { CronusKernelContext } from './kernel.js'
import { DeliveryPipeline } from './delivery-pipeline.js'

export interface DashboardOptions {
  port?: number
  targetDir?: string
}

export class CronusDashboardServer {
  private server: http.Server | null = null
  private pipeline: DeliveryPipeline

  constructor(private ctx: CronusKernelContext, private targetDir: string = process.cwd()) {
    this.pipeline = new DeliveryPipeline(ctx)
  }

  async start(port: number = 3030): Promise<{ port: number; url: string; close: () => Promise<void> }> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer(async (req, res) => {
        const address = this.server?.address()
        const actualPort = address && typeof address !== 'string' ? address.port : port
        const host = req.headers.host
        if (!host || ![`127.0.0.1:${actualPort}`, `localhost:${actualPort}`].includes(host) ||
            (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) ||
            req.headers['sec-fetch-site'] === 'cross-site') {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Dashboard requests must use a local host and matching origin' }))
          return
        }
        let url: URL
        try {
          url = new URL(req.url ?? '/', `http://${host}`)
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Invalid dashboard request URL' }))
          return
        }
        if (url.origin !== `http://${host}`) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Dashboard request URL must match the local host' }))
          return
        }

        if (req.method === 'OPTIONS') {
          res.statusCode = 204
          res.end()
          return
        }

        if (url.pathname === '/api/status' && req.method === 'GET') {
          try {
            const report = this.ctx.intel.scanDirectory(this.targetDir)
            let signoffContent = ''
            const signoffPath = path.join(this.targetDir, '.cronus-evidence', 'DELIVERY_SIGNOFF.md')
            if (fs.existsSync(signoffPath)) {
              signoffContent = fs.readFileSync(signoffPath, 'utf-8')
            }

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({
              targetDir: this.targetDir,
              scannedFilesCount: report.scannedFilesCount,
              stacks: report.topologySummary.frameworksDetected,
              routes: report.routes,
              components: report.components,
              types: report.types,
              signoffExists: Boolean(signoffContent),
              signoffSummary: signoffContent.slice(0, 500)
            }))
          } catch (err: unknown) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: String(err) }))
          }
          return
        }

        if (url.pathname === '/api/action/ground' && req.method === 'POST') {
          try {
            const gate1 = await this.pipeline.executeGate1(this.targetDir)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: true, report: gate1.report }))
          } catch (err: unknown) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: String(err) }))
          }
          return
        }

        if (url.pathname === '/api/action/verify' && req.method === 'POST') {
          try {
            const verify = await this.ctx.verifier.verify({ cwd: this.targetDir })
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(verify))
          } catch (err: unknown) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: String(err) }))
          }
          return
        }

        // Serve HTML UI for root path
        if (url.pathname === '/' || url.pathname === '/index.html') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(this.renderHtml())
          return
        }

        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('Not Found')
      })

      this.server.on('error', reject)

      this.server.listen(port, '127.0.0.1', () => {
        const actualPort = (this.server?.address() as { port: number })?.port ?? port
        const serverUrl = `http://127.0.0.1:${actualPort}`
        resolve({
          port: actualPort,
          url: serverUrl,
          close: () => new Promise<void>((r) => this.server?.close(() => r()))
        })
      })
    })
  }

  isRunning(): boolean {
    return this.server !== null && this.server.listening
  }

  private renderHtml(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Cronus SDLC Delivery Dashboard</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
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
    <h1>🛡️ FDE SDLC Delivery Dashboard <span class="badge">Gate Engine Active</span></h1>
    <div>
      <button class="btn btn-primary" onclick="runVerify()">🧪 Run Gate 4 Verify</button>
      <button class="btn" onclick="runGround()">🔄 Refresh Topology</button>
    </div>
  </header>

  <div class="grid">
    <div class="card">
      <h2>🌐 Detected Architecture Stack <span id="files-count">0 files</span></h2>
      <div id="stacks" style="margin-bottom: 12px;"></div>
      <p style="font-size: 13px; color: #8b949e;">Workspace Root: <code id="root-path">...</code></p>
    </div>

    <div class="card">
      <h2>📜 Verification & Signoff Status</h2>
      <div id="signoff-status">Checking...</div>
      <div id="verify-output" style="display: none;"></div>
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

  <script>
    async function loadStatus() {
      const res = await fetch('/api/status')
      const data = await res.json()
      document.getElementById('root-path').textContent = data.targetDir
      document.getElementById('files-count').textContent = data.scannedFilesCount + ' files'
      document.getElementById('stacks').innerHTML = data.stacks.map(s => '<span class="badge" style="background:#1f6feb;margin-right:6px;">' + s + '</span>').join('')

      document.getElementById('route-count').textContent = data.routes.length
      document.getElementById('route-table').innerHTML = data.routes.map(r =>
        '<tr><td><b>' + r.method + '</b></td><td><code>' + r.path + '</code></td><td>' + r.framework + '</td></tr>'
      ).join('')

      document.getElementById('type-count').textContent = data.types.length
      document.getElementById('type-table').innerHTML = data.types.slice(0, 15).map(t =>
        '<tr><td><code>' + t.name + '</code></td><td>' + t.kind + '</td><td>' + (t.fields ? t.fields.join(', ') : '-') + '</td></tr>'
      ).join('')

      const signoffEl = document.getElementById('signoff-status')
      if (data.signoffExists) {
        signoffEl.innerHTML = '<span style="color:var(--success);font-weight:600;">✅ DELIVERY_SIGNOFF.md Active</span>'
      } else {
        signoffEl.innerHTML = '<span style="color:#8b949e;">No signoff report generated yet.</span>'
      }
    }

    async function runVerify() {
      const out = document.getElementById('verify-output')
      out.style.display = 'block'
      out.textContent = 'Running Gate 4 verification (tsc, test)...'
      const res = await fetch('/api/action/verify', { method: 'POST' })
      const data = await res.json()
      if (data.ok) {
        out.textContent = '✅ ' + data.summary
        out.style.color = 'var(--success)'
      } else {
        out.textContent = '❌ ' + data.summary + '\\n\\n' + (data.feedbackPrompt || '')
        out.style.color = 'var(--danger)'
      }
      loadStatus()
    }

    async function runGround() {
      await fetch('/api/action/ground', { method: 'POST' })
      loadStatus()
    }

    loadStatus()
  </script>
</body>
</html>`
  }
}

export const FdeDashboardServer = CronusDashboardServer
