import { createHash } from 'node:crypto'
import type { H3Event } from 'h3'

/** Host sin puerto por defecto, en minúsculas */
const hostOf = (raw: string | undefined | null) => (raw ?? '').trim().toLowerCase().replace(/:(?:80|443)$/, '')

/**
 * ¿La petición sale de una página de NUMIQ? Se mira lo que el navegador pone y una web no puede falsear:
 * Sec-Fetch-Site y Origin. Detrás de un proxy el host puede cambiar, así que también valen X-Forwarded-Host y NUXT_SITE_URL.
 */
export function isSameSite(h: { fetchSite?: string, origin?: string, hosts: Array<string | undefined | null> }) {
  if (h.fetchSite === 'same-origin' || h.fetchSite === 'none') return true
  // Sin Origin no es un navegador haciendo un cambio desde otra web (los actuales siempre lo mandan)
  if (!h.origin) return h.fetchSite !== 'cross-site'
  if (h.origin === 'null') return false
  try {
    const from = hostOf(new URL(h.origin).host)
    return h.hosts.some(x => hostOf(x) === from)
  }
  catch {
    return false
  }
}

export function sameSiteRequest(event: H3Event) {
  let site: string | null = null
  try {
    site = new URL(String(useRuntimeConfig().siteUrl || '')).host
  }
  catch {
    // Sin URL pública configurada
  }
  return isSameSite({
    fetchSite: getRequestHeader(event, 'sec-fetch-site'),
    origin: getRequestHeader(event, 'origin'),
    hosts: [getRequestHeader(event, 'host'), getRequestHeader(event, 'x-forwarded-host')?.split(',')[0], site],
  })
}

/** Hashes de los scripts escritos dentro de la página: los únicos en línea que se permiten */
export function inlineScriptHashes(html: string) {
  const out = new Set<string>()
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(m[1]!) || /type\s*=\s*["']?application\/(?:ld\+)?json/i.test(m[1]!) || !m[2]) continue
    out.add(`'sha256-${createHash('sha256').update(m[2]!).digest('base64')}'`)
  }
  return [...out]
}

/**
 * Política de contenido de la app: solo código propio (y los scripts en línea de la portada, por su hash).
 * Aunque se colara HTML ajeno en una página, no podría ejecutar nada ni enviar datos a otro sitio.
 */
export function contentPolicy(html: string) {
  const maps = 'https://tiles.openfreemap.org'
  return [
    'default-src \'self\'',
    // WebAssembly: decodificadores de imagen del visor de PDF
    `script-src 'self' 'wasm-unsafe-eval' ${inlineScriptHashes(html).join(' ')}`.trim(),
    // Vue y el mapa ponen estilos en línea
    'style-src \'self\' \'unsafe-inline\'',
    `img-src 'self' data: blob: ${maps}`,
    'font-src \'self\' data:',
    'media-src \'self\' blob:',
    `connect-src 'self' data: blob: ${maps}`,
    'worker-src \'self\' blob:',
    // Vista previa de correos e impresión de PDF
    'frame-src \'self\' blob: data:',
    'object-src \'self\' blob:',
    'base-uri \'self\'',
    'form-action \'self\'',
    'frame-ancestors \'self\'',
  ].join('; ')
}
