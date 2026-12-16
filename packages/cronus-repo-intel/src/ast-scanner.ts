import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { TypeExtractor, TypeDefinition } from './type-extractor.js'
import { RouteExtractor, RouteEndpoint } from './route-extractor.js'
import { ComponentExtractor, UiComponent } from './component-extractor.js'

export interface ProjectIntelReport {
  scannedFilesCount: number
  types: TypeDefinition[]
  routes: RouteEndpoint[]
  components: UiComponent[]
  topologySummary: {
    totalTypes: number
    totalRoutes: number
    totalComponents: number
    frameworksDetected: string[]
  }
}

export class AstScanner {
  private typeExtractor = new TypeExtractor()
  private routeExtractor = new RouteExtractor()
  private componentExtractor = new ComponentExtractor()

  scanSourceCode(code: string, fileName: string = 'file.tsx'): {
    types: TypeDefinition[]
    routes: RouteEndpoint[]
    components: UiComponent[]
  } {
    const sourceFile = ts.createSourceFile(
      fileName,
      code,
      ts.ScriptTarget.Latest,
      true,
      fileName.endsWith('.tsx') || fileName.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    )

    return {
      types: this.typeExtractor.extractTypes(sourceFile, fileName),
      routes: this.routeExtractor.extractRoutes(sourceFile, fileName),
      components: this.componentExtractor.extractComponents(sourceFile, fileName)
    }
  }

  scanFile(filePath: string): {
    types: TypeDefinition[]
    routes: RouteEndpoint[]
    components: UiComponent[]
  } {
    const code = fs.readFileSync(filePath, 'utf-8')
    return this.scanSourceCode(code, filePath)
  }

  scanDirectory(dirPath: string, extensions: string[] = ['.ts', '.tsx', '.js', '.jsx']): ProjectIntelReport {
    const allFiles = this.collectFiles(dirPath, extensions)
    const combinedTypes: TypeDefinition[] = []
    const combinedRoutes: RouteEndpoint[] = []
    const combinedComponents: UiComponent[] = []

    for (const file of allFiles) {
      let res: ReturnType<AstScanner['scanFile']>
      try {
        res = this.scanFile(file)
      } catch (error) {
        // collectFiles returns a point-in-time snapshot: a file deleted between
        // the walk and the read (e.g. a concurrently removed temp directory) is
        // skipped instead of failing the whole scan.
        if (!(error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT')) throw error
        continue
      }
      combinedTypes.push(...res.types)
      combinedRoutes.push(...res.routes)
      combinedComponents.push(...res.components)
    }

    const frameworks = new Set<string>()
    if (combinedComponents.length > 0) frameworks.add('React')
    for (const r of combinedRoutes) {
      frameworks.add(r.framework)
    }

    return {
      scannedFilesCount: allFiles.length,
      types: combinedTypes,
      routes: combinedRoutes,
      components: combinedComponents,
      topologySummary: {
        totalTypes: combinedTypes.length,
        totalRoutes: combinedRoutes.length,
        totalComponents: combinedComponents.length,
        frameworksDetected: Array.from(frameworks)
      }
    }
  }

  generateTopologyMarkdown(report: ProjectIntelReport, projectRoot: string = '.'): string {
    const lines: string[] = []
    lines.push(`# Architecture Topology & Grounding Report (Gate 1)`)
    lines.push(`\n**Project Root:** \`${projectRoot}\``)
    lines.push(`**Files Scanned:** ${report.scannedFilesCount}`)
    lines.push(`**Detected Stacks:** ${report.topologySummary.frameworksDetected.join(', ') || 'Standard TypeScript'}\n`)

    lines.push(`## 1. API Endpoints & Routes (${report.routes.length})`)
    if (report.routes.length === 0) {
      lines.push('_No explicit API route endpoints discovered._')
    } else {
      lines.push('| Method | Path | Framework | Source Location |')
      lines.push('| :--- | :--- | :--- | :--- |')
      for (const r of report.routes) {
        lines.push(`| \`${r.method}\` | \`${r.path}\` | ${r.framework} | \`${r.file}:${r.line}\` |`)
      }
    }

    lines.push(`\n## 2. UI Components (${report.components.length})`)
    if (report.components.length === 0) {
      lines.push('_No JSX components discovered._')
    } else {
      lines.push('| Component | Kind | Exported | Location |')
      lines.push('| :--- | :--- | :--- | :--- |')
      for (const c of report.components) {
        lines.push(`| \`<${c.name} />\` | ${c.kind} | ${c.exported ? 'Yes' : 'No'} | \`${c.file}:${c.line}\` |`)
      }
    }

    lines.push(`\n## 3. Core Domain Types & Schemas (${report.types.length})`)
    if (report.types.length === 0) {
      lines.push('_No domain types discovered._')
    } else {
      lines.push('| Name | Kind | Exported | Fields | Location |')
      lines.push('| :--- | :--- | :--- | :--- | :--- |')
      for (const t of report.types.slice(0, 30)) {
        const props = t.properties.length > 0 ? t.properties.slice(0, 4).join(', ') : '-'
        lines.push(`| \`${t.name}\` | ${t.kind} | ${t.exported ? 'Yes' : 'No'} | ${props} | \`${t.file}:${t.line}\` |`)
      }
      if (report.types.length > 30) {
        lines.push(`\n_...and ${report.types.length - 30} additional types._`)
      }
    }

    return lines.join('\n')
  }

  private collectFiles(dir: string, extensions: string[]): string[] {
    const results: string[] = []
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
          continue
        }
        results.push(...this.collectFilesLenient(fullPath, extensions))
      } else if (entry.isFile()) {
        if (extensions.some(ext => entry.name.endsWith(ext))) {
          results.push(fullPath)
        }
      }
    }
    return results
  }

  /**
   * Recursive walk step that tolerates a subdirectory removed between the parent
   * listing and this readdir (e.g. concurrent temp-directory cleanup during test
   * runs). The walk is a point-in-time snapshot, so a vanished entry is skipped
   * instead of failing the whole scan; the root directory stays strict.
   */
  private collectFilesLenient(dir: string, extensions: string[]): string[] {
    try {
      return this.collectFiles(dir, extensions)
    } catch (error) {
      if (!(error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT')) throw error
      return []
    }
  }
}

export function summarizeIntelStats(report: ProjectIntelReport): { files: number; routes: number; types: number; components: number } {
  return {
    files: report.scannedFilesCount,
    routes: report.routes.length,
    types: report.types.length,
    components: report.components.length
  }
}

