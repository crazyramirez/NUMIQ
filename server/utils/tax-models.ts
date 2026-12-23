import { and, eq, gte, inArray, lte, ne, notInArray, sql } from 'drizzle-orm'

/**
 * Borradores de los modelos trimestrales con sus casillas, listos para copiar en el formulario
 * oficial de la Sede de la AEAT, donde el contribuyente se identifica con certificado, Cl@ve o DNIe
 * y presenta. NUMIQ calcula; el formulario de la AEAT vuelve a validar.
 */

type Company = typeof tables.companies.$inferSelect
export type TaxModel = '303' | '130' | '111' | '115'
export type AnnualModel = '390' | '190' | '180' | '347'

export interface ModelBox {
  box: string
  label: string
  value: number | string
  /** Fila destacada (totales y resultado) */
  strong?: boolean
}

export interface ModelDraft {
  /** 200 y 202: Impuesto sobre Sociedades (corporate-tax.ts) */
  model: TaxModel | AnnualModel | '200' | '202'
  title: string
  year: number
  quarter: Quarter | null
  period: string
  from: string
  to: string
  boxes: ModelBox[]
  result: number
  outcome: 'ingresar' | 'devolver' | 'compensar' | 'cero'
  dueDate: string | null
  presentUrl: string
  infoUrl: string
  notes: string[]
  /** Declarados o perceptores (modelos informativos) */
  table?: { columns: string[], rows: Array<Array<string | number>>, numeric: number[] }
}

const PROCEDURE: Record<TaxModel | AnnualModel, string> = { 303: 'G414', 130: 'G601', 111: 'GH01', 115: 'GH02', 390: 'G412', 190: 'GI10', 180: 'GI00', 347: 'GI27' }
const TITLES: Record<TaxModel | AnnualModel, string> = {
  303: 'IVA. Autoliquidación trimestral',
  130: 'IRPF. Pago fraccionado (estimación directa)',
  111: 'Retenciones de profesionales y trabajadores',
  115: 'Retenciones de alquileres',
  390: 'IVA. Resumen anual',
  190: 'Resumen anual de retenciones de profesionales y trabajadores',
  180: 'Resumen anual de retenciones de alquileres',
  347: 'Operaciones con terceros (más de 3.005,06 €)',
}

/** IVA del periodo con las ventas por tipo: facturas por un lado y rectificativas por otro (van en casillas distintas) */
async function vatFigures(companyId: number, from: string, to: string) {
  const vat = await vatPeriod(companyId, from, to)
  const [invoices, rectifying] = vat.files
    ? await Promise.all([salesVatByRate(companyId, from, to, 'invoice'), salesVatByRate(companyId, from, to, 'rectifying')])
    : [[], []]
  return { ...vat, invoices, rectifying }
}

/** Avisos comunes del 303 y el 390 según el régimen de IVA y las operaciones del periodo */
function vatNotes(company: Company, input: InputVat, model: '303' | '390') {
  const self = input.accrued !== 0
  return [
    ...(filesVat(company) ? [] : [`Tu régimen de IVA es ${company.vatRegime === 'exento' ? 'exento' : 'de recargo de equivalencia'}: no presentas el ${model}. Si has cambiado de régimen, indícalo en Ajustes.`]),
    ...(company.vatRegime === 'criterio_caja' ? ['Estás en criterio de caja, pero estas cifras van por fecha de factura (devengo). Antes de presentar, quita el IVA de lo que aún no has cobrado o pagado y suma el de lo que sí, con el 31 de diciembre del año siguiente como tope.'] : []),
    ...(self ? [`Las compras con inversión del sujeto pasivo suman en lo devengado y restan en lo deducible. Si la factura vino sin IVA se calcula al ${SELF_VAT_RATE} %: cámbialo si le toca otro tipo.`] : []),
    ...(input.selfEu.base ? ['Las adquisiciones intracomunitarias se declaran también en el modelo 349.'] : []),
  ]
}

function outcomeOf(result: number, model: TaxModel | AnnualModel, quarter: Quarter | null): ModelDraft['outcome'] {
  if (Math.abs(result) < 0.005) return 'cero'
  if (result > 0) return 'ingresar'
  // El 303 negativo se compensa en trimestres siguientes; en el 4T puede pedirse la devolución
  return (model === '303' && quarter === 4) || model === '390' ? 'devolver' : 'compensar'
}

export async function modelDraft(company: Company, model: TaxModel, year: number, quarter: Quarter): Promise<ModelDraft> {
  const { from, to } = quarterRange(year, quarter)
  const period = `${quarter}T`
  const deadline = deadlinesForYear(year, company.kind).concat(deadlinesForYear(year + 1, company.kind))
    .find(d => d.models.includes(model) && d.period === `${quarter}T ${year}`)
  const base = {
    model, title: TITLES[model], year, quarter, period, from, to,
    dueDate: deadline?.end ?? null,
    presentUrl: `https://sede.agenciatributaria.gob.es/Sede/procedimientoini/${PROCEDURE[model]}.shtml`,
    infoUrl: `https://sede.agenciatributaria.gob.es/Sede/procedimientos/${PROCEDURE[model]}.shtml`,
  }

  if (model === '303') {
    const { input, accrued, deductible, result, invoices, rectifying } = await vatFigures(company.id, from, to)
    const boxes: ModelBox[] = accruedVatBoxes(invoices, rectifying, input)
    boxes.push(
      { box: '27', label: 'Total cuota devengada', value: accrued, strong: true },
      { box: '28', label: 'Base de operaciones interiores corrientes', value: input.current.base },
      { box: '29', label: 'Cuota deducible de operaciones interiores corrientes', value: input.current.vat },
      ...(input.invest.vat ? [{ box: '30', label: 'Base de bienes de inversión', value: input.invest.base }, { box: '31', label: 'Cuota deducible de bienes de inversión', value: input.invest.vat }] : []),
      ...(input.euCurrent.vat ? [{ box: '36', label: 'Base de adquisiciones intracomunitarias corrientes', value: input.euCurrent.base }, { box: '37', label: 'Cuota deducible de adquisiciones intracomunitarias corrientes', value: input.euCurrent.vat }] : []),
      ...(input.euInvest.vat ? [{ box: '38', label: 'Base de adquisiciones intracomunitarias de bienes de inversión', value: input.euInvest.base }, { box: '39', label: 'Cuota deducible de adquisiciones intracomunitarias de bienes de inversión', value: input.euInvest.vat }] : []),
      { box: '45', label: 'Total a deducir', value: deductible, strong: true },
      { box: '46', label: 'Resultado del régimen general (27 − 45)', value: result, strong: true },
      { box: '64', label: 'Suma de resultados', value: result },
      { box: '65', label: '% atribuible a la Administración del Estado', value: 100 },
      { box: '66', label: 'Atribuible a la Administración del Estado', value: result },
      { box: '69', label: 'Resultado', value: result },
      { box: '71', label: 'Resultado de la liquidación', value: result, strong: true },
    )
    return {
      ...base, boxes, result, outcome: outcomeOf(result, model, quarter),
      notes: [
        ...vatNotes(company, input, '303'),
        'Si tienes cuotas a compensar de trimestres anteriores, indícalas en las casillas 110 y 78: el resultado final bajará.',
        ...(quarter === 4 ? ['En el 4T presenta también el resumen anual (modelo 390) si te corresponde.'] : []),
      ],
    }
  }

  if (model === '130') {
    // Acumulado desde el 1 de enero hasta el fin del trimestre
    const [e, filed] = await Promise.all([estimate130(company.id, year, quarter), filed130(company.id, year)])
    const { previous, result } = e
    // Desde la casilla 12 el formulario no admite negativos: ahí va un cero
    const due = Math.max(0, previous)
    const hardRate = hardExpensesRate(year)
    return {
      ...base,
      boxes: [
        { box: '01', label: 'Ingresos computables (acumulado del año)', value: e.income },
        ...(e.hardExpenses
          ? [
              { box: '', label: 'De la casilla 02 · gastos registrados', value: e.recordedExpenses },
              { box: '', label: `De la casilla 02 · ${hardRate} % de difícil justificación`, value: e.hardExpenses },
            ]
          : []),
        { box: '02', label: 'Gastos fiscalmente deducibles (acumulado)', value: e.expenses },
        { box: '03', label: 'Rendimiento neto (01 − 02)', value: e.netIncome, strong: true },
        { box: '04', label: '20 % del rendimiento neto', value: e.twenty },
        { box: '05', label: 'Pagos fraccionados de trimestres anteriores', value: e.paidBefore },
        { box: '06', label: 'Retenciones e ingresos a cuenta (acumulado)', value: e.withheld },
        { box: '07', label: 'Pago fraccionado previo (04 − 05 − 06)', value: previous },
        { box: '12', label: 'Suma de pagos fraccionados previos', value: due },
        { box: '14', label: 'Diferencia', value: due },
        { box: '17', label: 'Total', value: due },
        { box: '19', label: 'Resultado de la autoliquidación', value: result, strong: true },
      ],
      result,
      outcome: outcomeOf(result, model, quarter),
      notes: [
        ...(e.hardExpenses ? [`La casilla 02 incluye el ${hardRate} % de gastos de difícil justificación de la estimación directa simplificada, hasta ${num2(HARD_EXPENSES_CAP)} € al año. Quítalo si aplicas la reducción por trabajar para un único cliente: no son compatibles.`] : []),
        'Los gastos incluyen el IVA que no puedes deducir y el recargo de equivalencia que pagas, por eso pueden superar a los de Informes.',
        ...(company.vatRegime === 'recargo_equivalencia' ? ['En recargo de equivalencia no liquidas el IVA de tus ventas: por eso cuenta como ingreso.'] : []),
        ...(quarter > 1 && filed.slice(0, quarter - 1).some(x => x != null) ? ['La casilla 05 toma los 130 que has marcado como presentados. Si en alguno restaste la minoración de la casilla 13, suma aquí lo que restaste.'] : []),
        'Si tus rendimientos netos del año pasado no superaron 12.000 €, puedes aplicar la minoración de la casilla 13 (de 25 € a 100 €).',
        ...(previous < 0 ? ['Este trimestre no se ingresa nada y el negativo no se devuelve: el cálculo es acumulado, así que ya se tiene en cuenta en los siguientes trimestres del año.'] : []),
      ],
    }
  }

  const { m111, m115: w } = await withholdings(company.id, from, to)
  if (model === '111') {
    const { work, professionals: pro } = m111
    return {
      ...base,
      boxes: [
        { box: '01', label: 'Rendimientos del trabajo: nº de perceptores', value: work.recipients },
        { box: '02', label: 'Importe de las percepciones (nóminas)', value: work.base },
        { box: '03', label: 'Importe de las retenciones (nóminas)', value: work.result },
        { box: '07', label: 'Actividades económicas: nº de perceptores', value: pro.recipients },
        { box: '08', label: 'Importe de las percepciones (profesionales)', value: pro.base },
        { box: '09', label: 'Importe de las retenciones (profesionales)', value: pro.result },
        { box: '28', label: 'Total liquidación (suma de retenciones)', value: m111.result, strong: true },
        { box: '30', label: 'Resultado a ingresar', value: m111.result, strong: true },
      ],
      result: m111.result,
      outcome: outcomeOf(m111.result, model, quarter),
      notes: [
        work.base
          ? 'Las casillas 01 a 03 salen de los gastos de tipo «Nómina» que tienen retención. Si pagas algo en especie, va en las 04 a 06.'
          : 'Si pagas nóminas, regístralas como gasto de tipo «Nómina» con su retención y saldrán en las casillas 01 a 03.',
        ...(m111.result ? [] : ['Sin retenciones en el trimestre: si tienes obligación periódica, presenta la declaración negativa.']),
      ],
    }
  }
  return {
    ...base,
    boxes: [
      { box: '01', label: 'Nº de perceptores', value: w.recipients },
      { box: '02', label: 'Base de las retenciones', value: w.base },
      { box: '03', label: 'Retenciones e ingresos a cuenta', value: w.result },
      { box: '05', label: 'Resultado a ingresar', value: w.result, strong: true },
    ],
    result: w.result,
    outcome: outcomeOf(w.result, model, quarter),
    notes: w.result ? [] : ['Sin retenciones de alquiler en el trimestre.'],
  }
}


// ─── Resúmenes anuales e informativas ────────────────────────────────────────

const num2 = (n: number) => n.toLocaleString('es-ES', { maximumFractionDigits: 2 })
const LIMIT_347 = 3005.06

type Party = { key: string, nif: string, name: string, province: string, quarters: [number, number, number, number] }

function addTo(map: Map<string, Party>, p: { nif: string | null, name: string, postalCode: string | null }, date: string, amount: number) {
  const nif = p.nif ? normalizeNif(p.nif) : ''
  const key = nif || comparableName(p.name)
  const party = map.get(key) ?? { key, nif, name: p.name, province: p.postalCode && /^\d{5}$/.test(p.postalCode) ? p.postalCode.slice(0, 2) : '', quarters: [0, 0, 0, 0] }
  const q = quarterOf(date) - 1
  party.quarters[q] = round2(party.quarters[q]! + amount)
  map.set(key, party)
}

/** Modelo 347: clientes y proveedores con más de 3.005,06 € en el año (IVA incluido), sin operaciones con retención */
export async function model347(companyId: number, year: number) {
  const db = useDb()
  const s = tables.salesDocuments
  const e = tables.expenses
  const from = `${year}-01-01`
  const to = `${year}-12-31`
  const [sales, purchases] = await Promise.all([
    db.select({ date: s.issueDate, total: s.total, irpf: s.irpfTotal, customer: s.customer, contactNif: tables.contacts.nif, contactName: tables.contacts.name, cp: tables.contacts.postalCode })
      .from(s).leftJoin(tables.contacts, eq(tables.contacts.id, s.contactId))
      .where(and(eq(s.companyId, companyId), inArray(s.kind, ['invoice', 'rectifying']), notInArray(s.status, ['draft', 'cancelled']), gte(s.issueDate, from), lte(s.issueDate, to))),
    db.select({ date: e.issueDate, total: e.total, irpf: e.irpfTotal, supplier: e.supplier, contactNif: tables.contacts.nif, contactName: tables.contacts.name, cp: tables.contacts.postalCode })
      .from(e).leftJoin(tables.contacts, eq(tables.contacts.id, e.supplierId))
      .where(and(eq(e.companyId, companyId), approvedExpense(), inArray(e.kind, ['invoice', 'ticket', 'other']), gte(e.issueDate, from), lte(e.issueDate, to))),
  ])
  const clients = new Map<string, Party>()
  const suppliers = new Map<string, Party>()
  for (const r of sales) {
    // Las operaciones con retención las declara quien retiene (190/180), no van al 347
    if (r.irpf) continue
    const nif = r.contactNif ?? r.customer?.nif ?? null
    if (nif && !validateNif(nif).valid) continue
    addTo(clients, { nif, name: r.contactName ?? r.customer?.name ?? 'Sin nombre', postalCode: r.cp ?? r.customer?.postalCode ?? null }, r.date, r.total)
  }
  for (const r of purchases) {
    if (r.irpf) continue
    const nif = r.contactNif ?? r.supplier?.nif ?? null
    if (nif && !validateNif(nif).valid) continue
    addTo(suppliers, { nif, name: r.contactName ?? r.supplier?.name ?? 'Sin nombre', postalCode: r.cp ?? r.supplier?.postalCode ?? null }, r.date, r.total)
  }
  const rows: Array<Array<string | number>> = []
  const sum = (p: Party) => round2(p.quarters.reduce((x, y) => x + y, 0))
  const push = (map: Map<string, Party>, clave: string) => {
    for (const p of [...map.values()].sort((a, b) => sum(b) - sum(a))) {
      if (Math.abs(sum(p)) <= LIMIT_347) continue
      rows.push([clave, p.nif || '—', p.name, p.province || '—', sum(p), ...p.quarters])
    }
  }
  push(clients, 'B · ventas')
  push(suppliers, 'A · compras')
  return rows
}

/** Perceptores con retención del año: profesionales y trabajadores (190) o arrendadores (180) */
async function perceptors(companyId: number, year: number, rent: boolean) {
  const e = tables.expenses
  const cat = tables.categories
  const isRent = sql`COALESCE(${cat.accountCode} = '621', 0)`
  const nifExpr = sql<string | null>`COALESCE(${tables.contacts.nif}, JSON_UNQUOTE(JSON_EXTRACT(${e.supplier}, '$.nif')))`
  const nameExpr = sql<string>`COALESCE(${tables.contacts.name}, JSON_UNQUOTE(JSON_EXTRACT(${e.supplier}, '$.name')), 'Sin nombre')`
  const rows = await useDb().select({
    nif: nifExpr,
    name: nameExpr,
    payroll: sql<number>`MAX(CASE WHEN ${e.kind} = 'payroll' THEN 1 ELSE 0 END)`.mapWith(Number),
    base: sql<number>`SUM(${e.taxBase})`.mapWith(Number),
    irpf: sql<number>`SUM(${e.irpfTotal})`.mapWith(Number),
  }).from(e).leftJoin(cat, eq(cat.id, e.categoryId)).leftJoin(tables.contacts, eq(tables.contacts.id, e.supplierId))
    .where(and(eq(e.companyId, companyId), approvedExpense(), gte(e.issueDate, `${year}-01-01`), lte(e.issueDate, `${year}-12-31`), ne(e.irpfTotal, 0), rent ? sql`${isRent}` : sql`NOT ${isRent}`))
    .groupBy(nifExpr, nameExpr)
  return rows.map(r => ({ nif: r.nif ? normalizeNif(r.nif) : '—', name: r.name, payroll: !!r.payroll, base: round2(r.base), irpf: round2(r.irpf) }))
}

/** Borrador de un resumen anual o declaración informativa del ejercicio */
export async function annualDraft(company: Company, model: AnnualModel, year: number): Promise<ModelDraft> {
  const from = `${year}-01-01`
  const to = `${year}-12-31`
  const deadline = deadlinesForYear(year + 1, company.kind).find(d => d.models.includes(model) && d.period === `${year}`)
  const base = {
    model, title: TITLES[model], year, quarter: null, period: '0A', from, to,
    dueDate: deadline?.end ?? null,
    presentUrl: `https://sede.agenciatributaria.gob.es/Sede/procedimientoini/${PROCEDURE[model]}.shtml`,
    infoUrl: `https://sede.agenciatributaria.gob.es/Sede/procedimientos/${PROCEDURE[model]}.shtml`,
  }

  if (model === '390') {
    const [{ input, accrued, deductible, result, invoices, rectifying }, { income }] = await Promise.all([vatFigures(company.id, from, to), periodSummary(company.id, from, to)])
    const boxes: ModelBox[] = []
    const pair = (label: string, x: BaseAndVat) => {
      if (x.base || x.vat) boxes.push({ box: '', label: `${label} (base)`, value: x.base }, { box: '', label: `${label} (cuota)`, value: x.vat })
    }
    for (const g of invoices.filter(x => x.base || x.vat)) {
      boxes.push({ box: '', label: `Régimen general · base al ${num2(g.rate)} %`, value: g.base }, { box: '', label: `Cuota al ${num2(g.rate)} %`, value: g.vat })
      if (g.surcharge) boxes.push({ box: '', label: `Recargo de equivalencia ${num2(g.surchargeRate)} %`, value: g.surcharge })
    }
    pair('Adquisiciones intracomunitarias', input.selfEu)
    pair('Otras operaciones con inversión del sujeto pasivo', input.selfOther)
    pair('Modificación por facturas rectificativas', { base: round2(rectifying.reduce((s, g) => s + g.base, 0)), vat: round2(rectifying.reduce((s, g) => s + g.vat, 0)) })
    const surchargeChange = round2(rectifying.reduce((s, g) => s + g.surcharge, 0))
    if (surchargeChange) boxes.push({ box: '', label: 'Modificación del recargo de equivalencia', value: surchargeChange })
    boxes.push(
      { box: '', label: 'Total cuotas de IVA devengadas', value: accrued, strong: true },
      { box: '', label: 'Deducible · operaciones interiores corrientes (base)', value: input.current.base },
      { box: '', label: 'Deducible · operaciones interiores corrientes (cuota)', value: input.current.vat },
    )
    pair('Deducible · bienes de inversión', input.invest)
    pair('Deducible · adquisiciones intracomunitarias corrientes', input.euCurrent)
    pair('Deducible · adquisiciones intracomunitarias de inversión', input.euInvest)
    boxes.push(
      { box: '', label: 'Total cuotas deducibles', value: deductible, strong: true },
      { box: '', label: 'Resultado del régimen general', value: result, strong: true },
      { box: '', label: 'Volumen total de operaciones (bases del año)', value: income },
    )
    return {
      ...base, boxes, result, outcome: outcomeOf(result, model, null),
      notes: [
        ...vatNotes(company, input, '390'),
        'El 390 resume tus cuatro 303 del año: el resultado debe coincidir con la suma de lo que declaraste en ellos.',
        'En el formulario indica también tu actividad (epígrafe IAE) y la prorrata si tienes operaciones exentas.',
      ],
    }
  }

  if (model === '347') {
    const rows = await model347(company.id, year)
    return {
      ...base,
      boxes: [{ box: '', label: 'Declarados', value: rows.length, strong: true }],
      result: 0,
      outcome: 'cero',
      table: { columns: ['Clave', 'NIF', 'Nombre', 'Prov.', 'Anual', '1T', '2T', '3T', '4T'], rows, numeric: [4, 5, 6, 7, 8] },
      notes: [
        'Se declaran los clientes y proveedores con más de 3.005,06 € en el año, IVA incluido.',
        'No van las operaciones con retención (las declara quien retiene) ni las intracomunitarias (modelo 349).',
        ...(rows.length ? [] : ['Este año no tienes operaciones que declarar: no estás obligado a presentar el 347.']),
      ],
    }
  }

  const list = await perceptors(company.id, year, model === '180')
  const totalBase = round2(list.reduce((x, r) => x + r.base, 0))
  const totalIrpf = round2(list.reduce((x, r) => x + r.irpf, 0))
  return {
    ...base,
    boxes: [
      { box: '', label: 'Nº de perceptores', value: list.length },
      { box: '', label: model === '180' ? 'Base de las retenciones (alquileres)' : 'Importe de las percepciones', value: totalBase },
      { box: '', label: 'Retenciones e ingresos a cuenta', value: totalIrpf, strong: true },
    ],
    result: 0,
    outcome: 'cero',
    table: {
      columns: model === '180' ? ['NIF', 'Arrendador', 'Base', 'Retención'] : ['NIF', 'Perceptor', 'Clave', 'Percepciones', 'Retención'],
      rows: list.map(r => (model === '180' ? [r.nif, r.name, r.base, r.irpf] : [r.nif, r.name, r.payroll ? 'A · trabajo' : 'G · profesional', r.base, r.irpf])),
      numeric: model === '180' ? [2, 3] : [3, 4],
    },
    notes: model === '180'
      ? ['Indica en el formulario la referencia catastral y la dirección de cada inmueble alquilado.', 'Las retenciones deben coincidir con la suma de tus cuatro 115 del año.']
      : ['Las retenciones deben coincidir con la suma de tus cuatro 111 del año.', ...(list.length ? [] : ['Sin retenciones en el año: no tienes que presentar el 190.'])],
  }
}
