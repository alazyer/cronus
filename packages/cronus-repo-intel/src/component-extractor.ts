import ts from 'typescript'

export interface UiComponent {
  name: string
  kind: 'functional' | 'class'
  exported: boolean
  hasJsx: boolean
  line: number
  file: string
}

export class ComponentExtractor {
  extractComponents(sourceFile: ts.SourceFile, filePath: string): UiComponent[] {
    const components: UiComponent[] = []

    function isExported(node: ts.Node): boolean {
      const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
      return Boolean(modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
    }

    function containsJsx(node: ts.Node): boolean {
      let found = false
      function search(n: ts.Node) {
        if (
          ts.isJsxElement(n) ||
          ts.isJsxSelfClosingElement(n) ||
          ts.isJsxFragment(n)
        ) {
          found = true
          return
        }
        if (!found) {
          ts.forEachChild(n, search)
        }
      }
      search(node)
      return found
    }

    function isComponentName(name: string): boolean {
      // React components conventionally start with uppercase letter
      return /^[A-Z][a-zA-Z0-9]+$/.test(name)
    }

    function visit(node: ts.Node) {
      // 1. Function declaration: `export function UserCard(props) { return <div>...</div> }`
      if (ts.isFunctionDeclaration(node) && node.name && isComponentName(node.name.text)) {
        const hasJsx = containsJsx(node)
        if (hasJsx) {
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
          components.push({
            name: node.name.text,
            kind: 'functional',
            exported: isExported(node),
            hasJsx: true,
            line,
            file: filePath
          })
        }
      }

      // 2. Variable declaration: `export const Header: React.FC = () => { return <header>...`
      if (ts.isVariableStatement(node)) {
        const exported = isExported(node)
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && isComponentName(decl.name.text)) {
            if (decl.initializer && containsJsx(decl.initializer)) {
              const line = sourceFile.getLineAndCharacterOfPosition(decl.getStart(sourceFile)).line + 1
              components.push({
                name: decl.name.text,
                kind: 'functional',
                exported,
                hasJsx: true,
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
    return components
  }
}

export function countComponentsByKind(components: UiComponent[]): { functional: number; class: number } {
  const functional = components.filter(c => c.kind === 'functional').length
  return { functional, class: components.length - functional }
}

