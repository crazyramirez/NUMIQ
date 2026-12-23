import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { fetchPublic, isInternalIp, pickClientIp, plainIp } from '../server/utils/net-guard.ts'
import { contentPolicy, inlineScriptHashes, isSameSite } from '../server/utils/request-guard.ts'
import { cloneStatementTable, sqlStatements, stripLeadingComments } from '../server/utils/sql-script.ts'

test('IP internas: red local, esta máquina, reservadas e IPv4 dentro de IPv6', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', 'no-es-una-ip', '']) {
    assert.equal(isInternalIp(ip), true, ip)
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '93.184.216.34', '2a00:1450:4003:80f::200e', '::ffff:8.8.8.8']) assert.equal(isInternalIp(ip), false, ip)
  assert.equal(plainIp('[::FFFF:7f00:1]'), '127.0.0.1')
})

test('IP del cliente: no se cree lo que escribe quien llama', () => {
  // Conexión directa desde internet: la cabecera es falsa
  assert.equal(pickClientIp('8.8.8.8', '1.2.3.4'), '8.8.8.8')
  // Detrás del proxy local: lo último lo añade el proxy; lo de delante lo puede inventar el cliente
  assert.equal(pickClientIp('127.0.0.1', '1.1.1.1, 8.8.8.8'), '8.8.8.8')
  assert.equal(pickClientIp('::ffff:127.0.0.1', '8.8.8.8'), '8.8.8.8')
  // Socket local (Passenger) y dos proxies de la misma máquina, uno con su IP pública
  assert.equal(pickClientIp(undefined, '9.9.9.9, 8.8.8.8, 93.184.216.34', 0, new Set(['93.184.216.34'])), '8.8.8.8')
  // CDN delante
  assert.equal(pickClientIp('127.0.0.1', '6.6.6.6, 8.8.8.8, 104.16.0.1', 2), '8.8.8.8')
  // Red local, sin cabecera, basura
  assert.equal(pickClientIp('127.0.0.1', '192.168.1.20'), '192.168.1.20')
  assert.equal(pickClientIp('127.0.0.1', undefined), '127.0.0.1')
  assert.equal(pickClientIp('127.0.0.1', '<script>, x'), '127.0.0.1')
})

test('Cambios solo desde la propia app', () => {
  const hosts = ['numiq.ejemplo.es']
  assert.equal(isSameSite({ fetchSite: 'same-origin', origin: 'https://numiq.ejemplo.es', hosts }), true)
  assert.equal(isSameSite({ origin: 'https://numiq.ejemplo.es', hosts }), true)
  assert.equal(isSameSite({ origin: 'https://numiq.ejemplo.es:443', hosts: ['numiq.ejemplo.es:443'] }), true)
  assert.equal(isSameSite({ origin: 'http://127.0.0.1:41234', hosts: ['127.0.0.1:41234'] }), true)
  assert.equal(isSameSite({ hosts }), true, 'sin navegador')
  assert.equal(isSameSite({ fetchSite: 'cross-site', origin: 'https://malo.example', hosts }), false)
  assert.equal(isSameSite({ fetchSite: 'same-site', origin: 'https://otra.ejemplo.es', hosts }), false)
  assert.equal(isSameSite({ fetchSite: 'cross-site', hosts }), false)
  assert.equal(isSameSite({ origin: 'null', hosts }), false)
  assert.equal(isSameSite({ origin: 'https://numiq.ejemplo.es.malo.example', hosts }), false)
})

test('Política de contenido: solo los scripts en línea de la propia página', () => {
  const html = '<html><head><script>alert(1)</script><script type="module" src="/_nuxt/a.js"></script><script type="application/json">{"a":1}</script></head></html>'
  const hashes = inlineScriptHashes(html)
  assert.equal(hashes.length, 1)
  assert.match(hashes[0], /^'sha256-[\w+/]+=*'$/)
  const csp = contentPolicy(html)
  assert.ok(csp.includes(hashes[0]))
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp))
  assert.ok(csp.includes('frame-ancestors \'self\''))
})

test('Descargas de enlaces: nunca a la red interna, ni por nombre ni por redirección', async () => {
  const server = http.createServer((_req, res) => res.end('secreto')).listen(0, '127.0.0.1')
  await new Promise(r => server.once('listening', r))
  const { port } = server.address()
  const o = { maxBytes: 1000, timeoutMs: 3000 }
  try {
    for (const url of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, `http://2130706433:${port}/`, `http://0x7f.1:${port}/`]) {
      await assert.rejects(fetchPublic(url, o), /no es pública/, url)
    }
    await assert.rejects(fetchPublic('file:///etc/passwd', o), /no válida/)
  }
  finally {
    server.close()
  }
})

const split = s => [...sqlStatements(s)].map(stripLeadingComments).filter(Boolean)

test('Copia SQL: se parte bien aunque los textos lleven «;», comillas o comentarios', () => {
  const script = `-- cabecera; con punto y coma
SET NAMES utf8mb4;
INSERT INTO \`a\` VALUES
(1, 'uno; dos'), (2, 'it\\'s; -- no es comentario'), (3, 'doble '' comilla;'), (4, 'barra \\\\'), (5, X'3b');
/* bloque; */
DROP TABLE IF EXISTS \`b;c\`;
`
  const list = split(script)
  assert.equal(list.length, 3, JSON.stringify(list))
  assert.ok(list[1].endsWith('X\'3b\')'))
  assert.equal(split('SELECT 1').length, 1)
  assert.equal(split('-- solo comentario\n').length, 0)
  assert.equal(split('').length, 0)
})

test('Copia SQL: solo se aceptan las órdenes que genera NUMIQ', () => {
  assert.equal(cloneStatementTable('DROP TABLE IF EXISTS `users`'), 'users')
  assert.equal(cloneStatementTable('CREATE TABLE `users` (\n  `id` int'), 'users')
  assert.equal(cloneStatementTable('INSERT INTO `users` VALUES\n(1)'), 'users')
  assert.equal(cloneStatementTable('SET FOREIGN_KEY_CHECKS = 0'), null)
  assert.equal(cloneStatementTable('SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO"'), null)
  for (const bad of ['GRANT ALL ON *.* TO x', 'DROP DATABASE numiq', 'SELECT 1 INTO OUTFILE \'/tmp/x\'', 'SET GLOBAL general_log = 1', 'CREATE TRIGGER t', 'INSERT INTO mysql.user VALUES (1)', 'DROP TABLE `users`', 'INSERT INTO `a` SELECT * FROM b']) {
    assert.throws(() => cloneStatementTable(bad), /no genera/, bad)
  }
})

test('MySQL: la clave pública sin cifrar, solo dentro del equipo o si se pide', async () => {
  const { dbTransport } = await import('../server/utils/db-transport.ts')
  for (const host of ['localhost', '127.0.0.1', '127.0.1.1', '::1', '[::1]']) assert.deepEqual(dbTransport(host, {}), { allowPublicKeyRetrieval: true }, host)
  for (const host of ['db.ejemplo.es', '10.0.0.5', '127.0.0.1.ejemplo.es', 'localhost.ejemplo.es']) assert.deepEqual(dbTransport(host, {}), { allowPublicKeyRetrieval: false }, host)
  assert.deepEqual(dbTransport('db', { NUXT_DATABASE_TRUSTED_NETWORK: 'true' }), { allowPublicKeyRetrieval: true })
  assert.deepEqual(dbTransport('db', { NUXT_DATABASE_SSL: 'true' }), { ssl: {} })
})
