import { and, eq, inArray, isNull, lt, notInArray, sql } from 'drizzle-orm'
import type { DeadlineState } from './deadlines'

export interface TodayTask {
  key: string
  icon: string
  tone: 'danger' | 'warning' | 'info' | 'brand'
  title: string
  detail: string | null
  action: { label: string, to: string }
}

type Company = typeof tables.companies.$inferSelect

const eurText0 = (n: number) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, useGrouping: 'always' }).format(n)
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const esShort = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).replace('.', '')
const daysTo = (iso: string, today: string) => Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000)

/**
 * Lo que hay que hacer hoy, de lo más urgente a lo menos, cada cosa con su botón.
 * Solo tareas con algo pendiente de verdad: si no hay nada, la lista viene vacía («todo al día»).
 */
export async function todayTasks(company: Company, now = new Date(), viewer?: { role: string }): Promise<TodayTask[]> {
  const db = useDb()
  const today = toISODate(now)
  const s = tables.salesDocuments
  const e = tables.expenses
  const urgent: TodayTask[] = []
  const rest: TodayTask[] = []
  // El gestor consulta: ve lo pendiente, pero los botones solo abren la lista
  const readOnly = viewer?.role === 'advisor'

  const [recv, [bank], [drafts], [unpaid], [noFile]] = await Promise.all([
    receivables(company.id),
    db.select({ n: sql<number>`COUNT(*)`.mapWith(Number) }).from(tables.bankTransactions)
      .where(and(eq(tables.bankTransactions.companyId, company.id), eq(tables.bankTransactions.status, 'pending'))),
    db.select({ n: sql<number>`COUNT(*)`.mapWith(Number) }).from(s)
      .where(and(eq(s.companyId, company.id), eq(s.kind, 'invoice'), eq(s.status, 'draft'))),
    db.select({ n: sql<number>`COUNT(*)`.mapWith(Number), amount: sql<number>`COALESCE(SUM(${e.total} - ${e.paidTotal}), 0)`.mapWith(Number) }).from(e)
      .where(and(eq(e.companyId, company.id), approvedExpense(), inArray(e.status, ['pending', 'partial']), lt(e.dueDate, today))),
    // Gastos del trimestre sin la foto o el PDF (nóminas, cuotas e impuestos no llevan factura adjunta)
    db.select({ n: sql<number>`COUNT(*)`.mapWith(Number) }).from(e)
      .where(and(eq(e.companyId, company.id), isNull(e.fileId), notInArray(e.kind, ['payroll', 'social_security', 'tax']), sql`${e.issueDate} >= ${quarterRange(now.getFullYear(), quarterOf(now)).from}`)),
  ])

  if (recv.overdueCount > 0) {
    urgent.push({
      key: 'overdue',
      icon: 'ph:clock-countdown',
      tone: 'danger',
      title: `${plural(recv.overdueCount, 'factura vencida', 'facturas vencidas')} sin cobrar`,
      detail: `${eurText0(recv.overdueAmount)} fuera de plazo`,
      action: { label: 'Ver', to: '/facturas?estado=overdue&anio=todos' },
    })
  }

  // Plazos de impuestos: los abiertos con modelos sin presentar y los que han terminado sin constar presentados
  const kind = company.kind === 'sociedad' ? 'sociedad' : 'autonomo'
  const taxesTo = (d: DeadlineState) => (d.quarter ? `/impuestos/cerrar?anio=${d.year}&t=${d.quarter}` : `/impuestos?anio=${d.year}`)
  const openNow = upcomingDeadlines(now, kind, 8).filter(d => d.start <= today && daysTo(d.end, today) <= 25)
  const [late, open] = await Promise.all([
    overdueDeadlines(company, now),
    deadlineStates(company, openNow, today).then(list => list.filter(d => d.pending.length > 0)),
  ])
  for (const d of late) {
    urgent.push({
      key: `deadline-late:${d.period}:${d.models[0]}`,
      icon: 'ph:bank',
      tone: 'danger',
      title: `¿Ya presentaste ${d.pending.length === 1 ? 'el modelo' : 'los modelos'} ${d.pending.join(', ')} de ${d.period}?`,
      detail: `${d.title} · el plazo acabó el ${esShort(d.end)} y no consta como presentado`,
      action: { label: readOnly ? 'Ver' : 'Revisar', to: `/calendario?fecha=${d.end}&item=${encodeURIComponent(`tax-${d.period}-${d.models.join('')}`)}` },
    })
  }
  for (const d of open) {
    let amount = d.amount ?? 0
    if (d.quarter) {
      const q = d.quarter as Quarter
      const [vat, irpf] = await Promise.all([
        d.pending.includes('303') ? estimate303(company.id, d.year, q) : null,
        d.pending.includes('130') ? estimate130(company.id, d.year, q) : null,
      ])
      amount = Math.max(0, vat?.result ?? 0) + Math.max(0, irpf?.result ?? 0)
    }
    const days = daysTo(d.end, today)
    urgent.push({
      key: `deadline:${d.period}:${d.models[0]}`,
      icon: 'ph:bank',
      tone: days <= 5 ? 'danger' : 'warning',
      title: `Presenta ${lowerFirst(d.title)} antes del ${esShort(d.end)}`,
      detail: [
        days === 0 ? 'Último día' : `Quedan ${plural(days, 'día', 'días')}`,
        amount > 0 ? `unos ${eurText0(amount)} a ingresar` : null,
        `${d.pending.length === 1 ? 'modelo' : 'modelos'} ${d.pending.join(', ')}`,
      ].filter(Boolean).join(' · '),
      action: { label: readOnly ? 'Ver' : d.quarter ? 'Cerrar trimestre' : 'Preparar', to: taxesTo(d) },
    })
  }

  // Gastos del equipo esperando aprobación (solo los ven quienes pueden aprobar)
  if (viewer && ['owner', 'admin'].includes(viewer.role)) {
    const [toApprove] = await db.select({ n: sql<number>`COUNT(*)`.mapWith(Number), amount: sql<number>`COALESCE(SUM(${e.total}), 0)`.mapWith(Number) }).from(e)
      .where(and(eq(e.companyId, company.id), eq(e.approval, 'pending')))
    if (toApprove!.n > 0) {
      urgent.push({
        key: 'approvals',
        icon: 'ph:check-square-offset',
        tone: 'warning',
        title: `${plural(toApprove!.n, 'gasto del equipo espera', 'gastos del equipo esperan')} tu aprobación`,
        detail: `${eurText0(toApprove!.amount)} · no cuentan en impuestos hasta que los apruebes`,
        action: { label: 'Revisar', to: '/gastos?aprobacion=pending&anio=todos' },
      })
    }
  }

  if (unpaid!.n > 0) {
    urgent.push({
      key: 'payables',
      icon: 'ph:wallet',
      tone: 'warning',
      title: `${plural(unpaid!.n, 'gasto vencido', 'gastos vencidos')} sin pagar`,
      detail: `${eurText0(unpaid!.amount)} pendientes`,
      action: { label: 'Ver', to: '/gastos?estado=pending&anio=todos' },
    })
  }

  // Lo que la IA ha leído y espera una decisión
  const review = await inboxCount(company)
  if (review.imports > 0 && !readOnly) {
    rest.push({
      key: 'imports',
      icon: 'ph:upload-simple',
      tone: 'brand',
      title: plural(review.imports, 'importación por confirmar', 'importaciones por confirmar'),
      detail: 'La IA ya ha leído los documentos: revisa y confirma',
      action: { label: 'Revisar', to: '/documentos' },
    })
  }
  if (review.expenses > 0) {
    rest.push({
      key: 'review',
      icon: 'ph:sparkle',
      tone: 'brand',
      title: `${plural(review.expenses, 'gasto leído', 'gastos leídos')} por la IA por revisar`,
      detail: readOnly ? 'Pendientes de que la empresa compruebe importes y categoría' : 'Comprueba importes y categoría; un toque y listo',
      action: { label: readOnly ? 'Ver' : 'Revisar', to: '/gastos?estado=review&anio=todos' },
    })
  }

  if (bank!.n > 0) {
    rest.push({
      key: 'bank',
      icon: 'ph:piggy-bank',
      tone: 'info',
      title: `${plural(bank!.n, 'movimiento del banco', 'movimientos del banco')} por revisar`,
      detail: 'NUMIQ ya propone a qué corresponde cada uno',
      action: { label: readOnly ? 'Ver' : 'Revisar', to: '/banco' },
    })
  }

  if (drafts!.n > 0) {
    rest.push({
      key: 'drafts',
      icon: 'ph:file-dashed',
      tone: 'brand',
      title: `${plural(drafts!.n, 'borrador de factura', 'borradores de factura')} sin emitir`,
      detail: 'Lo que no se emite no se cobra',
      action: { label: 'Ver', to: '/facturas?estado=draft&anio=todos' },
    })
  }

  if (noFile!.n > 0) {
    rest.push({
      key: 'no-file',
      icon: 'ph:paperclip',
      tone: 'info',
      title: `${plural(noFile!.n, 'gasto', 'gastos')} del trimestre sin justificante`,
      detail: 'Sube la foto o el PDF: Hacienda puede pedirlo',
      action: { label: 'Ver', to: `/gastos?justificante=no&anio=${now.getFullYear()}&t=${quarterOf(now)}` },
    })
  }

  return [...urgent, ...rest]
}
