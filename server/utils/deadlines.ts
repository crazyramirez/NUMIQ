import { and, eq, inArray } from 'drizzle-orm'

/**
 * Estado real de cada plazo de Hacienda para una empresa: qué modelos le tocan, cuáles constan presentados
 * y cuáles faltan. Lo usan el calendario, «Hoy», los avisos al móvil, Impuestos y el asistente, para que
 * todos digan lo mismo.
 */

type Company = typeof tables.companies.$inferSelect

/** Modelos cuya presentación NUMIQ no registra: solo se avisa del plazo */
const UNTRACKED = new Set(['100'])

/**
 * - none: no hay nada que presentar (sin retenciones, sin cuota en el 202, módulos…)
 * - done: todo lo que tocaba consta presentado
 * - pending / today: por presentar, con el plazo aún abierto o por abrir
 * - overdue: el plazo acabó y no consta presentado
 * - past: acabó antes de que la empresa empezara a usar NUMIQ; no se da por incumplido
 * - reminder: se presenta fuera de NUMIQ (Renta); solo se recuerda
 */
export type DeadlineStatus = 'none' | 'done' | 'pending' | 'today' | 'overdue' | 'past' | 'reminder'

export interface DeadlineState extends FiscalDeadline {
  /** Trimestre al que se refiere, si es trimestral */
  quarter: number | null
  year: number
  /** Periodo como se guarda en la presentación: 3T, 2P, 0A */
  filingPeriod: string
  /** Lo que toca presentar */
  required: string[]
  done: string[]
  pending: string[]
  /** Modelos del plazo que esta empresa no tiene que presentar */
  skipped: string[]
  status: DeadlineStatus
  /** Lo ingresado según lo presentado, o la estimación si es el 202 y está pendiente */
  amount: number | null
  /** Falta un dato para saber si toca (la cuota del último Impuesto sobre Sociedades) */
  needsQuota: boolean
}

/** Periodo del plazo (3T 2026, 1P 2026, 2026) → cómo se guarda la presentación (año y periodo) */
export function filingKey(period: string) {
  const m = /^([1-4])T (\d{4})$/.exec(period)
  return {
    quarter: m ? Number(m[1]) : null,
    period: m ? `${m[1]}T` : period.length === 4 ? '0A' : period.slice(0, 2),
    year: m ? Number(m[2]) : Number(period.slice(-4)),
  }
}

/** Último día del periodo que se declara (no el del plazo) */
function periodEnd(d: FiscalDeadline) {
  const k = filingKey(d.period)
  if (k.quarter) return quarterRange(k.year, k.quarter as Quarter).to
  return k.period === '0A' ? `${k.year}-12-31` : d.start
}

export async function deadlineStates(company: Company, list: FiscalDeadline[], today = toISODate(new Date())): Promise<DeadlineState[]> {
  if (!list.length) return []
  const f = tables.taxFilings
  const filings = await useDb().select({ model: f.model, year: f.year, period: f.period, result: f.result }).from(f)
    .where(and(eq(f.companyId, company.id), inArray(f.status, ['filed', 'paid'])))
  // Varios plazos del mismo año comparten el mismo cálculo de Sociedades
  const corporate = new Map<number, ReturnType<typeof corporateEstimate>>()
  const estimateOf = (year: number) => {
    let p = corporate.get(year)
    if (!p) corporate.set(year, p = corporateEstimate(company, year))
    return p
  }
  const joined = company.createdAt ? toISODate(company.createdAt) : null

  return Promise.all(list.map(async (d): Promise<DeadlineState> => {
    const k = filingKey(d.period)
    const own = filings.filter(x => d.models.includes(x.model) && x.year === k.year && x.period === k.period)
    const done = d.models.filter(m => own.some(x => x.model === m))
    const payment = d.models.includes('202') ? (await estimateOf(k.year)).payments[Number(k.period.slice(0, 1)) - 1] ?? null : null
    // Antes de darse de alta no había nada que declarar
    const before = !!company.activityStartDate && periodEnd(d) < company.activityStartDate
    // Sobre el beneficio del año no se sabe cuánto saldrá hasta que acabe el periodo: el plazo se avisa igual
    const mayApply = !!payment && payment.method === 'base' && !payment.started
    const applies = before ? [] : payment ? (payment.amount > 0 || mayApply ? ['202'] : []) : await requiredModels(company, d, today)
    // Lo presentado cuenta aunque no tocara; lo que no aplica no se pide
    const required = d.models.filter(m => applies.includes(m) || done.includes(m))
    const pending = required.filter(m => !done.includes(m))
    const filed = round2(own.reduce((s, x) => s + Math.max(0, x.result), 0))
    let status: DeadlineStatus
    if (d.models.every(m => UNTRACKED.has(m)) && !done.length) status = before ? 'none' : 'reminder'
    else if (!required.length) status = 'none'
    else if (!pending.length) status = 'done'
    else if (d.end < today) status = joined && d.end < joined ? 'past' : 'overdue'
    else status = d.end === today ? 'today' : 'pending'
    return {
      ...d,
      quarter: k.quarter,
      year: k.year,
      filingPeriod: k.period,
      required,
      done,
      pending,
      skipped: d.models.filter(m => !required.includes(m)),
      status,
      amount: filed || (pending.includes('202') ? payment?.amount ?? null : null) || null,
      needsQuota: !before && !done.length && !!payment?.needsQuota,
    }
  }))
}

/**
 * Modelos de un plazo que de verdad hay que presentar, con los criterios de «Cerrar trimestre»:
 * 111 y 115 solo con retenciones, 130 no en módulos ni sociedades, 190 y 180 si hubo retenciones en el
 * año y 347 si alguien pasa de 3.005,06 €. El 202 va aparte: solo si sale a ingresar.
 */
async function requiredModels(company: Company, d: FiscalDeadline, today: string): Promise<string[]> {
  const k = filingKey(d.period)
  const vat = filesVat(company)
  if (d.models.every(m => UNTRACKED.has(m))) return []
  if (d.models.includes('347')) return (await model347(company.id, k.year)).length ? ['347'] : []
  // Solo se consultan las retenciones si el plazo lleva algún modelo que dependa de ellas
  const range = k.quarter ? quarterRange(k.year, k.quarter as Quarter) : { from: `${k.year}-01-01`, to: `${k.year}-12-31` }
  // Un periodo que no ha acabado aún puede traer retenciones: se mira si las ha habido en el último año
  if (range.to >= today) range.from = range.from < addDaysISO(today, -365) ? range.from : addDaysISO(today, -365)
  const wh = d.models.some(m => ['111', '115', '190', '180'].includes(m)) ? await withholdings(company.id, range.from, range.to) : null
  const has = (w?: { result: number, recipients: number }) => !!w && (w.recipients > 0 || w.result !== 0)
  return d.models.filter((m) => {
    switch (m) {
      case '303':
      case '390': return vat
      case '130': return company.kind !== 'sociedad' && company.taxRegime !== 'modulos'
      case '111':
      case '190': return has(wh?.m111)
      case '115':
      case '180': return has(wh?.m115)
      default: return true
    }
  })
}

/**
 * Lo que le queda por delante a la empresa: primero los plazos que han terminado sin constar presentados y
 * después los próximos, sin los que no le tocan ni los que ya están presentados.
 */
export async function nextDeadlines(company: Company, now = new Date(), count = 6): Promise<DeadlineState[]> {
  const out = await overdueDeadlines(company, now)
  const list = upcomingDeadlines(now, company.kind, 40)
  // De seis en seis: casi siempre basta con los primeros, y cada plazo son varias consultas
  for (let i = 0; i < list.length && out.length < count; i += 6) {
    const states = await deadlineStates(company, list.slice(i, i + 6), toISODate(now))
    out.push(...states.filter(d => d.status !== 'done' && (d.status !== 'none' || d.needsQuota)))
  }
  return out.slice(0, count)
}

/** Plazos que acabaron hace poco y no constan presentados: hay que marcarlos o ponerse al día */
export async function overdueDeadlines(company: Company, now = new Date(), days = 60): Promise<DeadlineState[]> {
  const today = toISODate(now)
  const from = addDaysISO(today, -days)
  const year = now.getFullYear()
  const list = [...deadlinesForYear(year - 1, company.kind), ...deadlinesForYear(year, company.kind)].filter(d => d.end < today && d.end >= from)
  return (await deadlineStates(company, list, today)).filter(d => d.status === 'overdue')
}
