import { looksLikeEuVat, normalizeNif, validateNif } from './nif.ts'
import { pctOf, round2 } from './tax.ts'

/**
 * Reglas de los modelos 303, 390 y 130 sin base de datos: las usan las estimaciones, los borradores y
 * los informes, y se prueban en scripts/tax-money.test.mjs.
 */

// ─── IVA soportado e inversión del sujeto pasivo ─────────────────────────────

/** Tipo con el que se autorrepercute una compra con inversión del sujeto pasivo que viene sin IVA */
export const SELF_VAT_RATE = 21

const EU_COUNTRIES = new Set(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'EL', 'GR', 'FI', 'FR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'])

/** ¿Proveedor de otro país de la UE? Manda su NIF-IVA; el país de la ficha es «ES» si nadie lo cambió */
export function isEuSupplier(p: { nif?: string | null, country?: string | null }) {
  const nif = normalizeNif(p.nif ?? '')
  if (nif && validateNif(nif).valid) return false
  if (nif && looksLikeEuVat(nif)) return !nif.startsWith('ES')
  return EU_COUNTRIES.has((p.country ?? '').toUpperCase())
}

export interface InputVatRow {
  taxBase: number
  vatTotal: number
  /** % del IVA que se puede deducir */
  vatDeductiblePct: number
  isInvestment: boolean
  /** Inversión del sujeto pasivo o adquisición intracomunitaria */
  reverseCharge: boolean
  /** Proveedor de otro país de la UE */
  eu: boolean
  lines: Array<{ base: number, vatRate: number, vatAmount: number }>
}

export interface BaseAndVat {
  base: number
  vat: number
}

export interface InputVat {
  /** Deducible: operaciones interiores corrientes (28-29) y bienes de inversión (30-31) */
  current: BaseAndVat
  invest: BaseAndVat
  /** Deducible: adquisiciones intracomunitarias corrientes (36-37) y de inversión (38-39) */
  euCurrent: BaseAndVat
  euInvest: BaseAndVat
  /** Devengado que declara quien compra: intracomunitarias (10-11) y resto de inversión del sujeto pasivo (12-13) */
  selfEu: BaseAndVat
  selfOther: BaseAndVat
  accrued: number
  deductible: number
}

/**
 * IVA de los gastos repartido por casillas. En las compras con inversión del sujeto pasivo el IVA lo
 * declara quien compra: suma en lo devengado y resta en lo deducible, así que con derecho a deducirlo
 * todo no cambia el resultado.
 */
export function inputVat(rows: InputVatRow[]): InputVat {
  const zero = (): BaseAndVat => ({ base: 0, vat: 0 })
  const out = { current: zero(), invest: zero(), euCurrent: zero(), euInvest: zero(), selfEu: zero(), selfOther: zero() }
  const add = (t: BaseAndVat, base: number, vat: number) => {
    t.base += base
    t.vat += vat
  }
  for (const r of rows) {
    const share = r.vatDeductiblePct / 100
    if (r.reverseCharge) {
      const lines = r.lines.length ? r.lines : [{ base: r.taxBase, vatRate: 0, vatAmount: r.vatTotal }]
      const base = lines.reduce((s, l) => s + l.base, 0)
      const vat = lines.reduce((s, l) => s + (l.vatAmount || pctOf(l.base, l.vatRate || SELF_VAT_RATE)), 0)
      add(r.eu ? out.selfEu : out.selfOther, base, vat)
      add(r.eu ? (r.isInvestment ? out.euInvest : out.euCurrent) : r.isInvestment ? out.invest : out.current, base * share, vat * share)
      continue
    }
    // La casilla de base solo lleva lo que tuvo IVA: una factura puede mezclar líneas exentas
    const base = r.lines.length ? r.lines.reduce((s, l) => s + (l.vatAmount ? l.base : 0), 0) : r.vatTotal ? r.taxBase : 0
    add(r.isInvestment ? out.invest : out.current, base * share, r.vatTotal * share)
  }
  for (const t of Object.values(out)) {
    t.base = round2(t.base)
    t.vat = round2(t.vat)
  }
  return {
    ...out,
    accrued: round2(out.selfEu.vat + out.selfOther.vat),
    deductible: round2(out.current.vat + out.invest.vat + out.euCurrent.vat + out.euInvest.vat),
  }
}

// ─── IVA devengado del 303 ───────────────────────────────────────────────────

export interface VatRateGroup {
  rate: number
  surchargeRate: number
  base: number
  vat: number
  surcharge: number
}

export interface VatBox {
  box: string
  label: string
  value: number
}

const pctLabel = (n: number) => n.toLocaleString('es-ES', { maximumFractionDigits: 2 })

/**
 * Casillas 01 a 26 del 303. Las rectificativas no restan en las filas de cada tipo: van aparte, en
 * «Modificación de bases y cuotas» (14-15, y 25-26 las del recargo de equivalencia).
 */
export function accruedVatBoxes(invoices: VatRateGroup[], rectifying: VatRateGroup[], self: Pick<InputVat, 'selfEu' | 'selfOther'>): VatBox[] {
  const sum = (list: VatRateGroup[], key: 'base' | 'vat' | 'surcharge') => round2(list.reduce((s, g) => s + g[key], 0))
  const boxes: VatBox[] = []
  // Una fila por tipo (4 %, 10 % y 21 %; otros tipos en la fila más próxima)
  const rows: Array<[string, string, string, number, (rate: number) => boolean]> = [
    ['01', '02', '03', 4, r => r > 0 && r < 7],
    ['04', '05', '06', 10, r => r >= 7 && r < 15],
    ['07', '08', '09', 21, r => r >= 15],
  ]
  for (const [b, t, c, rate, fits] of rows) {
    const list = invoices.filter(g => fits(g.rate))
    const base = sum(list, 'base')
    const vat = sum(list, 'vat')
    if (!base && !vat) continue
    boxes.push({ box: b, label: `Base imponible al ${rate} %`, value: base }, { box: t, label: 'Tipo %', value: rate }, { box: c, label: `Cuota al ${rate} %`, value: vat })
  }
  if (self.selfEu.base || self.selfEu.vat) {
    boxes.push({ box: '10', label: 'Base de adquisiciones intracomunitarias', value: self.selfEu.base }, { box: '11', label: 'Cuota de adquisiciones intracomunitarias', value: self.selfEu.vat })
  }
  if (self.selfOther.base || self.selfOther.vat) {
    boxes.push({ box: '12', label: 'Base de otras operaciones con inversión del sujeto pasivo', value: self.selfOther.base }, { box: '13', label: 'Cuota de otras operaciones con inversión del sujeto pasivo', value: self.selfOther.vat })
  }
  const changed = rectifying.filter(g => g.rate > 0)
  if (sum(changed, 'base') || sum(changed, 'vat')) {
    boxes.push({ box: '14', label: 'Modificación de bases (facturas rectificativas)', value: sum(changed, 'base') }, { box: '15', label: 'Modificación de cuotas (facturas rectificativas)', value: sum(changed, 'vat') })
  }
  // Recargo de equivalencia repercutido
  const surcharges: Array<[string, string, string, number]> = [['16', '17', '18', 0.5], ['19', '20', '21', 1.4], ['22', '23', '24', 5.2]]
  for (const [b, t, c, rate] of surcharges) {
    const list = invoices.filter(g => g.surchargeRate === rate)
    const amount = sum(list, 'surcharge')
    if (!amount) continue
    boxes.push({ box: b, label: `Base recargo ${pctLabel(rate)} %`, value: sum(list, 'base') }, { box: t, label: 'Tipo recargo %', value: rate }, { box: c, label: 'Cuota recargo', value: amount })
  }
  const changedSurcharge = rectifying.filter(g => g.surcharge)
  if (sum(changedSurcharge, 'surcharge')) {
    boxes.push({ box: '25', label: 'Modificación de bases del recargo de equivalencia', value: sum(changedSurcharge, 'base') }, { box: '26', label: 'Modificación de cuotas del recargo de equivalencia', value: sum(changedSurcharge, 'surcharge') })
  }
  return boxes
}

// ─── Modelo 130 ──────────────────────────────────────────────────────────────

/** Tope anual de los gastos de difícil justificación */
export const HARD_EXPENSES_CAP = 2000

/** % de los gastos de difícil justificación: el 5 %, salvo en 2023 (7 %) */
export const hardExpensesRate = (year: number) => (year === 2023 ? 7 : 5)

/**
 * Provisiones y gastos de difícil justificación (estimación directa simplificada): un % de lo que
 * queda tras restar los demás gastos, hasta 2.000 € al año. Con pérdidas no hay.
 */
export function hardExpenses(net: number, year: number) {
  return net > 0 ? Math.min(HARD_EXPENSES_CAP, pctOf(net, hardExpensesRate(year))) : 0
}

export interface Model130Input {
  /** Acumulado desde el 1 de enero hasta el fin del trimestre */
  income: number
  expenses: number
  withheld: number
}

export interface Model130Figures {
  income: number
  /** Gastos registrados, sin los de difícil justificación */
  recordedExpenses: number
  hardExpenses: number
  /** Casilla 02: los registrados más los de difícil justificación */
  expenses: number
  netIncome: number
  /** Casilla 04: 20 % del rendimiento neto */
  twenty: number
  /** Casilla 05: lo ingresado en los trimestres anteriores */
  paidBefore: number
  withheld: number
  /** Casilla 07: puede salir negativa */
  previous: number
  result: number
}

/**
 * Modelo 130 trimestre a trimestre: 20 % del rendimiento neto acumulado, menos retenciones y pagos
 * anteriores. `filed`: resultado de los ya presentados, que manda sobre el calculado (si después se
 * añade o corrige una factura, lo que se ingresó sigue siendo lo que se presentó).
 */
export function model130Quarters(quarters: Model130Input[], opts: { year: number, simplified: boolean, filed?: Array<number | null | undefined> }): Model130Figures[] {
  const out: Model130Figures[] = []
  let paidBefore = 0
  for (const [i, q] of quarters.entries()) {
    const hard = opts.simplified ? hardExpenses(round2(q.income - q.expenses), opts.year) : 0
    const expenses = round2(q.expenses + hard)
    const netIncome = round2(q.income - expenses)
    const twenty = netIncome > 0 ? pctOf(netIncome, 20) : 0
    const previous = round2(twenty - paidBefore - q.withheld)
    const result = Math.max(0, previous)
    out.push({ income: q.income, recordedExpenses: q.expenses, hardExpenses: hard, expenses, netIncome, twenty, paidBefore, withheld: q.withheld, previous, result })
    paidBefore = round2(paidBefore + Math.max(0, opts.filed?.[i] ?? result))
  }
  return out
}
