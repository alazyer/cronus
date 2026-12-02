import ts from 'typescript'

export interface TypeDefinition {
  name: string
  kind: 'interface' | 'type' | 'class' | 'enum'
  exported: boolean
  properties: string[]
  line: number
  file: string
}

export class TypeExtractor {
  extractTypes(sourceFile: ts.SourceFile, filePath: string): TypeDefinition[] {
    const results: TypeDefinition[] = []

    function isExported(node: ts.Node): boolean {
      const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
      return Boolean(modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
    }

    function visit(node: ts.Node) {
      if (ts.isInterfaceDeclaration(node)) {
        const properties: string[] = []
        node.members.forEach(member => {
          if (member.name && ts.isIdentifier(member.name)) {
            properties.push(member.name.text)
          }
        })
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
        results.push({
          name: node.name.text,
          kind: 'interface',
          exported: isExported(node),
          properties,
          line,
          file: filePath
        })
      } else if (ts.isTypeAliasDeclaration(node)) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
        results.push({
          name: node.name.text,
          kind: 'type',
          exported: isExported(node),
          properties: [],
          line,
          file: filePath
        })
      } else if (ts.isClassDeclaration(node) && node.name) {
        const properties: string[] = []
        node.members.forEach(member => {
          if (member.name && ts.isIdentifier(member.name)) {
            properties.push(member.name.text)
          }
        })
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
        results.push({
          name: node.name.text,
          kind: 'class',
          exported: isExported(node),
          properties,
          line,
          file: filePath
        })
      } else if (ts.isEnumDeclaration(node)) {
        const properties = node.members.map(m => m.name.getText(sourceFile))
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
        results.push({
          name: node.name.text,
          kind: 'enum',
          exported: isExported(node),
          properties,
          line,
          file: filePath
        })
      }

      ts.forEachChild(node, visit)
    }

    visit(sourceFile)
    return results
  }
}

export function filterExportedTypes(types: TypeDefinition[]): TypeDefinition[] {
  return types.filter(t => t.exported)
}

