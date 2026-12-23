/** Volcado SQL de NUMIQ: partirlo en órdenes y comprobar que solo lleva las que genera la propia app */

const SPECIAL = /['"`;]|--[ \t]|\/\*/g

/** Separa las órdenes por «;», sin confundirse con los que van dentro de textos, nombres o comentarios */
export function* sqlStatements(script: string): Generator<string> {
  let from = 0
  let at = 0
  const skipTo = (i: number) => (at = i < 0 ? script.length : i)
  while (at < script.length) {
    SPECIAL.lastIndex = at
    const m = SPECIAL.exec(script)
    if (!m) break
    const c = m[0]
    if (c === ';') {
      const statement = script.slice(from, m.index).trim()
      if (statement) yield statement
      from = at = m.index + 1
    }
    else if (c.startsWith('--')) skipTo(script.indexOf('\n', m.index))
    else if (c === '/*') skipTo(script.indexOf('*/', m.index + 2) < 0 ? -1 : script.indexOf('*/', m.index + 2) + 2)
    else {
      let i = m.index + 1
      for (;;) {
        const end = script.indexOf(c, i)
        if (end < 0) {
          i = script.length
          break
        }
        // Barras invertidas justo antes de la comilla: impares = comilla escapada
        let slashes = 0
        if (c !== '`') while (script[end - 1 - slashes] === '\\') slashes++
        if (slashes % 2) i = end + 1
        else if (script[end + 1] === c) i = end + 2
        else {
          i = end + 1
          break
        }
      }
      at = i
    }
  }
  const rest = script.slice(from).trim()
  if (rest && rest.replace(/--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\//g, '').trim()) yield rest
}

/** Sin los comentarios de delante («-- Table structure for…») */
export const stripLeadingComments = (s: string) => s.replace(/^(?:\s*--[^\n]*(?:\n|$))+/, '').trim()

const ALLOWED = [
  /^DROP TABLE IF EXISTS `([\w$]+)`$/i,
  /^CREATE TABLE `([\w$]+)` \(/i,
  /^INSERT INTO `([\w$]+)` (?:\([^)]*\) )?VALUES\s*\(/i,
]
const ALLOWED_SET = /^SET (?:NAMES utf8mb4|FOREIGN_KEY_CHECKS = [01]|SQL_MODE = "NO_AUTO_VALUE_ON_ZERO"|time_zone = "\+00:00")$/i

/** Tabla sobre la que actúa la orden, null si es un ajuste de la conexión; error si no es de una copia de NUMIQ */
export function cloneStatementTable(statement: string): string | null {
  if (ALLOWED_SET.test(statement)) return null
  for (const re of ALLOWED) {
    const m = re.exec(statement.length > 400 ? statement.slice(0, 400) : statement)
    if (m) return m[1]!
  }
  throw new Error(`La copia contiene órdenes que NUMIQ no genera (${statement.slice(0, 40).replace(/\s+/g, ' ')}…): no se ha tocado nada`)
}
