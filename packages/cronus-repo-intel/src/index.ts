import { Context, Service } from 'cordis'
import { AstScanner, ProjectIntelReport } from './ast-scanner.js'
import { TypeDefinition } from './type-extractor.js'
import { RouteEndpoint } from './route-extractor.js'
import { UiComponent } from './component-extractor.js'

export * from './type-extractor.js'
export * from './route-extractor.js'
export * from './component-extractor.js'
export * from './ast-scanner.js'

export interface CronusRepoIntelConfig {
  extensions?: string[]
}

declare module 'cordis' {
  interface Context {
    intel: CronusRepoIntelService
  }
}

export class CronusRepoIntelService extends Service {
  static provide = 'intel'

  private scanner = new AstScanner()
  private extensions: string[]

  constructor(ctx: Context, config: CronusRepoIntelConfig = {}) {
    super(ctx, 'intel')
    this.extensions = config.extensions ?? ['.ts', '.tsx', '.js', '.jsx']
  }

  scanSourceCode(code: string, fileName?: string): {
    types: TypeDefinition[]
    routes: RouteEndpoint[]
    components: UiComponent[]
  } {
    return this.scanner.scanSourceCode(code, fileName)
  }

  scanFile(filePath: string): {
    types: TypeDefinition[]
    routes: RouteEndpoint[]
    components: UiComponent[]
  } {
    return this.scanner.scanFile(filePath)
  }

  scanDirectory(dirPath: string, extensions?: string[]): ProjectIntelReport {
    return this.scanner.scanDirectory(dirPath, extensions ?? this.extensions)
  }

  generateTopologyMarkdown(report: ProjectIntelReport, projectRoot?: string): string {
    return this.scanner.generateTopologyMarkdown(report, projectRoot)
  }

  filterRoutesByMethod(routes: RouteEndpoint[], method: string): RouteEndpoint[] {
    const target = method.toUpperCase()
    return routes.filter(r => r.method.toUpperCase() === target)
  }
}

export function findRouteByPath(routes: RouteEndpoint[], routePath: string): RouteEndpoint | undefined {
  return routes.find(r => r.path === routePath)
}

export default CronusRepoIntelService

