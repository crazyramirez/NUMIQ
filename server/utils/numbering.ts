import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import type { Db } from './db'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type SalesKind = typeof tables.salesDocuments.$inferSelect.kind

/** Tipos que comparten numeración: facturas con rectificativas, presupuestos y proformas aparte */
export function numberFamily(kind: string): SalesKind[] {
  return kind === 'quote' ? ['quote'] : kind === 'proforma' ? ['proforma'] : ['invoice', 'rectifying']
}

export function formatNumber(s: { prefix: string, padding: number, yearlyReset: boolean }, year: number, seq: number) {
  const n = String(seq).padStart(s.padding, '0')
  return s.yearlyReset ? `${s.prefix}${year}-${n}` : `${s.prefix}${n}`
}

/**
 * Siguiente número correlativo de una serie. Dentro de una transacción: el INSERT … ON DUPLICATE KEY
 * bloquea la fila del contador hasta el commit, así dos facturas a la vez nunca comparten número.
 */
export async function takeNextNumber(tx: Tx, companyId: number, seriesId: number, year: number) {
  // La serie llega del documento: solo vale si es de la misma empresa
  const [s] = await tx.select().from(tables.series).where(and(eq(tables.series.id, seriesId), eq(tables.series.companyId, companyId)))
  if (!s) throw createError({ statusCode: 400, statusMessage: 'Serie no encontrada' })
  const counterYear = s.yearlyReset ? year : 0
  await tx.insert(tables.seriesCounters)
    .values({ seriesId, year: counterYear, lastNumber: 1 })
    .onDuplicateKeyUpdate({ set: { lastNumber: sql`${tables.seriesCounters.lastNumber} + 1` } })
  const [c] = await tx.select().from(tables.seriesCounters)
    .where(and(eq(tables.seriesCounters.seriesId, seriesId), eq(tables.seriesCounters.year, counterYear)))
  const first = c!.lastNumber
  // Números ya usados fuera del contador (importados, a mano o de otra serie con el mismo prefijo): se saltan
  const d = tables.salesDocuments
  const rows = await tx.select({ number: d.number, seriesId: d.seriesId, year: d.year, sequence: d.sequence }).from(d)
    .where(and(eq(d.companyId, companyId), or(
      and(eq(d.seriesId, seriesId), eq(d.year, year), sql`${d.sequence} >= ${first}`),
      and(inArray(d.kind, numberFamily(s.kind)), isNotNull(d.number), sql`LEFT(${d.number}, ${s.prefix.length}) = ${s.prefix}`),
    )))
  const numbers = new Set(rows.map(r => r.number?.toUpperCase()))
  const sequences = new Set(rows.filter(r => r.seriesId === seriesId && r.year === year).map(r => r.sequence))
  let sequence = first
  while (sequences.has(sequence) || numbers.has(formatNumber(s, year, sequence).toUpperCase())) sequence++
  if (sequence !== first) {
    await tx.update(tables.seriesCounters).set({ lastNumber: sequence })
      .where(and(eq(tables.seriesCounters.seriesId, seriesId), eq(tables.seriesCounters.year, counterYear)))
  }
  return { sequence, number: formatNumber(s, year, sequence) }
}

/**
 * Bloquea la serie hasta el final de la transacción y dice si se reinicia cada año. Va antes de cualquier
 * lectura normal (que fijaría la foto de los datos): así, al comprobar las fechas, ya se ve la factura que
 * se estaba emitiendo a la vez y la correlatividad no se salta.
 */
export async function lockSeries(tx: Tx, companyId: number, seriesId: number) {
  const [s] = await tx.select({ yearlyReset: tables.series.yearlyReset }).from(tables.series)
    .where(and(eq(tables.series.id, seriesId), eq(tables.series.companyId, companyId)))
    .for('update')
  if (!s) throw createError({ statusCode: 400, statusMessage: 'Serie no encontrada' })
  return s
}

/**
 * Documento importado con un número del formato de una serie propia: el contador sigue desde él, para que
 * la siguiente automática no lo repita. Un número mucho más largo que los de la serie es de otro programa.
 */
export async function advanceSeries(tx: Tx, companyId: number, kind: SalesKind, year: number, number: string | null) {
  if (!number) return
  const own = await tx.select().from(tables.series)
    .where(and(eq(tables.series.companyId, companyId), inArray(tables.series.kind, numberFamily(kind)), isNull(tables.series.archivedAt)))
  for (const s of own) {
    const seq = sequenceOf(s, year, number)
    if (!seq || String(seq).length > Math.max(s.padding, 5)) continue
    await tx.insert(tables.seriesCounters)
      .values({ seriesId: s.id, year: s.yearlyReset ? year : 0, lastNumber: seq })
      .onDuplicateKeyUpdate({ set: { lastNumber: sql`GREATEST(${tables.seriesCounters.lastNumber}, ${seq})` } })
  }
}

/** Dos series del mismo grupo con el mismo prefijo y formato darían los mismos números */
export async function assertPrefixFree(tx: Pick<Tx, 'select'>, companyId: number, input: { kind: string, prefix: string, yearlyReset: boolean }, exceptId?: number) {
  const s = tables.series
  const rows = await tx.select({ name: s.name, prefix: s.prefix }).from(s).where(and(
    eq(s.companyId, companyId), inArray(s.kind, numberFamily(input.kind)), isNull(s.archivedAt), eq(s.yearlyReset, input.yearlyReset),
    exceptId ? ne(s.id, exceptId) : undefined,
  ))
  const same = rows.find(r => r.prefix.trim().toUpperCase() === input.prefix.trim().toUpperCase())
  if (same) throw createError({ statusCode: 409, statusMessage: `La serie «${same.name}» ya usa el prefijo «${same.prefix}»: los números se repetirían`, data: { field: 'prefix' } })
}

/** Secuencia de un número escrito a mano si sigue el formato de la serie (F2026-0050 → 50); si no, null */
export function sequenceOf(s: { prefix: string, yearlyReset: boolean }, year: number, number: string) {
  const head = s.yearlyReset ? `${s.prefix}${year}-` : s.prefix
  if (!number.toUpperCase().startsWith(head.toUpperCase())) return null
  const tail = number.slice(head.length)
  if (!/^\d{1,9}$/.test(tail)) return null
  return Number(tail) || null
}

/**
 * Número escrito a mano: si encaja en la serie, su secuencia queda reservada y el contador no se queda
 * por detrás (F2026-0050 a mano → la siguiente automática es F2026-0051). Fuera del formato, sin secuencia.
 * Con `keepNumber` (el número ya estaba emitido y solo cambia el año o la serie) un choque no impide guardar.
 */
export async function claimManualNumber(tx: Tx, companyId: number, seriesId: number, year: number, number: string, docId: number, opts: { keepNumber?: boolean } = {}) {
  const [s] = await tx.select().from(tables.series).where(and(eq(tables.series.id, seriesId), eq(tables.series.companyId, companyId)))
  if (!s) return null
  const seq = sequenceOf(s, year, number)
  if (!seq) return null
  const [taken] = await tx.select({ number: tables.salesDocuments.number }).from(tables.salesDocuments)
    .where(and(
      eq(tables.salesDocuments.companyId, companyId),
      eq(tables.salesDocuments.seriesId, seriesId),
      eq(tables.salesDocuments.year, year),
      eq(tables.salesDocuments.sequence, seq),
      ne(tables.salesDocuments.id, docId),
    ))
    .limit(1)
  if (taken && opts.keepNumber) return null
  if (taken) throw createError({ statusCode: 409, statusMessage: `Ese número ya está usado en la serie: ${taken.number ?? seq}`, data: { field: 'number' } })
  const counterYear = s.yearlyReset ? year : 0
  await tx.insert(tables.seriesCounters)
    .values({ seriesId, year: counterYear, lastNumber: seq })
    .onDuplicateKeyUpdate({ set: { lastNumber: sql`GREATEST(${tables.seriesCounters.lastNumber}, ${seq})` } })
  return seq
}
