import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { strToU8, unzipSync, zipSync } from 'fflate'
import * as XLSX from 'xlsx'
import * as tax from '../shared/utils/tax.ts'
import * as nif from '../shared/utils/nif.ts'
import { shiftDays } from '../shared/utils/recurrence.ts'

/**
 * Entradas hechas para hacer daño: archivos que se despliegan en gigas, textos que atascan una expresión
 * regular y direcciones que apuntan a donde no deben. Tienen que rechazarse o leerse en un momento.
 */

// Nitro resuelve imports TypeScript sin extensión. Hacer lo mismo en estas pruebas de Node.
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) return next(`${specifier}.ts`, context)
    throw error
  }
} })
const createError = ({ statusCode, statusMessage }) => Object.assign(new Error(statusMessage), { statusCode, statusMessage })
Object.assign(globalThis, tax, nif, { shiftDays, createError, spanishProvince: () => null, mailConfig: () => ({ user: 'buzon@gmail.com' }) })
const docRead = await import('../server/utils/doc-read.ts')
Object.assign(globalThis, docRead)
const { columnStats } = await import('../server/utils/contact-import-read.ts')
const { parseIcs } = await import('../server/utils/ics.ts')
const { isPushEndpoint } = await import('../server/utils/push-hosts.ts')
const { companyAlias, legacyTagIds } = await import('../server/utils/inbox.ts')
const { reapproval } = await import('../server/utils/approvals.ts')
const { reportCsv } = await import('../server/utils/reports.ts')

const MB = 1024 * 1024
/** Lo que tarda; una lectura cuadrática de estos tamaños tardaría minutos u horas */
const quick = (fn, ms = 3000) => {
  const start = performance.now()
  const result = fn()
  const took = performance.now() - start
  assert.ok(took < ms, `ha tardado ${Math.round(took)} ms`)
  return result
}

/** El mismo documento con 160 MB de ceros dentro: comprimido no llega a 200 KB */
const bomb = (zip) => {
  const files = unzipSync(new Uint8Array(zip))
  for (let i = 0; i < 4; i++) files[`word/media/relleno${i}.xml`] = new Uint8Array(40 * MB - 1)
  return Buffer.from(zipSync(files))
}

/** ZIP cuyo índice dice que todo ocupa cero */
function declareEmpty(zip) {
  const buf = Buffer.from(zip)
  for (let i = buf.indexOf('PK\x01\x02', 0, 'latin1'); i >= 0; i = buf.indexOf('PK\x01\x02', i + 4, 'latin1')) buf.writeUInt32LE(0, i + 24)
  return buf
}

test('contactos: celdas de megas no atascan el perfil de columnas', () => {
  const rows = Array.from({ length: 50 }, () => ['a'.repeat(MB), '-'.repeat(MB), 'a@'.repeat(MB / 2)])
  quick(() => columnStats({ name: 'Hoja', rows }))
})

test('contactos: el email se sigue reconociendo', () => {
  const cells = ['info@empresa.es', 'Correo: info@empresa.es (tardes)', 'a@@empresa.es', 'sin arroba', '@empresa.es', 'pepe@empresa', 'x@y@empresa.com', 'a@b.c']
  const isEmail = cells.map(v => /[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(v))
  assert.deepEqual(cells.map(v => columnStats({ name: '', rows: [[v]] })[0].email === 1), isEmail)
})

test('Word: XML sin cerrar y con millones de espacios se lee en tiempo lineal', () => {
  assert.equal(quick(() => docRead.documentXmlToText('<'.repeat(4 * MB))).length, 2_000_000)
  quick(() => docRead.documentXmlToText(`<w:t>${' '.repeat(4 * MB)}x`))
  quick(() => docRead.documentXmlToText('&a'.repeat(2 * MB)))
  assert.equal(docRead.documentXmlToText('<w:p><w:t>Hola &amp; adiós</w:t>  </w:p><w:tc>1</w:tc><w:tc>&#x20AC;</w:tc></w:tr>&#xFFFFFFFF;'), 'Hola & adiós\n1 | € |\n&#xFFFFFFFF;')
})

test('Word y Excel que ocupan gigas por dentro: se rechazan sin abrirlos', () => {
  const docx = zipSync({ 'word/document.xml': strToU8('<w:p>Factura</w:p>') })
  assert.equal(docRead.readWordZip(Buffer.from(docx), 'docx').text, 'Factura')
  const tooBig = { statusCode: 413 }
  const big = bomb(docx)
  assert.ok(big.length < MB)
  quick(() => assert.throws(() => docRead.readWordZip(big, 'docx'), tooBig), 200)
  assert.throws(() => docRead.readWordZip(Buffer.from(zipSync(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`word/media/${i}.xml`, strToU8('x')])))), 'docx'), tooBig)

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Nombre', 'NIF'], ['Cliente', 'B12345674']]), 'Hoja')
  const xlsx = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true })
  assert.deepEqual(docRead.readSheets(xlsx, 'xlsx')[0].rows, [['Nombre', 'NIF'], ['Cliente', 'B12345674']])
  const bigSheet = bomb(xlsx)
  quick(() => assert.throws(() => docRead.readSheets(bigSheet, 'xlsx'), tooBig), 200)
  // Tamaño cero en el índice con contenido dentro: no se cuela por debajo de la suma
  assert.throws(() => docRead.readSheets(declareEmpty(xlsx), 'xlsx'), tooBig)
})

test('hojas: ni una celda en la última columna ni una de megas multiplican la memoria', () => {
  const ws = { '!ref': 'A1:XFD100' }
  for (let i = 1; i <= 100; i++) {
    ws[`A${i}`] = { t: 's', v: 'x' }
    ws[`XFD${i}`] = { t: 's', v: 'y' }
  }
  const data = XLSX.write({ SheetNames: ['H'], Sheets: { H: ws } }, { type: 'buffer', bookType: 'xlsx' })
  const [sheet] = quick(() => docRead.readSheets(data, 'xlsx'))
  assert.equal(sheet.rows.length, 100)
  assert.ok(sheet.rows.every(r => r.length <= 500))
  assert.equal(docRead.readSheets(Buffer.from(`a;b\n${'x'.repeat(MB)};2`), 'csv')[0].rows[1][0].length, 32_767)
  assert.equal(docRead.readSheets(Buffer.from('a;b\n'.repeat(25_000)), 'csv')[0].rows.length, 20_000)
})

test('ZIP anidados: comparten el tope y no se abren sin fin', () => {
  const file = strToU8('x'.repeat(1000))
  const inner = zipSync({ 'a.csv': file, 'b.csv': file })
  const outer = Buffer.from(zipSync({ '1.zip': inner, '2.zip': inner, '3.zip': inner }))
  assert.equal(docRead.expandZip(outer).length, 6)
  // Cada uno cabe por separado; juntos, no
  assert.throws(() => docRead.expandZip(outer, '', 0, { files: 100, bytes: 5000 }), { statusCode: 413 })
  assert.throws(() => docRead.expandZip(outer, '', 0, { files: 7, bytes: MB }), { statusCode: 413 })
  let deep = zipSync({ 'fin.csv': file })
  for (let i = 0; i < 6; i++) deep = zipSync({ 'dentro.zip': deep })
  assert.deepEqual(docRead.expandZip(Buffer.from(deep)).map(e => e.path), ['dentro/dentro/dentro.zip'])
})

test('calendario externo: una línea con millones de «;» y comillas no lo bloquea', () => {
  const event = extra => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\n${extra}\r\nDTSTART;TZID="Europe/Madrid";X="a;b":20260105T100000\r\nSUMMARY:Reunión\r\nEND:VEVENT\r\nEND:VCALENDAR`
  for (const bad of [`X${';'.repeat(3 * MB)}:1`, `X${';"'.repeat(2 * MB)}:1`, `X;A="${'"'.repeat(3 * MB)}`]) {
    const events = quick(() => parseIcs(event(bad), '2026-01-01', '2026-01-31'))
    assert.equal(events.length, 1)
    assert.equal(events[0].title, 'Reunión')
  }
})

test('avisos: solo a los servicios de los navegadores', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://db5p.notify.windows.com/w/?token=x', 'https://web.push.apple.com/QX']) assert.ok(isPushEndpoint(ok), ok)
  for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.malo.es/x', 'https://malofcm.googleapis.com.es/', 'https://xfcm.googleapis.com/', 'https://fcm.googleapis.com:8443/x', 'https://a:b@fcm.googleapis.com/x', 'https://malo.es/#fcm.googleapis.com', 'no es una url']) assert.ok(!isPushEndpoint(bad), bad)
})

test('correo de recepción: dos empresas nunca comparten dirección', () => {
  const a = companyAlias({ id: 7, tradeName: 'Acme 1', legalName: '' })
  const b = companyAlias({ id: 17, tradeName: 'Acme', legalName: '' })
  assert.equal(a, 'buzon+acme1.7@gmail.com')
  assert.equal(b, 'buzon+acme.17@gmail.com')
  // Con la dirección de antes (acme17) no se sabía cuál de las dos era
  assert.deepEqual(legacyTagIds('acme17'), [17, 7])
  assert.deepEqual(legacyTagIds('acme7'), [7])
})

test('gastos: cambiar importe o proveedor de uno aprobado vuelve a pedir el visto bueno', () => {
  const before = { approval: 'approved', supplierId: 1, total: 121, taxBase: 100, vatTotal: 21, irpfTotal: 0 }
  assert.deepEqual(reapproval(true, before, { ...before }), {})
  assert.deepEqual(reapproval(true, before, { description: 'otra' }), {})
  assert.equal(reapproval(true, before, { total: 1210 }).approval, 'pending')
  assert.equal(reapproval(true, before, { supplierId: 2 }).approval, 'pending')
  assert.equal(reapproval(true, { ...before, approval: 'rejected' }, {}).approval, 'pending')
  assert.deepEqual(reapproval(false, before, { total: 1210 }), {})
})

test('CSV: un nombre que parece una fórmula se queda en texto', () => {
  const row = { date: '2026-01-05', kind: 'rectifying', number: '-2+3', name: '=HYPERLINK("http://malo.example")', nif: '@SUM(A1)', base: -5, vat: -1.05, surcharge: 0, irpf: 0, total: -6.05, rates: [{ rate: 21, base: -5, vat: -1.05, surcharge: 0, surchargeRate: 0 }] }
  const cells = reportCsv('issued', {}, [row, { ...row, name: 'Ana', number: '-' }], []).split('\r\n').map(l => l.split(';'))
  assert.deepEqual(cells[1].slice(0, 6), ['05/01/2026', "'-2+3", 'Rectificativa', `"'=HYPERLINK(""http://malo.example"")"`, "'@SUM(A1)", '-5,00'])
  assert.deepEqual(cells[2].slice(1, 4), ['-', 'Rectificativa', 'Ana'])
})
