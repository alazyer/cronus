import { describe, it, expect } from 'vitest'
import { Context } from 'cordis'
import {
  CronusRepoIntelService,
  AstScanner,
  TypeExtractor,
  RouteExtractor,
  ComponentExtractor
} from '../src/index.js'
import ts from 'typescript'

describe('TypeExtractor', () => {
  const extractor = new TypeExtractor()

  it('extracts exported interfaces and types with fields', () => {
    const code = `
      export interface UserProfile {
        id: string;
        name: string;
        email: string;
      }
      export type Role = 'admin' | 'user';
      export enum Status { ACTIVE, DISABLED }
    `
    const source = ts.createSourceFile('types.ts', code, ts.ScriptTarget.Latest, true)
    const types = extractor.extractTypes(source, 'types.ts')

    expect(types).toHaveLength(3)

    const iface = types.find(t => t.name === 'UserProfile')
    expect(iface?.kind).toBe('interface')
    expect(iface?.exported).toBe(true)
    expect(iface?.properties).toEqual(['id', 'name', 'email'])

    const role = types.find(t => t.name === 'Role')
    expect(role?.kind).toBe('type')
    expect(role?.exported).toBe(true)

    const status = types.find(t => t.name === 'Status')
    expect(status?.kind).toBe('enum')
  })
})

describe('RouteExtractor', () => {
  const extractor = new RouteExtractor()

  it('extracts Express and Fastify style route endpoints', () => {
    const code = `
      app.get('/api/users', (req, res) => res.json([]));
      fastify.post('/api/orders', async (request, reply) => {});
      router.delete('/api/items/:id', handler);
    `
    const source = ts.createSourceFile('server.ts', code, ts.ScriptTarget.Latest, true)
    const routes = extractor.extractRoutes(source, 'server.ts')

    expect(routes).toHaveLength(3)
    expect(routes[0]).toMatchObject({
      method: 'GET',
      path: '/api/users',
      framework: 'express'
    })
    expect(routes[1]).toMatchObject({
      method: 'POST',
      path: '/api/orders',
      framework: 'fastify'
    })
  })

  it('extracts Next.js App Router style route handlers', () => {
    const code = `
      export async function GET(request: Request) {
        return Response.json({ status: 'ok' });
      }
      export async function POST(request: Request) {
        return Response.json({ created: true });
      }
    `
    const source = ts.createSourceFile('app/api/auth/route.ts', code, ts.ScriptTarget.Latest, true)
    const routes = extractor.extractRoutes(source, 'app/api/auth/route.ts')

    expect(routes).toHaveLength(2)
    expect(routes[0]?.method).toBe('GET')
    expect(routes[0]?.framework).toBe('nextjs')
    expect(routes[1]?.method).toBe('POST')
  })
})

describe('ComponentExtractor', () => {
  const extractor = new ComponentExtractor()

  it('extracts exported React JSX components', () => {
    const code = `
      export function UserCard(props: { name: string }) {
        return <div className="card"><h3>{props.name}</h3></div>;
      }
      export const PrimaryButton = () => {
        return <button>Click</button>;
      };
      function helperFunction() {
        return 42;
      }
    `
    const source = ts.createSourceFile('components.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const components = extractor.extractComponents(source, 'components.tsx')

    expect(components).toHaveLength(2)
    expect(components.map(c => c.name)).toEqual(['UserCard', 'PrimaryButton'])
    expect(components.every(c => c.hasJsx)).toBe(true)
  })
})

describe('AstScanner & CronusRepoIntelService', () => {
  it('scans source code and produces topology report in Cordis Context', async () => {
    const ctx = new Context()
    await ctx.plugin(CronusRepoIntelService)

    expect(ctx.intel).toBeDefined()

    const sampleTsx = `
      export interface ClientConfig { apiKey: string; }
      export function Dashboard() { return <main>Dashboard</main>; }
      app.get('/health', (req, res) => res.send('ok'));
    `

    const res = ctx.intel.scanSourceCode(sampleTsx, 'sample.tsx')
    expect(res.types).toHaveLength(1)
    expect(res.components).toHaveLength(1)
    expect(res.routes).toHaveLength(1)

    const scanner = new AstScanner()
    const report = {
      scannedFilesCount: 1,
      types: res.types,
      routes: res.routes,
      components: res.components,
      topologySummary: {
        totalTypes: 1,
        totalRoutes: 1,
        totalComponents: 1,
        frameworksDetected: ['React', 'express']
      }
    }

    const md = scanner.generateTopologyMarkdown(report, './mock-client')
    expect(md).toContain('# Architecture Topology & Grounding Report (Gate 1)')
    expect(md).toContain('/health')
    expect(md).toContain('<Dashboard />')
    expect(md).toContain('ClientConfig')
  })
})
