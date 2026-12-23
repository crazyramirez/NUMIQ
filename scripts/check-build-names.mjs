/**
 * Nombres sin definir en el servidor compilado. Las funciones de server/utils y shared/utils se importan solas,
 * pero ese importador no reconoce alguna forma de usarlas (p. ej. `(LISTA as readonly string[])`): el typecheck
 * pasa y la ruta falla al usarla con «X is not defined». Aquí se ve antes de publicar.
 *
 *   npm run build && node scripts/check-build-names.mjs [carpeta de salida]
 */
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'

const root = resolve(process.argv[2] || '.output', 'server/chunks')
const files = readdirSync(root, { recursive: true }).map(String).filter(f => f.endsWith('.mjs') && !f.includes('node_modules')).map(f => join(root, f).replace(/\\/g, '/'))
/** Globales de Node que no están en las librerías de TypeScript */
const NODE = new Set(['Buffer', 'setImmediate', 'clearImmediate', 'global', 'process', 'require', 'module', '__dirname', '__filename'])

const program = ts.createProgram(files, {
  allowJs: true, checkJs: true, noEmit: true, noResolve: true, strict: false, types: [],
  target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, lib: ['lib.esnext.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
})
const missing = new Map()
for (const file of files) {
  const source = program.getSourceFile(file)
  for (const d of program.getSemanticDiagnostics(source)) {
    if (d.code !== 2304 && d.code !== 2552) continue
    const name = /'([^']+)'/.exec(ts.flattenDiagnosticMessageText(d.messageText, ' '))?.[1]
    if (name && !NODE.has(name)) missing.set(name, `${file.slice(root.length + 1)}:${source.getLineAndCharacterOfPosition(d.start).line + 1}`)
  }
}
for (const [name, at] of missing) console.error(`✘ ${name} no está definido (${at})`)
if (missing.size) process.exit(1)
console.log(`✔ ${files.length} archivos compilados, todos los nombres definidos`)
