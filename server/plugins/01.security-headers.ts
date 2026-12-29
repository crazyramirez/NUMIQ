/**
 * Cabeceras de seguridad. En todas las respuestas: nada de adivinar tipos de archivo, NUMIQ no se puede meter
 * en el marco de otra web y los enlaces privados no se filtran al salir. En las páginas, además, la política de contenido.
 */
const HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  // Los enlaces de los correos llevan un token en la dirección: fuera de NUMIQ solo se ve el dominio
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(self), microphone=(self), geolocation=(self), payment=(), usb=(), serial=(), bluetooth=(), midi=(), browsing-topics=()',
  'cross-origin-opener-policy': 'same-origin-allow-popups',
}

export default defineNitroPlugin((nitro) => {
  if (import.meta.prerender) return
  const https = String(useRuntimeConfig().siteUrl || '').startsWith('https://')

  nitro.hooks.hook('request', (event) => {
    const res = event.node.res
    for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value)
    // Un año entrando siempre por https (sin subdominios: pueden ser de otras webs del dominio)
    if (https) res.setHeader('strict-transport-security', 'max-age=31536000')
    res.removeHeader('x-powered-by')
    if (event.path.startsWith('/api/')) {
      // Los logos de los enlaces públicos se ven también en los correos
      res.setHeader('cross-origin-resource-policy', event.path.startsWith('/api/public/') ? 'cross-origin' : 'same-origin')
      // Datos de la empresa: ninguna caché intermedia los guarda (cada ruta puede afinarlo)
      res.setHeader('cache-control', 'private, no-store')
    }
  })

  // En desarrollo, Vite inserta sus propios scripts
  if (import.meta.dev) return
  nitro.hooks.hook('render:response', (response) => {
    if (typeof response.body !== 'string' || !/<html[\s>]/i.test(response.body)) return
    // Se cambia el mismo objeto: Nuxt lo tiene enlazado con la respuesta de verdad
    response.headers ??= {}
    response.headers['content-security-policy'] = contentPolicy(response.body)
    delete response.headers['x-powered-by']
    // La página lleva los nombres de los archivos de su versión: guardada, abriría una que ya no está
    response.headers['cache-control'] ??= 'no-cache'
  })
})
