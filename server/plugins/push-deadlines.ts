import { eq, inArray } from 'drizzle-orm'

/**
 * Aviso de plazos de impuestos: a 5 días y el último día, si queda algún modelo sin presentar.
 * Cada hora en horario laboral; cada aviso sale una sola vez por empresa (se apunta en sus ajustes).
 * Desactivable con NUXT_PUSH_DEADLINES_DISABLED=true.
 */
const EVERY_MS = 60 * 60_000
const FIRST_RUN_MS = 90_000

const daysLeft = (end: string, today: string) => Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000)
const noticeKey = (d: FiscalDeadline, days: number) => `deadline:${d.period}:${d.title}:${days <= 1 ? 'last' : 'soon'}`

export default defineNitroPlugin((nitro) => {
  if (import.meta.prerender || process.env.NUXT_PUSH_DEADLINES_DISABLED === 'true') return
  let busy = false

  async function tick() {
    if (busy || !businessHours()) return
    busy = true
    try {
      await ensureDbReady()
      const db = useDb()
      // Solo empresas con alguien que tenga los avisos activados
      const subscribed = await db.selectDistinct({ companyId: tables.companyMembers.companyId }).from(tables.companyMembers)
        .innerJoin(tables.pushSubscriptions, eq(tables.pushSubscriptions.userId, tables.companyMembers.userId))
        .where(inArray(tables.companyMembers.role, ['owner', 'admin']))
      if (!subscribed.length) return
      const companies = await db.select().from(tables.companies).where(inArray(tables.companies.id, subscribed.map(s => s.companyId)))
      const now = new Date()
      const today = toISODate(now)
      for (const company of companies) {
        const kind = company.kind === 'sociedad' ? 'sociedad' : 'autonomo'
        const settings = (company.settings ?? {}) as { pushSent?: Record<string, string> }
        const sent = { ...(settings.pushSent ?? {}) }
        let changed = false
        const near = upcomingDeadlines(now, kind, 8).filter((d) => {
          const days = daysLeft(d.end, today)
          return days <= 5 && d.start <= today && !sent[noticeKey(d, days)]
        })
        // Solo se avisa de lo que de verdad le toca a la empresa y no consta presentado
        for (const d of await deadlineStates(company, near, today)) {
          if (!d.pending.length) continue
          const days = daysLeft(d.end, today)
          await notifyCompany(company.id, {
            title: days <= 0 ? `Hoy acaba el plazo: ${d.title}` : days === 1 ? `Mañana acaba el plazo: ${d.title}` : `Quedan ${days} días: ${d.title}`,
            body: `${d.pending.length === 1 ? 'Modelo' : 'Modelos'} ${d.pending.join(', ')} · ${d.period}. ${d.quarter ? 'Ciérralo paso a paso en NUMIQ.' : 'Prepáralo en NUMIQ.'}`,
            url: d.quarter ? `/impuestos/cerrar?anio=${d.year}&t=${d.quarter}` : `/impuestos?anio=${d.year}`,
            tag: `deadline-${d.period}-${d.models[0]}`,
          })
          sent[noticeKey(d, days)] = new Date().toISOString()
          changed = true
        }
        if (changed) await updateCompanySettings(company.id, () => ({ pushSent: sent }))
      }
    }
    catch (err) {
      console.error('[push] plazos', err)
    }
    finally {
      busy = false
    }
  }

  const first = setTimeout(tick, FIRST_RUN_MS)
  const timer = setInterval(tick, EVERY_MS)
  nitro.hooks.hook('close', () => {
    clearTimeout(first)
    clearInterval(timer)
  })
})
