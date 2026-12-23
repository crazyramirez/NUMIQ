import type { LookupAddress, LookupOptions } from 'node:dns'
import { lookup as dnsLookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import type { H3Event } from 'h3'

/**
 * Red: qué direcciones son internas, de qué IP viene de verdad una petición y descargas de enlaces
 * que escribe un usuario (nunca a la red interna del servidor).
 */

const internal = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) internal.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) internal.addSubnet(net, bits, 'ipv6')

/** «::ffff:10.0.0.1» y «::ffff:a00:1» → 10.0.0.1 (una IPv4 escrita como IPv6) */
export function plainIp(raw: string) {
  const ip = raw.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase()
  const dotted = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
  if (dotted) return dotted[1]!
  const hex = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(ip)
  if (!hex) return ip
  const [hi, lo] = [Number.parseInt(hex[1]!, 16), Number.parseInt(hex[2]!, 16)]
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}

/** Dirección que no es de internet: esta máquina, la red local, reservadas… (y todo lo que no sea una IP) */
export function isInternalIp(raw: string) {
  const ip = plainIp(raw)
  const v = isIP(ip)
  return v === 0 || internal.check(ip, v === 4 ? 'ipv4' : 'ipv6')
}

let own: { at: number, ips: Set<string> } | null = null

/** Direcciones de este servidor: el proxy de la misma máquina puede presentarse con la pública */
function ownIps() {
  if (!own || Date.now() - own.at > 60_000) own = { at: Date.now(), ips: new Set(Object.values(networkInterfaces()).flat().map(i => plainIp(i?.address ?? ''))) }
  return own.ips
}

/**
 * IP de quien hace la petición (frenos de intentos y registro de actividad). X-Forwarded-For lo puede
 * escribir cualquiera: solo se mira si la conexión llega del proxy del propio servidor y se lee desde el
 * final, que es lo que añade ese proxy. Con más proxies públicos delante (una CDN), NUXT_PROXY_HOPS dice cuántos son.
 */
export function pickClientIp(peer: string | undefined, forwarded: string | undefined, hops = 0, mine: ReadonlySet<string> = new Set()) {
  const direct = peer ? plainIp(peer) : ''
  const trusted = (ip: string) => isInternalIp(ip) || mine.has(ip)
  // Sin dirección: el proxy conecta por un socket local (Passenger)
  if (direct && !trusted(direct)) return direct
  const chain = (forwarded ?? '').split(',').map(plainIp).filter(ip => isIP(ip))
  if (!chain.length) return direct || null
  if (hops > 0) return chain[Math.max(0, chain.length - hops)]!
  return chain.findLast(ip => !trusted(ip)) ?? chain.at(-1)!
}

export function clientIp(event: H3Event) {
  const hops = Number(process.env.NUXT_PROXY_HOPS) || 0
  return pickClientIp(event.node.req.socket?.remoteAddress, getRequestHeader(event, 'x-forwarded-for'), hops, ownIps())?.slice(0, 45) ?? null
}

/** Clave para los límites por IP. Una casa u oficina con IPv6 tiene millones de direcciones: cuenta su red (/64) */
export function ipKey(event: H3Event) {
  const ip = clientIp(event)
  if (!ip) return 'ip'
  if (isIP(ip) !== 6) return ip
  const [head = '', tail] = ip.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const full = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return `${full.slice(0, 4).join(':')}::/64`
}

// ─── Descargas de enlaces escritos por usuarios ───

export class NetGuardError extends Error {}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

/** Resuelve el nombre y rechaza direcciones internas en la misma conexión: el DNS no puede cambiar entre la comprobación y la descarga */
function guardedLookup(host: string, options: LookupOptions, cb: LookupCb) {
  dnsLookup(host, { ...options, all: true }, (err, list) => {
    if (err) return cb(new NetGuardError('No se encuentra ese servidor'), '')
    if (!list.length || list.some(a => isInternalIp(a.address))) return cb(new NetGuardError('Esa dirección no es pública'), '')
    if (options.all) return cb(null, list)
    cb(null, list[0]!.address, list[0]!.family)
  })
}

export interface PublicResponse {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
}

function getOnce(url: URL, o: { headers?: Record<string, string>, maxBytes: number, signal: AbortSignal }): Promise<PublicResponse> {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  // Con una IP escrita a mano no hay nada que resolver: se comprueba aquí
  if (isIP(host) && isInternalIp(host)) return Promise.reject(new NetGuardError('Esa dirección no es pública'))
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.request(url, {
      method: 'GET',
      agent: false,
      signal: o.signal,
      lookup: guardedLookup as never,
      headers: { 'accept-encoding': 'gzip, deflate, br', ...o.headers },
    }, (res) => {
      const done = (body: Buffer) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body })
      const fail = (err: Error) => {
        req.destroy()
        reject(err)
      }
      if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
        res.resume()
        req.destroy()
        return done(Buffer.alloc(0))
      }
      if (Number(res.headers['content-length'] || 0) > o.maxBytes) return fail(new NetGuardError('El archivo es demasiado grande'))
      const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase()
      const unzip = encoding === 'br' ? createBrotliDecompress() : /gzip/.test(encoding) ? createGunzip() : encoding === 'deflate' ? createInflate() : null
      const stream = unzip ? res.pipe(unzip) : res
      const chunks: Buffer[] = []
      let size = 0
      // El tope cuenta lo ya descomprimido: un archivo diminuto puede hincharse a gigas
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > o.maxBytes) return fail(new NetGuardError('El archivo es demasiado grande'))
        chunks.push(chunk)
      })
      stream.on('end', () => done(Buffer.concat(chunks)))
      stream.on('error', fail)
      res.on('error', fail)
    })
    req.on('error', reject)
    req.end()
  })
}

/** GET de un enlace público con tope de tamaño y de tiempo, siguiendo hasta 3 redirecciones (cada una se comprueba) */
export async function fetchPublic(raw: string | URL, o: { headers?: Record<string, string>, maxBytes: number, timeoutMs: number }): Promise<PublicResponse> {
  const signal = AbortSignal.timeout(o.timeoutMs)
  let url = new URL(raw)
  for (let hop = 0; hop < 4; hop++) {
    if (!['https:', 'http:'].includes(url.protocol)) throw new NetGuardError('Redirección no válida')
    const res = await getOnce(url, { headers: o.headers, maxBytes: o.maxBytes, signal })
    if (res.status < 300 || res.status >= 400 || !res.headers.location) return res
    url = new URL(res.headers.location, url)
  }
  throw new NetGuardError('Demasiadas redirecciones')
}
