/**
 * Prueba de la API entera con el servidor compilado y un MySQL local: sesiones, barreras de seguridad, plazos de
 * Hacienda y copia y restauración. Crea su propia base de datos y su carpeta de archivos, y las borra al acabar.
 *
 *   npm run build && node scripts/api.integration.mjs
 *   NUMIQ_TEST_DB_PORT (3308) y NUMIQ_TEST_SERVER (.output/server/index.mjs) para usar otros
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import mysql from 'mysql2/promise'

const target = { host: '127.0.0.1', port: Number(process.env.NUMIQ_TEST_DB_PORT || 3308), user: 'root', password: '' }
const database = `numiq_test_api_${randomBytes(6).toString('hex')}`
const uploads = mkdtempSync(join(tmpdir(), 'numiq-test-'))
const port = await new Promise((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const p = s.address().port
    s.close(() => ok(p))
  })
})
// Por nombre y no por IP: las llaves de acceso piden un dominio
const base = `http://localhost:${port}`

/** Servidor de correo de mentira: acepta todo y lo guarda. Ningún mensaje sale del equipo */
const inbox = []
const smtp = createServer((socket) => {
  let data = null
  let rest = ''
  const say = line => socket.write(`${line}\r\n`)
  say('220 prueba')
  socket.on('error', () => {})
  socket.on('data', (chunk) => {
    rest += chunk.toString('latin1')
    for (let i; (i = rest.indexOf('\r\n')) >= 0;) {
      const line = rest.slice(0, i)
      rest = rest.slice(i + 2)
      if (data) {
        if (line !== '.') data.push(line)
        else {
          inbox.push(data.join('\r\n'))
          data = null
          say('250 ok')
        }
      }
      else if (/^EHLO/i.test(line)) socket.write('250-prueba\r\n250 AUTH PLAIN LOGIN\r\n')
      else if (/^AUTH/i.test(line)) say('235 ok')
      else if (/^DATA/i.test(line)) {
        data = []
        say('354 sigue')
      }
      else if (/^QUIT/i.test(line)) socket.end('221 adios\r\n')
      else say('250 ok')
    }
  })
})
await new Promise(ok => smtp.listen(0, '127.0.0.1', ok))
const PASSWORD = 'clave-de-prueba-larga-1'

const admin = await mysql.createConnection(target)
await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
let log = ''
const server = spawn(process.execPath, [resolve(process.env.NUMIQ_TEST_SERVER || '.output/server/index.mjs')], {
  // En una carpeta sin .env: nada de la configuración real (ni el correo) entra en la prueba
  cwd: uploads,
  env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, NODE_ENV: 'production',
    PORT: String(port), HOST: '127.0.0.1', NITRO_PORT: String(port), NITRO_HOST: '127.0.0.1',
    NUXT_DATABASE_HOST: target.host, NUXT_DATABASE_PORT: String(target.port), NUXT_DATABASE_USER: target.user, NUXT_DATABASE_PASSWORD: target.password, NUXT_DATABASE_NAME: database,
    NUXT_SESSION_PASSWORD: randomBytes(32).toString('hex'), NUXT_SESSION_COOKIE_SECURE: 'false', NUXT_UPLOADS_DIR: join(uploads, 'uploads'),
    NUMIQ_MIGRATIONS_DIR: resolve('server/db/migrations'), NUXT_SERVER_ADMINS: 'titular@prueba.test', NUXT_PUSH_DEADLINES_DISABLED: 'true', NUXT_REMINDERS_DISABLED: 'true',
    NUXT_MAIL_SMTP_HOST: '127.0.0.1', NUXT_MAIL_SMTP_PORT: String(smtp.address().port), NUXT_MAIL_USER: 'numiq@correo-prueba.es', NUXT_MAIL_PASSWORD: 'inventada', NUXT_MAIL_ONLY_TO: '@correo-prueba.es',
  },
})
server.stdout.on('data', d => (log += d))
server.stderr.on('data', d => (log += d))

/** Navegador de mentira: guarda su cookie */
class Client {
  cookie = ''
  async raw(path, { method = 'GET', body, headers = {}, form } = {}) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    })
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0]
    return res
  }

  async api(path, o) {
    const res = await this.raw(path, o)
    const text = await res.text()
    assert.ok(res.ok, `${o?.method ?? 'GET'} ${path} → ${res.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }

  login(password = PASSWORD) {
    return this.raw('/api/auth/login', { method: 'POST', body: { email: 'titular@prueba.test', password } })
  }
}

const ok = text => console.log(`OK: ${text}`)
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

try {
  for (let i = 0; ; i++) {
    const up = await fetch(`${base}/api/health`).then(r => r.ok, () => false)
    if (up) break
    assert.ok(i < 120 && server.exitCode === null, `El servidor no arranca:\n${log}`)
    await new Promise(r => setTimeout(r, 250))
  }
  ok('arranca, migra y /api/health responde')

  // ─── Cabeceras y barreras ───
  const page = await fetch(`${base}/login`)
  const html = await page.text()
  const csp = page.headers.get('content-security-policy') ?? ''
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval' 'sha256-/)
  assert.equal(page.headers.get('x-powered-by'), null)
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN')
  assert.ok(/<script/.test(html))
  assert.equal((await fetch(`${base}/pdfjs/cmaps/UniJIS-UTF16-H.bcmap`)).status, 200)
  assert.equal(page.headers.get('cache-control'), 'no-cache')
  ok('cabeceras de seguridad y tablas del visor de PDF')

  // Si no fuera la misma compilación, el aviso «Nueva versión» no se iría nunca
  const version = await fetch(`${base}/api/version`)
  assert.equal(version.headers.get('cache-control'), 'no-store')
  assert.equal((await version.json()).id, /buildId:"([^"]+)"/.exec(html)?.[1])
  ok('la versión que anuncia el servidor es la de la página')

  const me = new Client()
  const weak = await me.raw('/api/auth/register', { method: 'POST', body: { name: 'Titular', email: 'titular@prueba.test', password: 'password123' } })
  assert.equal(weak.status, 400)
  await me.api('/api/auth/register', { method: 'POST', body: { name: 'Titular', email: 'titular@prueba.test', password: PASSWORD } })
  const foreign = await me.raw('/api/me', { method: 'PATCH', body: { name: 'Otra web' }, headers: { 'origin': 'https://malo.example', 'sec-fetch-site': 'cross-site' } })
  assert.equal(foreign.status, 403)
  assert.equal((await me.raw('/api/me', { method: 'PATCH', body: { name: 'Titular' }, headers: { 'origin': base, 'sec-fetch-site': 'same-origin' } })).status, 200)
  assert.equal((await me.raw('/api/auth/login', { method: 'POST', body: { email: 'a@b.test', password: 'x'.repeat(300_000) } })).status, 413)
  assert.equal((await new Client().raw('/api/me')).status, 401)
  ok('contraseñas fáciles, peticiones de otras webs y envíos enormes se rechazan')

  // ─── Sociedad y modelo 202 ───
  const { id: companyId } = await me.api('/api/companies', { method: 'POST', body: { kind: 'sociedad', legalName: 'Prueba Sociedades SL', nif: 'B12345674', activityStartDate: '2020-01-01', taxRegime: 'sociedades', vatRegime: 'general', defaultIrpfRate: 0, defaultVatRate: 21 } })
  // La empresa ya usaba NUMIQ: los plazos pasados cuentan
  const conn = await mysql.createConnection({ ...target, database })
  await conn.query('UPDATE companies SET created_at = \'2024-01-01 00:00:00\'')
  const now = new Date()
  const year = now.getFullYear()
  const calendar = async y => (await me.api(`/api/calendar?from=${y}-01-01&to=${y}-12-31&layers=tax`)).items
  // Los pagos fraccionados de Sociedades: 1P, 2P y 3P
  const payments = async () => (await Promise.all([calendar(year), calendar(year + 1)])).flat().filter(i => /[1-3]P \d{4}/.test(i.id))
  const today = iso(now)

  let list = await payments()
  assert.ok(list.length >= 4, JSON.stringify(list.map(i => i.id)))
  assert.ok(list.every(i => i.color !== 'red' && i.status !== 'overdue'), 'sin cuota indicada no se sabe si toca: nada en rojo')
  ok('202 sin cuota: ningún plazo en rojo')

  // Modo de IA: sin clave no hay nada que elegir, y nunca se guarda un modo que no existe
  assert.deepEqual([(await me.api('/api/ai/status')).configured, (await me.api('/api/ai/status')).mode], [false, null])
  assert.equal((await me.raw('/api/ai/mode', { method: 'PUT', body: { mode: 'equilibrado' } })).status, 400)
  assert.equal((await me.raw('/api/ai/mode', { method: 'PUT', body: { mode: 'gratis' } })).status, 400)
  const modes = await me.api('/api/ai/modes')
  assert.deepEqual([modes.actual, modes.estimates.map(e => e.usd)], [null, [null, null, null, null]])
  ok('modo de IA: solo lo elige quien tiene clave')

  const corporate = { size: 'auto', newEntity: false, patrimonial: false, method: 'cuota', lastQuota: null, pendingLosses: 0 }
  const quotas = v => ({ [year - 2]: v, [year - 1]: v, [year]: v })
  await me.api('/api/taxes/corporate', { method: 'PUT', body: { ...corporate, quotas: quotas(0) } })
  list = await payments()
  assert.ok(list.every(i => i.status === 'none'), 'con cuota 0 no hay nada que presentar')
  ok('202 con cuota 0: nada que presentar')

  await me.api('/api/taxes/corporate', { method: 'PUT', body: { ...corporate, quotas: quotas(1000) } })
  list = await payments()
  for (const i of list) {
    const end = i.endDate ?? i.date
    if (i.type === 'window') assert.notEqual(i.color, 'red', `${i.id}: la franja del plazo abierto no va en rojo`)
    else if (end > today) assert.ok(i.status === 'pending' && i.color !== 'red', `${i.id} por llegar: ${i.status} ${i.color}`)
    else if (end < today) assert.ok(i.status === 'overdue' && i.color === 'red', `${i.id} pasado sin marcar: ${i.status} ${i.color}`)
  }
  const late = list.find(i => i.status === 'overdue' && i.filing)
  if (late) {
    const { ids, models } = await me.api('/api/taxes/filings/mark', { method: 'POST', body: late.filing })
    assert.deepEqual(models, ['202'])
    const after = (await payments()).find(i => i.id === late.id)
    assert.ok(after.status === 'done' && after.color !== 'red' && !after.filing)
    assert.equal((await me.api('/api/taxes/filings/mark', { method: 'POST', body: late.filing })).ids.length, 0, 'marcar dos veces no duplica')
    await me.api(`/api/taxes/filings/${ids[0]}`, { method: 'DELETE' })
    assert.equal((await payments()).find(i => i.id === late.id).status, 'overdue')
  }
  assert.equal((await me.raw('/api/taxes/filings/mark', { method: 'POST', body: { year, period: '1T', models: ['202'] } })).status, 400)
  ok('202 con cuota: solo en rojo lo pasado sin marcar, y se marca y se deshace')

  for (const path of ['/api/dashboard', `/api/taxes?year=${year}`, '/api/me']) await me.api(path)
  ok('Inicio e Impuestos cargan')

  // ─── Facturas, cobros, banco y gastos ───
  const q = Math.floor(now.getMonth() / 3) + 1
  const vat303 = async () => (await me.api(`/api/taxes?year=${year}`)).quarters[q - 1].models['303']
  const { id: contactId } = await me.api('/api/contacts', { method: 'POST', body: { isClient: true, isSupplier: true, name: 'Cliente Inventado SL', nif: 'B99999997', nifType: 'other' } })
  const line = (base, quantity = 1) => ({ description: 'Trabajo', quantity, unitPrice: base, vatRate: 21 })
  const invoice = (base, extra = {}) => me.api('/api/sales', { method: 'POST', body: { kind: 'invoice', contactId, issueDate: today, lines: [line(base)], issue: true, ...extra } })
  const sale = id => me.api(`/api/sales/${id}`)
  const pay = (id, body) => me.raw(`/api/sales/${id}/payments`, { method: 'POST', body: { date: today, ...body } })

  const issued = await Promise.all([1000, 500, 200, 300, 400].map(b => invoice(b)))
  const numbers = issued.map(i => Number(/(\d+)$/.exec(i.number)[1])).sort((x, y) => x - y)
  assert.deepEqual(numbers, [0, 1, 2, 3, 4].map(i => numbers[0] + i), 'cinco a la vez: números seguidos y sin repetir')
  ok('facturas emitidas a la vez: numeración correlativa')

  const [big, second, third] = issued
  assert.equal((await pay(big.id, { amount: 1210.5 })).status, 400)
  assert.equal((await pay(big.id, { amount: 500 })).status, 200)
  assert.deepEqual([(await sale(big.id)).status, (await sale(big.id)).paidTotal], ['partial', 500])
  assert.equal((await pay(big.id, {})).status, 200)
  assert.deepEqual([(await sale(big.id)).status, (await sale(big.id)).paidTotal], ['paid', 1210])
  const credit = await invoice(0, { kind: 'rectifying', rectifiesId: second.id, rectificationCode: 'R1', rectificationReason: 'Devolución', lines: [line(100, -1)] })
  assert.equal((await sale(credit.id)).total, -121)
  assert.equal((await pay(credit.id, { amount: 200 })).status, 400)
  assert.equal((await pay(credit.id, { amount: 121 })).status, 200)
  assert.deepEqual([(await sale(credit.id)).status, (await sale(credit.id)).paidTotal], ['paid', -121], 'la devolución salda la rectificativa')
  assert.equal((await vat303()).accrued, 21 * 23, 'la rectificativa resta IVA repercutido')
  ok('cobros parciales y totales, y devolución de una rectificativa')

  // Extracto Norma 43 con posiciones reales y datos inventados
  const cents = n => String(Math.round(Math.abs(n) * 100)).padStart(14, '0')
  const day = today.slice(2).replaceAll('-', '')
  const account = '999900010000000001'
  const move = (amount, text) => `22${' '.repeat(4)}0001${day}${day}02000${amount < 0 ? 1 : 2}${cents(amount)}${'0'.repeat(22)}${text}`.padEnd(80)
  const statement = [`11${account}${day}${day}2${cents(0)}9783EMPRESA`.padEnd(80), move(605, 'TRANSFERENCIA UNO'), move(-60.5, 'RECIBO DOS'), `33${account}${'0'.repeat(38)}2${cents(544.5)}978`.padEnd(80), '88'.padEnd(80, '9')].join('\r\n')
  const upload = () => {
    const form = new FormData()
    form.append('file', new Blob([statement]), 'extracto.n43')
    return me.api('/api/bank/import', { method: 'POST', form })
  }
  assert.equal((await upload()).imported, 2)
  assert.equal((await upload()).imported, 0, 'el mismo extracto no se duplica')
  const moves = async () => (await me.api('/api/bank?status=all')).items
  const txOf = async amount => (await moves()).find(t => t.amount === amount)
  const deposit = await txOf(605)
  const match = (id, body) => me.raw(`/api/bank/transactions/${id}/match`, { method: 'POST', body })
  assert.equal((await match(deposit.id, { kind: 'invoice', id: second.id })).status, 200)
  assert.equal((await sale(second.id)).status, 'paid')
  assert.ok((await match(deposit.id, { kind: 'invoice', id: 999999 })).status >= 400)
  assert.deepEqual([(await sale(second.id)).status, (await txOf(605)).status], ['paid', 'matched'], 'un cambio fallido conserva lo que había')
  await me.api(`/api/bank/transactions/${deposit.id}/unmatch`, { method: 'POST' })
  assert.deepEqual([(await sale(second.id)).paidTotal, (await txOf(605)).status], [0, 'pending'])
  // Dos a la vez sobre el mismo movimiento: solo se cobra una factura
  await Promise.all([second, third].map(d => match(deposit.id, { kind: 'invoice', id: d.id })))
  const paidNow = (await Promise.all([second, third].map(d => sale(d.id)))).reduce((t, d) => t + d.paidTotal, 0)
  assert.ok(paidNow <= 605, `un ingreso de 605 no puede cobrar ${paidNow}`)
  ok('banco: importar sin duplicar, conciliar, cambiar y deshacer')

  const expense = (base, extra = {}) => ({ issueDate: today, supplierId: contactId, number: 'G-1', taxLines: [{ base, vatRate: 21, vatAmount: base * 0.21 }], ...extra })
  const { id: expenseId } = await me.api('/api/expenses', { method: 'POST', body: expense(100, { paid: true }) })
  const paidOf = async () => Number((await conn.query('SELECT COALESCE(SUM(amount), 0) AS t FROM payments WHERE expense_id = ?', [expenseId]))[0][0].t)
  assert.equal(await paidOf(), 121)
  await me.api(`/api/expenses/${expenseId}`, { method: 'PATCH', body: expense(50, { paid: true }) })
  assert.deepEqual([await paidOf(), (await me.api(`/api/expenses/${expenseId}`)).status], [60.5, 'paid'], 'al corregir el total, el pago va con él')
  await me.api(`/api/expenses/${expenseId}`, { method: 'PATCH', body: expense(50) })
  assert.deepEqual([await paidOf(), (await me.api(`/api/expenses/${expenseId}`)).status], [0, 'pending'])
  const charge = await txOf(-60.5)
  assert.equal((await match(charge.id, { kind: 'expense', id: expenseId })).status, 200)
  assert.equal((await me.api(`/api/expenses/${expenseId}`)).status, 'paid')
  assert.equal(await paidOf(), 60.5)
  const vat = await vat303()
  assert.deepEqual([vat.deductible, vat.result], [10.5, 21 * 23 - 10.5])
  // Comercio minorista: el recargo del proveedor se conserva y suma en el total
  const retail = await me.api('/api/expenses', { method: 'POST', body: expense(100, { number: 'G-2', taxLines: [{ base: 100, vatRate: 21, vatAmount: 21, surchargeRate: 5.2 }] }) })
  assert.equal((await me.api(`/api/expenses/${retail.id}`)).total, 126.2)
  ok('gastos: pagos al editar, conciliar y recargo de equivalencia')

  for (const path of [`/api/reports/summary?year=${year}`, `/api/taxes?year=${year}`, '/api/dashboard']) await me.api(path)
  for (const model of ['303', '111', '115', '202', '390', '200']) {
    const annual = ['390', '200'].includes(model)
    const draft = await me.raw(`/api/taxes/draft?model=${model}&year=${year}${annual ? '' : `&quarter=${model === '202' ? 3 : q}`}`)
    assert.ok(draft.status < 500, `borrador ${model}: ${draft.status}`)
  }
  ok('informes y borradores de los modelos con datos')

  // ─── Documentos: PDF, Excel, correo y copias ───
  const file = async (path) => {
    const res = await me.raw(path)
    const data = Buffer.from(await res.arrayBuffer())
    assert.equal(res.status, 200, `${path}: ${res.status} ${data.subarray(0, 200)}`)
    return data
  }
  const { PDFDocument } = await import('pdf-lib')
  const pages = async data => (await PDFDocument.load(data)).getPageCount()
  const magic = data => data.subarray(0, 4).toString('latin1')
  assert.equal(await pages(await file(`/api/sales/${big.id}/pdf`)), 1)
  assert.ok(await pages(await file(`/api/reports/export?year=${year}&format=pdf`)) >= 1)
  assert.equal(magic(await file(`/api/reports/export?year=${year}&format=xlsx`)), 'PK\x03\x04')
  assert.match((await file(`/api/reports/export?year=${year}&format=csv`)).toString(), /Cliente Inventado SL/)
  ok('PDF de factura e informe, Excel y CSV')

  const send = () => me.raw(`/api/sales/${big.id}/send`, { method: 'POST', body: { to: 'cliente@correo-prueba.es', subject: 'Factura ñ €', message: 'Hola,\nva la factura.' } })
  assert.ok((await send()).status >= 400, 'sin confirmar el email no se escribe a terceros')
  assert.equal(inbox.length, 0)
  await conn.query('UPDATE users SET email_verified_at = NOW()')
  const sent = await send()
  assert.equal(sent.status, 200, await sent.text())
  assert.equal(inbox.length, 1)
  assert.match(inbox[0], /^To: cliente@correo-prueba\.es/m)
  const attached = /Content-Type: application\/pdf[\s\S]*?\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(inbox[0])
  assert.equal(await pages(Buffer.from(attached[1], 'base64')), 1, 'el PDF llega entero')
  ok('correo con la factura adjunta, solo con el email confirmado')

  const { unzipSync: unzip } = await import('fflate')
  const names = Object.keys(unzip(await file('/api/backup/download')))
  assert.ok(names.some(n => n.endsWith('.xlsx')) && names.some(n => n.endsWith('.json')) && names.some(n => n.endsWith('.pdf')), names.join(', '))
  const pack = await me.api('/api/advisor/packs', { method: 'POST', body: { period: { year, quarter: q } } })
  assert.ok(pack.available)
  ok('copia de la empresa y paquete para la gestoría')

  // ─── Llaves de acceso, con un autenticador de mentira ───
  const cbor = (v) => {
    const head = (type, n) => n < 24 ? Buffer.from([type << 5 | n]) : n < 256 ? Buffer.from([type << 5 | 24, n]) : Buffer.from([type << 5 | 25, n >> 8, n & 255])
    if (typeof v === 'number') return v < 0 ? head(1, -1 - v) : head(0, v)
    if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
    if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v])
    return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])])
  }
  const sha = data => createHash('sha256').update(data).digest()
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = keys.publicKey.export({ format: 'jwk' })
  const keyId = randomBytes(16)
  const authData = (flags, counter, extra = Buffer.alloc(0)) => {
    const n = Buffer.alloc(4)
    n.writeUInt32BE(counter)
    return Buffer.concat([sha('localhost'), Buffer.from([flags]), n, extra])
  }
  const clientData = (type, challenge, origin = base) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
  const b64 = data => data.toString('base64url')
  const credential = response => ({ id: b64(keyId), rawId: b64(keyId), type: 'public-key', authenticatorAttachment: 'cross-platform', clientExtensionResults: {}, response })

  const user = { userName: 'titular@prueba.test' }
  const { creationOptions, attemptId } = await me.api('/api/passkeys/register', { method: 'POST', body: { user, verify: false } })
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]))
  const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, keyId.length]), keyId, cose])
  await me.api('/api/passkeys/register', { method: 'POST', body: { user, attemptId, verify: true, response: credential({
    clientDataJSON: b64(clientData('webauthn.create', creationOptions.challenge)),
    attestationObject: b64(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData(0x45, 0, attested)]]))),
    transports: ['usb'],
  }) } })
  const enter = async (who, counter, origin) => {
    const { requestOptions, attemptId } = await who.api('/api/passkeys/authenticate', { method: 'POST', body: { verify: false } })
    const data = authData(0x05, counter)
    const client = clientData('webauthn.get', requestOptions.challenge, origin)
    const body = { verify: true, attemptId, response: credential({ authenticatorData: b64(data), clientDataJSON: b64(client), signature: b64(sign('sha256', Buffer.concat([data, sha(client)]), keys.privateKey)) }) }
    return [await who.raw('/api/passkeys/authenticate', { method: 'POST', body }), () => who.raw('/api/passkeys/authenticate', { method: 'POST', body })]
  }
  const phone = new Client()
  const [bad] = await enter(phone, 1, 'https://malo.example')
  assert.ok(bad.status >= 400 && (await phone.raw('/api/me')).status === 401, 'una firma de otra web no vale')
  const [good1, again] = await enter(phone, 2)
  assert.equal(good1.status, 200, await good1.text())
  assert.equal((await phone.raw('/api/me')).status, 200)
  assert.ok((await again()).status >= 400, 'la misma firma no sirve dos veces')
  ok('llave de acceso: crear, entrar, y ni otra web ni repetir la firma valen')

  // ─── Sesiones ───
  const other = new Client()
  assert.equal((await other.login()).status, 200)
  assert.equal((await other.raw('/api/me')).status, 200)
  await new Promise(r => setTimeout(r, 20))
  await me.api('/api/me/sessions', { method: 'DELETE' })
  assert.equal((await other.raw('/api/me')).status, 401)
  assert.equal((await me.raw('/api/me')).status, 200)
  assert.equal((await other.login()).status, 200)
  await new Promise(r => setTimeout(r, 20))
  await me.api('/api/me', { method: 'PATCH', body: { currentPassword: PASSWORD, newPassword: `${PASSWORD}-nueva` } })
  assert.equal((await other.raw('/api/lock', { method: 'POST', body: {} })).status, 401)
  assert.equal((await other.raw('/api/me')).status, 401)
  assert.equal((await me.raw('/api/me')).status, 200)
  assert.equal((await new Client().login()).status, 401)
  ok('cerrar las demás sesiones y cambiar la contraseña echan a los otros dispositivos')

  // ─── Copia y restauración ───
  await conn.query('UPDATE users SET email_verified_at = NOW()')
  await conn.query('UPDATE companies SET trade_name = ? WHERE id = ?', ['Comillas \' " ` ; -- \\ y ñ €', companyId])
  const [[stamp]] = await conn.query('SELECT CAST(created_at AS CHAR) AS at FROM companies')
  const clone = Buffer.from(await (await me.raw('/api/backup/clone')).arrayBuffer())
  const restore = async (data) => {
    const form = new FormData()
    form.append('file', new Blob([data]), 'clon.zip')
    return me.raw('/api/backup/restore', { method: 'POST', form })
  }
  await conn.query('UPDATE companies SET trade_name = \'Cambiado\', created_at = NOW()')
  const { unzipSync, zipSync, strFromU8, strToU8 } = await import('fflate')
  const files = unzipSync(clone)
  // Cortada a mitad de una orden y con una que no es de NUMIQ: ninguna toca nada
  const sql = strFromU8(files['database.sql'])
  assert.equal((await restore(zipSync({ ...files, 'database.sql': strToU8(`${sql}\nDROP DATABASE \`${database}\`;`) }))).status, 400)
  const broken = await restore(zipSync({ ...files, 'database.sql': strToU8(sql.replace(/INSERT INTO `users` VALUES\s*\(/, 'INSERT INTO `users` VALUES (NULL, NULL, ')) }))
  assert.equal(broken.status, 400)
  assert.equal((await restore(Buffer.from('no es un zip'))).status, 400)
  const name = async () => (await conn.query('SELECT trade_name AS n, CAST(created_at AS CHAR) AS at FROM companies'))[0][0]
  assert.equal((await name()).n, 'Cambiado', 'una restauración fallida deja todo como estaba')
  assert.equal((await me.raw('/api/me')).status, 200)
  const good = await restore(clone)
  const result = await good.json()
  assert.equal(good.status, 200, JSON.stringify(result))
  assert.equal(result.signedOut, false)
  const back = await name()
  assert.equal(back.n, 'Comillas \' " ` ; -- \\ y ñ €')
  assert.equal(back.at, stamp.at, 'las fechas no se mueven de hora')
  ok('copia y restauración: exactas, y si fallan no se pierde nada')

  await conn.end()
  const errors = log.split('\n').filter(l => /\b(?:TypeError|ReferenceError|Unhandled)\b/.test(l))
  assert.deepEqual(errors, [])
  console.log('Todo correcto')
}
catch (err) {
  console.error(err)
  console.error('─── Registro del servidor ───\n', log.slice(-4000))
  process.exitCode = 1
}
finally {
  server.kill()
  smtp.close()
  await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
  await admin.end()
  rmSync(uploads, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
