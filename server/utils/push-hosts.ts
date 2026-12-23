/**
 * Servicios de avisos de los navegadores. El navegador dice a qué dirección hay que mandar cada aviso y el
 * servidor la llama: sin esta lista, cualquiera podría apuntarla a la red interna.
 */
const PUSH_HOSTS = [
  'fcm.googleapis.com', // Chrome, Edge en Android, Samsung Internet, Opera…
  'android.googleapis.com',
  'jmt17.google.com',
  'push.services.mozilla.com', // Firefox
  'notify.windows.com', // Edge en Windows
  'push.apple.com', // Safari, iPhone y iPad
]

/** ¿Es la dirección de un servicio de avisos conocido? Solo https, sin usuario ni puerto propios */
export function isPushEndpoint(endpoint: string) {
  let url: URL
  try {
    url = new URL(endpoint)
  }
  catch {
    return false
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
  return PUSH_HOSTS.some(h => url.hostname === h || url.hostname.endsWith(`.${h}`))
}
