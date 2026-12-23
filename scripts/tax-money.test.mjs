import test from 'node:test'
import assert from 'node:assert/strict'
import * as tax from '../shared/utils/tax.ts'
import * as nif from '../shared/utils/nif.ts'
import * as fiscal from '../shared/utils/fiscal.ts'
import { validIban, taxIdsInText } from '../shared/utils/duplicate-matching.ts'
import { SELF_VAT_RATE, accruedVatBoxes, hardExpenses, inputVat, isEuSupplier, model130Quarters } from '../shared/utils/tax-rules.ts'

// En la app son auto-imports de Nuxt
Object.assign(globalThis, tax, nif, fiscal, { createError: input => Object.assign(new Error(input.statusMessage), input) })
const { isNorma43, parseNorma43 } = await import('../server/utils/bank-parse.ts')
const { expensePayState } = await import('../server/utils/expense-status.ts')
const { formatNumber, numberFamily, sequenceOf } = await import('../server/utils/numbering.ts')
const { salesPaymentSchema } = await import('../server/utils/sales-payments.ts')

const { round2, pctOf, computeTotals } = tax
const box = (boxes, n) => boxes.find(b => b.box === n)?.value

// ─── Redondeo ────────────────────────────────────────────────────────────────

test('round2: los restos de coma flotante son cero, y nunca −0', () => {
  assert.equal(round2(0.1 + 0.2 - 0.3), 0)
  assert.ok(Object.is(round2(-1e-12), 0))
  assert.ok(Object.is(round2(-0.001), 0))
  assert.equal(round2(1.005), 1.01)
  assert.equal(round2(-1.005), -1.01)
  assert.equal(round2(-1234.565), -1234.57)
})

test('pctOf y totales de una factura con IVA y retención', () => {
  assert.equal(pctOf(100, 21), 21)
  assert.equal(pctOf(1e-9, 21), 0)
  const t = computeTotals([{ quantity: 3, unitPrice: 33.33, discountPct: 0, vatRate: 21, surchargeRate: 0, irpfApplies: true }], 15)
  assert.deepEqual([t.taxBase, t.vatTotal, t.irpfTotal, t.total], [99.99, 21, 15, 105.99])
})

// ─── NIF e IBAN ──────────────────────────────────────────────────────────────

test('NIF K, L y M, y NIF-IVA español', () => {
  const letters = 'TRWAGMYFPDXBNJZSQVHLCKE'
  for (const kind of ['K', 'L', 'M']) {
    const good = `${kind}1234567${letters[1234567 % 23]}`
    assert.equal(nif.validateNif(good).valid, true, good)
    assert.equal(nif.validateNif(`${kind}1234567${letters[(1234567 + 1) % 23]}`).valid, false)
    assert.ok([...taxIdsInText(`NIF ${good}`)].includes(good))
  }
  assert.equal(nif.normalizeNif('ES-12345678Z'), '12345678Z')
  assert.equal(nif.validateNif('ES12345678Z').valid, true)
  assert.equal(nif.validateNif('12345678A').valid, false)
})

test('IBAN: dígitos de control y longitud del país', () => {
  assert.ok(validIban('ES91 2100 0418 4502 0005 1332'))
  assert.ok(!validIban('ES92 2100 0418 4502 0005 1332'))
  assert.ok(!validIban('ES9121000418450200051'))
})

// ─── Plazos y regímenes ──────────────────────────────────────────────────────

test('el 390 vence el 30 de enero y los resúmenes de retenciones, el 31', () => {
  const list = fiscal.deadlinesForYear(2025, 'autonomo')
  const of = model => list.find(d => d.models.includes(model))
  // 30 de enero de 2025 es jueves; el 31, viernes
  assert.equal(of('390').end, '2025-01-30')
  assert.equal(of('190').end, '2025-01-31')
  assert.equal(of('180').end, '2025-01-31')
  assert.ok(!of('390').models.includes('190'))
})

test('exentos y recargo de equivalencia no presentan IVA', () => {
  assert.equal(fiscal.filesVat({ vatRegime: 'exento' }), false)
  assert.equal(fiscal.filesVat({ vatRegime: 'recargo_equivalencia' }), false)
  assert.equal(fiscal.filesVat({ vatRegime: 'general' }), true)
})

// ─── 303 y 390 ───────────────────────────────────────────────────────────────

const row = over => ({ taxBase: 0, vatTotal: 0, vatDeductiblePct: 100, isInvestment: false, reverseCharge: false, eu: false, lines: [], ...over })

test('la inversión del sujeto pasivo suma en lo devengado y resta en lo deducible', () => {
  const full = inputVat([row({ taxBase: 1000, reverseCharge: true, eu: true, lines: [{ base: 1000, vatRate: 0, vatAmount: 0 }] })])
  assert.deepEqual(full.selfEu, { base: 1000, vat: 1000 * SELF_VAT_RATE / 100 })
  assert.deepEqual(full.euCurrent, { base: 1000, vat: 210 })
  assert.equal(full.accrued - full.deductible, 0)

  // Con derecho a deducir solo la mitad, la otra mitad se ingresa
  const half = inputVat([row({ taxBase: 1000, reverseCharge: true, vatDeductiblePct: 50, lines: [{ base: 1000, vatRate: 21, vatAmount: 0 }] })])
  assert.deepEqual(half.selfOther, { base: 1000, vat: 210 })
  assert.equal(half.deductible, 105)
})

test('IVA soportado: inversión aparte y sin la base de las líneas exentas', () => {
  const v = inputVat([
    row({ taxBase: 150, vatTotal: 21, lines: [{ base: 100, vatRate: 21, vatAmount: 21 }, { base: 50, vatRate: 0, vatAmount: 0 }] }),
    row({ taxBase: 2000, vatTotal: 420, isInvestment: true, lines: [{ base: 2000, vatRate: 21, vatAmount: 420 }] }),
  ])
  assert.deepEqual(v.current, { base: 100, vat: 21 })
  assert.deepEqual(v.invest, { base: 2000, vat: 420 })
  assert.equal(v.accrued, 0)
  assert.equal(v.deductible, 441)
})

test('proveedor de la UE: manda el NIF-IVA', () => {
  assert.equal(isEuSupplier({ nif: 'IE6388047V', country: 'ES' }), true)
  assert.equal(isEuSupplier({ nif: '12345678Z', country: 'FR' }), false)
  assert.equal(isEuSupplier({ nif: null, country: 'DE' }), true)
  assert.equal(isEuSupplier({ nif: null, country: 'US' }), false)
})

test('las rectificativas van en las casillas 14 y 15, no restan en las de cada tipo', () => {
  const none = { selfEu: { base: 0, vat: 0 }, selfOther: { base: 0, vat: 0 } }
  const boxes = accruedVatBoxes(
    [{ rate: 21, surchargeRate: 5.2, base: 1000, vat: 210, surcharge: 52 }, { rate: 10, surchargeRate: 0, base: 100, vat: 10, surcharge: 0 }],
    [{ rate: 21, surchargeRate: 5.2, base: -200, vat: -42, surcharge: -10.4 }],
    { ...none, selfEu: { base: 500, vat: 105 } },
  )
  assert.deepEqual([box(boxes, '07'), box(boxes, '09')], [1000, 210])
  assert.deepEqual([box(boxes, '04'), box(boxes, '06')], [100, 10])
  assert.deepEqual([box(boxes, '10'), box(boxes, '11')], [500, 105])
  assert.deepEqual([box(boxes, '14'), box(boxes, '15')], [-200, -42])
  assert.deepEqual([box(boxes, '22'), box(boxes, '24')], [1000, 52])
  assert.deepEqual([box(boxes, '25'), box(boxes, '26')], [-200, -10.4])
  assert.equal(box(boxes, '01'), undefined)
})

// ─── 130 ─────────────────────────────────────────────────────────────────────

test('gastos de difícil justificación: 5 %, tope de 2.000 € y 7 % solo en 2023', () => {
  assert.equal(hardExpenses(10000, 2025), 500)
  assert.equal(hardExpenses(10000, 2023), 700)
  assert.equal(hardExpenses(90000, 2025), 2000)
  assert.equal(hardExpenses(-500, 2025), 0)
})

test('130: acumulado, con lo ya pagado en los trimestres anteriores', () => {
  const [q1, q2] = model130Quarters([
    { income: 10000, expenses: 2000, withheld: 0 },
    { income: 20000, expenses: 5000, withheld: 500 },
  ], { year: 2025, simplified: true })
  // (10.000 − 2.000) × 95 % × 20 %
  assert.equal(q1.result, 1520)
  assert.deepEqual([q2.hardExpenses, q2.expenses, q2.twenty, q2.paidBefore], [750, 5750, 2850, 1520])
  assert.equal(q2.result, 830)
})

test('130: lo presentado manda sobre lo calculado y un trimestre negativo no se paga', () => {
  const quarters = [{ income: 10000, expenses: 0, withheld: 0 }, { income: 10000, expenses: 6000, withheld: 0 }]
  const [, q2] = model130Quarters(quarters, { year: 2025, simplified: false, filed: [1800, null] })
  assert.equal(q2.paidBefore, 1800)
  assert.equal(q2.previous, -1000)
  assert.equal(q2.result, 0)
  const [, calculated] = model130Quarters(quarters, { year: 2025, simplified: false })
  assert.equal(calculated.paidBefore, 2000)
})

// ─── Cobros, pagos y numeración ──────────────────────────────────────────────

test('estado de pago de gastos y de abonos en negativo', () => {
  assert.equal(expensePayState(121, 0), 'pending')
  assert.equal(expensePayState(121, 60), 'partial')
  assert.equal(expensePayState(121, 121), 'paid')
  assert.equal(expensePayState(121, 120.5), 'partial')
  assert.equal(expensePayState(121, 120.5, 1), 'paid')
  assert.equal(expensePayState(-121, -121), 'paid')
  assert.equal(expensePayState(-121, -21), 'partial')
})

test('un cobro puede ser negativo (devolución), pero no cero', () => {
  assert.equal(salesPaymentSchema.safeParse({ amount: -50 }).success, true)
  assert.equal(salesPaymentSchema.safeParse({ amount: 50 }).success, true)
  assert.equal(salesPaymentSchema.safeParse({ amount: 0 }).success, false)
})

test('numeración: formato, secuencia y tipos que la comparten', () => {
  const series = { prefix: 'F', padding: 4, yearlyReset: true }
  assert.equal(formatNumber(series, 2026, 7), 'F2026-0007')
  assert.equal(sequenceOf(series, 2026, 'f2026-0050'), 50)
  assert.equal(sequenceOf(series, 2025, 'F2026-0050'), null)
  assert.equal(sequenceOf({ prefix: 'A', yearlyReset: false }, 2026, 'A0012'), 12)
  assert.deepEqual(numberFamily('rectifying'), numberFamily('invoice'))
  assert.deepEqual(numberFamily('quote'), ['quote'])
})

// ─── Norma 43 ────────────────────────────────────────────────────────────────

// Registros inventados con las posiciones del cuaderno 43
const cents = n => String(Math.round(Math.abs(n) * 100)).padStart(14, '0')
const header = (account, holder) => `11${account}${'260101260131'}2${cents(0)}9783${holder}`.padEnd(80)
const move = (date, amount, text) => `22${' '.repeat(4)}0001${date}${date}02${'000'}${amount < 0 ? 1 : 2}${cents(amount)}${'0'.repeat(10)}${'0'.repeat(12)}${text}`.padEnd(80)
const footer = (account, balance) => `33${account}${'0'.repeat(38)}${balance < 0 ? 1 : 2}${cents(balance)}978`.padEnd(80)
const A = '999900010000000001'
const B = '999900010000000002'

test('Norma 43 con varias cuentas: un extracto por cuenta, con su saldo', () => {
  const text = [
    header(A, 'EMPRESA INVENTADA'), move('260110', -25.5, 'COMISION'), footer(A, 100),
    header(B, 'EMPRESA INVENTADA'), move('260112', 300, 'COBRO'), move('260113', -10, 'RECIBO'), footer(B, -50.25),
    '88'.padEnd(80, '9'),
  ].join('\r\n')
  assert.ok(isNorma43(text))
  const [a, b, ...rest] = parseNorma43(text)
  assert.equal(rest.length, 0)
  assert.notEqual(a.iban, b.iban)
  assert.ok(validIban(a.iban) && validIban(b.iban))
  assert.deepEqual(a.rows.map(r => r.amount), [-25.5])
  assert.deepEqual(b.rows.map(r => r.amount), [300, -10])
  assert.deepEqual([a.closingBalance, b.closingBalance], [100, -50.25])
})

test('Norma 43: los bloques de la misma cuenta se juntan con el saldo más reciente', () => {
  const parsed = parseNorma43([
    header(A, 'X'), move('260210', 5, 'FEBRERO'), footer(A, 205),
    header(A, 'X'), move('260110', 7, 'ENERO'), footer(A, 200),
  ].join('\n'))
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].rows.length, 2)
  assert.equal(parsed[0].closingBalance, 205)
})
