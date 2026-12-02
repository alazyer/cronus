import ts from 'typescript'

export interface RouteEndpoint {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'ALL'
  path: string
  handlerName?: string
  framework: 'express' | 'fastify' | 'nextjs' | 'unknown'
  line: number
  file: string
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'delete', 'patch', 'all'])

export class RouteExtractor {
  extractRoutes(sourceFile: ts.SourceFile, filePath: string): RouteEndpoint[] {
    const routes: RouteEndpoint[] = []
    const isNextRouteFile = /route\.(?:ts|js)$/.test(filePath) || /[\\/]api[\\/]/.test(filePath)

    function isExported(node: ts.Node): boolean {
      const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
      return Boolean(modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
    }

    function visit(node: ts.Node) {
      // 1. Next.js App Router style: `export async function GET(request: Request)`
      if (ts.isFunctionDeclaration(node) && node.name && isExported(node)) {
        const funcName = node.name.text.toUpperCase()
        if (['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(funcName) && isNextRouteFile) {
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
          routes.push({
            method: funcName as RouteEndpoint['method'],
            path: filePath.replace(/^.*?[\\/]app/, '').replace(/[\\/]route\.(?:ts|js)$/, '') || '/',
            handlerName: funcName,
            framework: 'nextjs',
            line,
            file: filePath
          })
        }
      }

      // 2. Express / Fastify call expressions: `app.get('/api/users', ...)` or `router.post(...)`
      if (ts.isCallExpression(node)) {
        const expr = node.expression
        if (ts.isPropertyAccessExpression(expr)) {
          const methodName = expr.name.text.toLowerCase()
          if (HTTP_METHODS.has(methodName)) {
            // First argument is typically the route path string
            const firstArg = node.arguments[0]
            let routePath = ''
            if (firstArg && (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg))) {
              routePath = firstArg.text
            }

            if (routePath && (routePath.startsWith('/') || routePath === '*')) {
              const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
              const caller = expr.expression.getText(sourceFile)
              const framework = caller.includes('fastify') ? 'fastify' : 'express'

              routes.push({
                method: methodName.toUpperCase() as RouteEndpoint['method'],
                path: routePath,
                handlerName: `${caller}.${methodName}`,
                framework,
                line,
                file: filePath
              })
            }
          }
        }
      }

      ts.forEachChild(node, visit)
    }

    visit(sourceFile)
    return routes
  }
}

export function formatRouteSignature(route: RouteEndpoint): string {
  return `[${route.method}] ${route.path} (${route.framework})`
}

