/** Lo que recibe el modelo del asistente. Sin dependencias: se prueba en scripts/ai-models.test.mjs */

/** Resultado de una herramienta sin los campos vacíos: ocupan y no dicen nada (las instrucciones lo explican) */
export const compactJson = (v: unknown) => JSON.stringify(v, (_, x) => (x === null ? undefined : x))

/**
 * Mensajes que ve el modelo: entre los 20 y los 30 últimos. La ventana avanza a saltos de 10 para que el principio
 * de la conversación no cambie en cada pregunta y se siga leyendo de la caché.
 */
export function historyWindow<T>(messages: T[]): T[] {
  return messages.length <= 30 ? messages : messages.slice(Math.ceil((messages.length - 30) / 10) * 10)
}

const ALL = /\b(tod[oa]s?|enter[oa]s?|complet[oa]s?|vac[ií]a\w*)\b/i
const YES = /^\s*(s[ií]|vale|ok|claro|adelante|hazlo|confirmo|correcto|exacto|eso es)(?![\p{L}])/iu

/**
 * ¿Ha pedido el usuario que sea sobre todo? «Borra las facturas» no lo dice: hay que preguntar cuáles.
 * Un «sí» vale por la pregunta que contesta («¿Las borro todas?»).
 */
export function asksForAll(history: Array<{ role: string, content: string }>) {
  const last = history.at(-1)?.content ?? ''
  return ALL.test(last) || (YES.test(last) && ALL.test(history.at(-2)?.content ?? ''))
}

interface Scope { ids: number[] | null, todos: boolean, tipo: string | null }

/** Filtro que no elige: todos los registros, o todos los clientes, proveedores, servicios o productos */
export function isWideFilter(f: Scope) {
  const { ids, todos: _, tipo, ...rest } = f
  return !ids && (!tipo || /^(cliente|proveedor|servicio|producto)$/.test(tipo)) && Object.values(rest).every(v => v == null)
}

/**
 * ¿Alcanza a todo? Porque el filtro no elige, o porque son los ids de una lista entera que se acaba de consultar
 * (`listed`). Con uno o dos registros no se pregunta: lo normal es que los haya nombrado.
 */
export const reachesAll = (f: Scope, listed: number[][]) =>
  isWideFilter(f) || (!!f.ids && listed.some(l => l.length > 2 && l.every(id => f.ids!.includes(id))))
