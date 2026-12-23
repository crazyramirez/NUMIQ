import { and, desc, eq, gte, inArray, lte, ne, notInArray, or, sql } from 'drizzle-orm'

/**
 * Cifras de negocio y estimaciones fiscales. Criterio de devengo: cuentan las facturas por su
 * fecha de expedición (no por el cobro), como en el 303 y el 130 del régimen general.
 */

const s = () => tables.salesDocuments
const e = () => tables.expenses

const salesWhere = (companyId: number, from: string, to: string) => and(
  eq(s().companyId, companyId),
  inArray(s().kind, ['invoice', 'rectifying']),
  notInArray(s().status, ['draft', 'cancelled']),
  gte(s().issueDate, from),
  lte(s().issueDate, to),
)

const expensesWhere = (companyId: number, from: string, to: string) => and(
  eq(e().companyId, companyId),
  approvedExpense(),
  gte(e().issueDate, from),
  lte(e().issueDate, to),
)

export interface PeriodSummary {
  income: number
  /** Importe total de las facturas (con impuestos), para mostrar */
  incomeTotal: number
  vatCharged: number
  irpfWithheld: number
  /** Base de ventas con retención (para la regla del 70 % del modelo 130) */
  incomeWithRetention: number
  expenses: number
  /** Importe total de los gastos (con impuestos), para mostrar */
  expensesTotal: number
  deductibleExpenses: number
  vatDeductible: number
  profit: number
  /**
   * Ingresos y gastos para el IRPF. No son los del beneficio de los informes: el IVA que no se puede
   * deducir y el recargo de equivalencia pagado también son gasto.
   */
  fiscalIncome: number
  fiscalExpenses: number
}

/** IVA de una compra con inversión del sujeto pasivo: el anotado o, si vino sin IVA, el tipo general */
const selfVat = () => sql`(CASE WHEN ${e().vatTotal} = 0 THEN ${e().taxBase} * ${sql.raw(String(SELF_VAT_RATE))} / 100 ELSE ${e().vatTotal} END)`

/**
 * Gasto fiscal de cada apunte (expresión SQL): la base, el recargo de equivalencia y el IVA que no se
 * recupera, en la proporción en que el gasto es deducible. Un vehículo al 0 % en IRPF sigue en 0 aunque
 * la mitad de su IVA no se deduzca. Los bienes de inversión no cuentan: se amortizan.
 */
export function fiscalExpenseSql(deductsVat: boolean) {
  const vat = sql`(CASE WHEN ${e().reverseCharge} THEN ${selfVat()} ELSE ${e().vatTotal} END)`
  const lost = deductsVat ? sql`${vat} * (100 - ${e().vatDeductiblePct}) / 100` : vat
  return sql`(CASE WHEN ${e().isInvestment} THEN 0 ELSE (${e().taxBase} + ${e().surchargeTotal} + ${lost}) * ${e().deductiblePct} / 100 END)`
}

/** Lo que la inversión del sujeto pasivo cambia en el resultado del IVA: solo la parte que no se puede deducir */
export function reverseChargeVatSql() {
  return sql`(CASE WHEN NOT ${e().reverseCharge} THEN 0 WHEN ${e().vatTotal} = 0 THEN ${selfVat()} * (100 - ${e().vatDeductiblePct}) / 100 ELSE ${e().vatTotal} END)`
}

/** Régimen de IRPF e IVA de la empresa: de él dependen el 303 y los gastos del 130 */
async function taxProfile(companyId: number) {
  const c = tables.companies
  const [row] = await useDb().select({ taxRegime: c.taxRegime, vatRegime: c.vatRegime }).from(c).where(eq(c.id, companyId))
  return { taxRegime: row?.taxRegime ?? null, vatRegime: row?.vatRegime ?? null }
}

export async function periodSummary(companyId: number, from: string, to: string): Promise<PeriodSummary> {
  const db = useDb()
  const profile = await taxProfile(companyId)
  const [[inc], [exp]] = await Promise.all([
    db.select({
      income: sql<number>`COALESCE(SUM(${s().taxBase}), 0)`.mapWith(Number),
      incomeTotal: sql<number>`COALESCE(SUM(${s().total}), 0)`.mapWith(Number),
      vatCharged: sql<number>`COALESCE(SUM(${s().vatTotal} + ${s().surchargeTotal}), 0)`.mapWith(Number),
      irpfWithheld: sql<number>`COALESCE(SUM(${s().irpfTotal}), 0)`.mapWith(Number),
      incomeWithRetention: sql<number>`COALESCE(SUM(CASE WHEN ${s().irpfTotal} <> 0 THEN ${s().taxBase} ELSE 0 END), 0)`.mapWith(Number),
    }).from(s()).where(salesWhere(companyId, from, to)),
    db.select({
      expenses: sql<number>`COALESCE(SUM(${e().taxBase}), 0)`.mapWith(Number),
      expensesTotal: sql<number>`COALESCE(SUM(${e().total}), 0)`.mapWith(Number),
      deductibleExpenses: sql<number>`COALESCE(SUM(CASE WHEN ${e().isInvestment} THEN 0 ELSE ${e().taxBase} * ${e().deductiblePct} / 100 END), 0)`.mapWith(Number),
      vatDeductible: sql<number>`COALESCE(SUM(${e().vatTotal} * ${e().vatDeductiblePct} / 100), 0)`.mapWith(Number),
      fiscalExpenses: sql<number>`COALESCE(SUM(${fiscalExpenseSql(filesVat(profile))}), 0)`.mapWith(Number),
    }).from(e()).where(expensesWhere(companyId, from, to)),
  ])
  const income = round2(inc!.income)
  const deductibleExpenses = round2(exp!.deductibleExpenses)
  return {
    // En recargo de equivalencia el IVA cobrado no se liquida: es un ingreso más
    fiscalIncome: profile.vatRegime === 'recargo_equivalencia' ? round2(inc!.income + inc!.vatCharged) : income,
    fiscalExpenses: round2(exp!.fiscalExpenses),
    income,
    incomeTotal: round2(inc!.incomeTotal),
    vatCharged: round2(inc!.vatCharged),
    irpfWithheld: round2(inc!.irpfWithheld),
    incomeWithRetention: round2(inc!.incomeWithRetention),
    expenses: round2(exp!.expenses),
    expensesTotal: round2(exp!.expensesTotal),
    deductibleExpenses,
    vatDeductible: round2(exp!.vatDeductible),
    profit: round2(income - round2(exp!.expenses)),
  }
}

/**
 * Retenciones practicadas a proveedores: alquileres (cuenta 621) → 115, resto → 111. El 111 separa las
 * nóminas (rendimientos del trabajo) de los profesionales. Los abonos con retención restan.
 */
export async function withholdings(companyId: number, from: string, to: string) {
  const e = tables.expenses
  const cat = tables.categories
  const isRent = sql`COALESCE(${cat.accountCode} = '621', 0)`
  const isPayroll = sql`(${e.kind} = 'payroll')`
  const rows = await useDb().select({
    rent: sql<boolean>`${isRent}`.mapWith(Boolean),
    payroll: sql<boolean>`${isPayroll}`.mapWith(Boolean),
    base: sql<number>`SUM(${e.taxBase})`.mapWith(Number),
    amount: sql<number>`SUM(${e.irpfTotal})`.mapWith(Number),
    // Los que no tienen ficha de proveedor cuentan, al menos, como un perceptor
    recipients: sql<number>`COUNT(DISTINCT ${e.supplierId}) + MAX(${e.supplierId} IS NULL)`.mapWith(Number),
  }).from(e).leftJoin(cat, eq(cat.id, e.categoryId))
    .where(and(eq(e.companyId, companyId), approvedExpense(), gte(e.issueDate, from), lte(e.issueDate, to), sql`${e.irpfTotal} <> 0`))
    .groupBy(isRent, isPayroll)
  const pick = (list: typeof rows) => ({
    base: round2(list.reduce((t, r) => t + r.base, 0)),
    result: round2(list.reduce((t, r) => t + r.amount, 0)),
    recipients: list.reduce((t, r) => t + r.recipients, 0),
  })
  const others = rows.filter(r => !r.rent)
  return {
    m111: { ...pick(others), work: pick(others.filter(r => r.payroll)), professionals: pick(others.filter(r => !r.payroll)) },
    m115: pick(rows.filter(r => r.rent)),
  }
}

/** Gastos con IVA o con inversión del sujeto pasivo de un periodo, repartidos por casillas del 303 */
export async function inputVatOf(companyId: number, from: string, to: string): Promise<InputVat> {
  const db = useDb()
  const c = tables.contacts
  const l = tables.expenseTaxLines
  const rows = await db.select({
    id: e().id, taxBase: e().taxBase, vatTotal: e().vatTotal, vatDeductiblePct: e().vatDeductiblePct,
    isInvestment: e().isInvestment, reverseCharge: e().reverseCharge,
    supplier: e().supplier, contactNif: c.nif, contactCountry: c.country,
  }).from(e()).leftJoin(c, eq(c.id, e().supplierId))
    .where(and(expensesWhere(companyId, from, to), or(ne(e().vatTotal, 0), eq(e().reverseCharge, true))))
  const lines = rows.length
    ? await db.select({ expenseId: l.expenseId, base: l.base, vatRate: l.vatRate, vatAmount: l.vatAmount }).from(l).where(inArray(l.expenseId, rows.map(r => r.id)))
    : []
  const byExpense = new Map<number, typeof lines>()
  for (const x of lines) byExpense.set(x.expenseId, [...(byExpense.get(x.expenseId) ?? []), x])
  return inputVat(rows.map(r => ({
    taxBase: r.taxBase, vatTotal: r.vatTotal, vatDeductiblePct: r.vatDeductiblePct, isInvestment: r.isInvestment, reverseCharge: r.reverseCharge,
    eu: r.reverseCharge && isEuSupplier({ nif: r.contactNif ?? r.supplier?.nif, country: r.contactCountry ?? r.supplier?.country }),
    lines: byExpense.get(r.id) ?? [],
  })))
}

/**
 * IVA de un periodo: devengado (ventas y el que se autorrepercute en compras con inversión del sujeto
 * pasivo) menos deducible. Exentos y comercio en recargo de equivalencia no lo liquidan: todo a cero.
 */
export async function vatPeriod(companyId: number, from: string, to: string) {
  const none = inputVat([])
  if (!filesVat(await taxProfile(companyId))) return { files: false, charged: 0, input: none, accrued: 0, deductible: 0, result: 0 }
  const [[sales], input] = await Promise.all([
    useDb().select({ charged: sql<number>`COALESCE(SUM(${s().vatTotal} + ${s().surchargeTotal}), 0)`.mapWith(Number) }).from(s()).where(salesWhere(companyId, from, to)),
    inputVatOf(companyId, from, to),
  ])
  const charged = round2(sales!.charged)
  const accrued = round2(charged + input.accrued)
  return { files: true, charged, input, accrued, deductible: input.deductible, result: round2(accrued - input.deductible) }
}

/** Modelo 303: IVA devengado − IVA deducible del trimestre */
export async function estimate303(companyId: number, year: number, q: Quarter) {
  const { from, to } = quarterRange(year, q)
  const { accrued, deductible, result } = await vatPeriod(companyId, from, to)
  return { accrued, deductible, result }
}

/** Resultado de los 130 ya presentados del año, por trimestre (null: sin presentar) */
export async function filed130(companyId: number, year: number): Promise<Array<number | null>> {
  const f = tables.taxFilings
  const rows = await useDb().select({ period: f.period, result: f.result }).from(f)
    .where(and(eq(f.companyId, companyId), eq(f.year, year), eq(f.model, '130'), inArray(f.status, ['filed', 'paid'])))
  return [1, 2, 3, 4].map(q => rows.find(r => r.period === `${q}T`)?.result ?? null)
}

/**
 * Modelo 130 (estimación directa): 20 % del rendimiento neto acumulado del año, menos retenciones
 * soportadas y pagos de trimestres anteriores. Nunca sale negativo a ingresar.
 */
export async function estimate130(companyId: number, year: number, q: Quarter) {
  const [profile, filed, ...periods] = await Promise.all([
    taxProfile(companyId),
    filed130(companyId, year),
    ...([1, 2, 3, 4] as Quarter[]).filter(i => i <= q).map(i => periodSummary(companyId, `${year}-01-01`, quarterRange(year, i).to)),
  ])
  const quarters = model130Quarters(
    periods.map(p => ({ income: p.fiscalIncome, expenses: p.fiscalExpenses, withheld: p.irpfWithheld })),
    { year, simplified: profile.taxRegime === 'directa_simplificada', filed },
  )
  return quarters[q - 1]!
}

/** Ingresos y gastos por mes, últimos `months` meses incluido el actual: bases (y beneficio) y totales con impuestos */
export async function monthlySeries(companyId: number, months = 12) {
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth() - months + 1, 1)
  const from = toISODate(start)
  const to = toISODate(new Date(now.getFullYear(), now.getMonth() + 1, 0))
  const db = useDb()
  const ym = (col: unknown) => sql<string>`DATE_FORMAT(${col}, '%Y-%m')`
  const [inc, exp] = await Promise.all([
    db.select({ month: ym(s().issueDate), amount: sql<number>`SUM(${s().taxBase})`.mapWith(Number), total: sql<number>`SUM(${s().total})`.mapWith(Number) })
      .from(s()).where(salesWhere(companyId, from, to)).groupBy(ym(s().issueDate)),
    db.select({ month: ym(e().issueDate), amount: sql<number>`SUM(${e().taxBase})`.mapWith(Number), total: sql<number>`SUM(${e().total})`.mapWith(Number) })
      .from(e()).where(expensesWhere(companyId, from, to)).groupBy(ym(e().issueDate)),
  ])
  const incBy = new Map(inc.map(r => [r.month, r]))
  const expBy = new Map(exp.map(r => [r.month, r]))
  return Array.from({ length: months }, (_, i) => {
    const d = new Date(start.getFullYear(), start.getMonth() + i, 1)
    const month = toISODate(d).slice(0, 7)
    const income = round2(incBy.get(month)?.amount ?? 0)
    const expenses = round2(expBy.get(month)?.amount ?? 0)
    return { month, income, expenses, profit: round2(income - expenses), incomeTotal: round2(incBy.get(month)?.total ?? 0), expensesTotal: round2(expBy.get(month)?.total ?? 0) }
  })
}

/** `by`: 'base' en informes y modelos; 'total' (con impuestos) en las pantallas */
export async function topClients(companyId: number, from: string, to: string, limit = 5, by: 'base' | 'total' = 'base') {
  const c = tables.contacts
  const col = by === 'total' ? s().total : s().taxBase
  const rows = await useDb().select({
    id: s().contactId,
    name: sql<string>`COALESCE(${c.name}, JSON_UNQUOTE(JSON_EXTRACT(${s().customer}, '$.name')), 'Sin cliente')`,
    amount: sql<number>`SUM(${col})`.mapWith(Number),
  }).from(s()).leftJoin(c, eq(c.id, s().contactId))
    .where(salesWhere(companyId, from, to))
    .groupBy(s().contactId, c.name)
    .orderBy(desc(sql`SUM(${col})`))
    .limit(limit)
  return rows.map(r => ({ ...r, amount: round2(r.amount) }))
}

export async function expensesByCategory(companyId: number, from: string, to: string, by: 'base' | 'total' = 'base') {
  const cat = tables.categories
  const col = by === 'total' ? e().total : e().taxBase
  const rows = await useDb().select({
    id: e().categoryId,
    name: sql<string>`COALESCE(${cat.name}, 'Sin categoría')`,
    icon: cat.icon,
    color: cat.color,
    amount: sql<number>`SUM(${col})`.mapWith(Number),
    total: sql<number>`SUM(${e().total})`.mapWith(Number),
  }).from(e()).leftJoin(cat, eq(cat.id, e().categoryId))
    .where(expensesWhere(companyId, from, to))
    .groupBy(e().categoryId, cat.name, cat.icon, cat.color)
    .orderBy(desc(sql`SUM(${col})`))
  return rows.map(r => ({ ...r, amount: round2(r.amount), total: round2(r.total) }))
}

export async function receivables(companyId: number) {
  const today = madridToday()
  const [r] = await useDb().select({
    amount: sql<number>`COALESCE(SUM(${s().total} - ${s().paidTotal}), 0)`.mapWith(Number),
    count: sql<number>`COUNT(*)`.mapWith(Number),
    overdueAmount: sql<number>`COALESCE(SUM(CASE WHEN ${s().dueDate} < ${today} THEN ${s().total} - ${s().paidTotal} ELSE 0 END), 0)`.mapWith(Number),
    overdueCount: sql<number>`COALESCE(SUM(CASE WHEN ${s().dueDate} < ${today} THEN 1 ELSE 0 END), 0)`.mapWith(Number),
  }).from(s()).where(and(
    eq(s().companyId, companyId),
    inArray(s().kind, ['invoice', 'rectifying']),
    inArray(s().status, [...OPEN_STATUSES]),
  ))
  return { amount: round2(r!.amount), count: r!.count, overdueAmount: round2(r!.overdueAmount), overdueCount: r!.overdueCount }
}

export async function payables(companyId: number) {
  const [r] = await useDb().select({
    amount: sql<number>`COALESCE(SUM(${e().total} - ${e().paidTotal}), 0)`.mapWith(Number),
    count: sql<number>`COUNT(*)`.mapWith(Number),
  }).from(e()).where(and(eq(e().companyId, companyId), approvedExpense(), inArray(e().status, ['pending', 'partial'])))
  return { amount: round2(r!.amount), count: r!.count }
}
