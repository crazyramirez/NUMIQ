import { and, count, eq, gte, sql } from 'drizzle-orm'
import type { AiModesReport } from '../../../shared/utils/ai-models'
import { AI_MODES } from '../../../shared/utils/ai-models'

/** Lo que costaría cada modo con el uso real de los últimos 30 días de la clave de quien pregunta */
export default defineEventHandler(async (event): Promise<AiModesReport> => {
  const user = await requireUser(event)
  const u = tables.aiUsage
  const since = madridDay(new Date(Date.now() - 29 * 86_400_000))
  const sum = (col: typeof u.inputTokens | typeof u.cachedTokens | typeof u.outputTokens | typeof u.costUsd) => sql<number>`COALESCE(SUM(${col}), 0)`.mapWith(Number)
  const [rows, rate] = await Promise.all([
    useDb().select({ task: u.task, model: u.model, calls: count(), input: sum(u.inputTokens), cached: sum(u.cachedTokens), output: sum(u.outputTokens), usd: sum(u.costUsd) })
      .from(u).where(and(eq(u.keyUserId, user.id), gte(u.day, since))).groupBy(u.task, u.model),
    usdPerEur(madridDay()),
  ])
  const eur = (usd: number) => (rate ? usd / rate : null)
  if (!rows.length) return { actual: null, estimates: AI_MODES.map(id => ({ id, usd: null, eur: null })) }

  const estimates = AI_MODES.map((id) => {
    const models = aiModelsFor(id)
    const usd = rows.reduce((total, r) => {
      // La voz se cobra por minuto y no depende del modo
      if (r.task === 'voz') return total + r.usd
      const chat = r.task === 'asistente'
      const review = r.task === 'documentos_revision' || (r.task === 'documentos' && r.model.startsWith('gpt-5.5'))
      const model = chat ? models.chat : review ? models.review : models.docs
      // En el chat, lo que no estaba en la caché se guarda en ella; de un documento, solo las instrucciones
      const cacheWrite = chat && paysCacheWrites(model) ? r.input - r.cached : 0
      return total + aiCostUsd(model, { input: r.input, cached: r.cached, cacheWrite, output: r.output }, null, r.calls)
    }, 0)
    return { id, usd, eur: eur(usd) }
  })
  const usd = rows.reduce((s, r) => s + r.usd, 0)
  return { actual: { usd, eur: eur(usd) }, estimates }
})
