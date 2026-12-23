/**
 * Primera barrera de la API, antes de tocar la base de datos:
 *  - Los cambios solo se aceptan desde la propia app: otra web no puede usar la sesión abierta en el navegador
 *    (además de la cookie SameSite=Lax). Sin cabeceras de navegador (scripts, apps) no hay sesión ajena que aprovechar.
 *  - Tope al tamaño de lo que se envía, para que nadie llene la memoria del servidor.
 */
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])
const KB = 1024
const MB = 1024 * KB

function bodyLimit(path: string, type: string) {
  // La copia completa del servidor puede ocupar gigas y solo la sube quien lo administra
  if (path === '/api/backup/restore') return Infinity
  if (/^multipart\/form-data/i.test(type)) return 330 * MB
  if (/^\/api\/(?:_auth|auth|passkeys|lock|public|push|invites)(?:\/|$)/.test(path)) return 256 * KB
  return 12 * MB
}

export default defineEventHandler((event) => {
  const path = event.path.split('?')[0]!
  if (!path.startsWith('/api/')) return
  // Enlaces públicos (sin sesión): margen de sobra para quien los abre, no para quien los recorre
  if (path.startsWith('/api/public/')) rateLimit(`public:${ipKey(event)}`, 300, 60_000)
  if (SAFE.has(event.method)) return

  if (!sameSiteRequest(event)) throw createError({ statusCode: 403, statusMessage: 'Petición rechazada: no viene de NUMIQ' })

  const limit = bodyLimit(path, getRequestHeader(event, 'content-type') ?? '')
  if (limit === Infinity) return
  const size = Number(getRequestHeader(event, 'content-length'))
  if (size > limit) throw createError({ statusCode: 413, statusMessage: 'Es demasiado grande para subirlo' })
  // Sin tamaño declarado (envío por partes): se cuenta mientras llega
  if (getRequestHeader(event, 'transfer-encoding')) {
    let got = 0
    const req = event.node.req
    const emit = req.emit.bind(req)
    req.emit = ((name: string, ...args: unknown[]) => {
      if (name === 'data' && (got += (args[0] as Buffer).length) > limit) {
        req.destroy(new Error('Cuerpo demasiado grande'))
        return false
      }
      return emit(name, ...args)
    }) as typeof req.emit
  }
})
