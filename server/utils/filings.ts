import { and, eq, inArray } from 'drizzle-orm'

/**
 * Marcar como presentado un plazo de un toque (el calendario, «Hoy» y el asistente): NUMIQ apunta el
 * resultado que calcula para cada modelo. El justificante y el importe exacto se pueden añadir después en Impuestos.
 */

type Company = typeof tables.companies.$inferSelect
type Filing = typeof tables.taxFilings.$inferSelect

/** Modelos cuya presentación se registra en NUMIQ y se puede calcular */
export const FILING_MODELS = ['303', '130', '111', '115', '390', '190', '180', '347', '200', '202'] as const
export type FilingModel = typeof FILING_MODELS[number]

/** Periodo guardado: 1T-4T (trimestre), 1P-3P (pago fraccionado del 202) o 0A (anual) */
export const FILING_PERIOD = /^([1-4]T|[1-3]P|0A)$/

const QUARTERLY = new Set(['303', '130', '111', '115'])

/** ¿Ese modelo se presenta en ese periodo? (el 202 no va por trimestres ni el 390 por pagos) */
export function periodFits(model: string, period: string) {
  if (model === '202') return /^[1-3]P$/.test(period)
  return QUARTERLY.has(model) ? /^[1-4]T$/.test(period) : period === '0A'
}

/** «202 · 3P 2026», «390 · 2025» */
export const filingLabel = (model: string, period: string, year: number) => `${model} · ${period === '0A' ? year : `${period} ${year}`}`

/** Plazo de la AEAT al que corresponde un modelo y periodo */
export function filingDeadline(company: Pick<Company, 'kind'>, model: string, period: string, year: number) {
  const name = period === '0A' ? String(year) : `${period} ${year}`
  return [...deadlinesForYear(year, company.kind), ...deadlinesForYear(year + 1, company.kind)].find(d => d.models.includes(model) && d.period === name) ?? null
}

/** Resultado que NUMIQ calcula para un modelo con lo registrado */
export async function draftFor(company: Company, model: FilingModel, period: string, year: number): Promise<ModelDraft> {
  if (!periodFits(model, period)) throw createError({ statusCode: 400, statusMessage: `El modelo ${model} no se presenta en ese periodo` })
  const n = Number(period.slice(0, 1))
  if (model === '202') return corporateDraft(company, '202', year, n as 1 | 2 | 3)
  if (model === '200') return corporateDraft(company, '200', year)
  if (QUARTERLY.has(model)) {
    if (model === '130' && (company.kind !== 'autonomo' || company.taxRegime === 'modulos')) throw createError({ statusCode: 400, statusMessage: 'El modelo 130 es para autónomos en estimación directa' })
    return modelDraft(company, model as TaxModel, year, n as Quarter)
  }
  return annualDraft(company, model as AnnualModel, year)
}

export interface MarkInput {
  year: number
  period: string
  models: FilingModel[]
  status?: 'filed' | 'paid'
  /** Día en que se presentó; sin él, hoy */
  filedAt?: string | null
  /** Resultado declarado, si se conoce (solo con un modelo); sin él, el que calcula NUMIQ */
  result?: number | null
}

/** Marca los modelos y devuelve los ids creados. Lo que ya constaba presentado no se toca: puede llevar justificante */
export async function markFiled(company: Company, input: MarkInput): Promise<{ ids: number[], models: string[] }> {
  const f = tables.taxFilings
  const db = useDb()
  const models = [...new Set(input.models)]
  const key = and(eq(f.companyId, company.id), eq(f.year, input.year), eq(f.period, input.period), inArray(f.model, models))
  const before = await db.select().from(f).where(key)
  const todo = models.filter(m => !before.some(x => x.model === m && isFiled(x)))
  if (!todo.length) return { ids: [], models: [] }
  const drafts = await Promise.all(todo.map(m => draftFor(company, m, input.period, input.year)))
  await db.transaction(async (tx) => {
    for (const [i, model] of todo.entries()) {
      const values = {
        status: input.status ?? 'filed' as const,
        result: todo.length === 1 && input.result != null ? input.result : drafts[i]!.result,
        filedAt: input.filedAt ? new Date(`${input.filedAt}T12:00:00`) : new Date(),
      }
      await tx.insert(f).values({ companyId: company.id, model, year: input.year, period: input.period, ...values }).onDuplicateKeyUpdate({ set: values })
    }
  })
  const rows = await db.select({ id: f.id, model: f.model }).from(f).where(key)
  return { ids: rows.filter(r => todo.includes(r.model as FilingModel)).map(r => r.id), models: todo }
}

const isFiled = (x: Pick<Filing, 'status'>) => x.status === 'filed' || x.status === 'paid'

/** Quita la marca de presentado. El justificante sigue en el archivo */
export async function unmarkFiled(companyId: number, ids: number[]) {
  if (!ids.length) return 0
  const db = useDb()
  const r = await db.delete(tables.taxFilings).where(and(eq(tables.taxFilings.companyId, companyId), inArray(tables.taxFilings.id, ids)))
  await db.update(tables.files).set({ linkedType: null, linkedId: null })
    .where(and(eq(tables.files.companyId, companyId), eq(tables.files.linkedType, 'tax_filing'), inArray(tables.files.linkedId, ids)))
  return r[0].affectedRows
}
