/** Solo para quien no ha entrado (con sesión, a la app) */
const GUEST = new Set(['/login', '/registro', '/recuperar', '/restablecer'])
/** Abiertas con o sin sesión: enlaces de los correos */
const OPEN = new Set(['/verificar', '/invitacion'])

/** Sin sesión → login. Con sesión pero sin empresa → asistente de bienvenida. */
export default defineNuxtRouteMiddleware(async (to) => {
  const { loggedIn, clear } = useUserSession()
  // /p/:token → documento compartido con el cliente
  if (OPEN.has(to.path) || to.path.startsWith('/p/')) return
  if (GUEST.has(to.path)) {
    if (loggedIn.value) return navigateTo('/')
    return
  }
  if (!loggedIn.value) return navigateTo({ path: '/login', query: to.fullPath !== '/' ? { r: to.fullPath } : undefined })

  // Bloqueo con huella o Face ID: se mira antes de cargar nada. Bloqueada, la cuenta se carga al desbloquear
  const { user } = useUserSession()
  const lock = useAppLock()
  if (lock.state.value.userId !== user.value?.id) await lock.sync().catch(() => null)
  if (lock.state.value.locked && !lock.state.value.revealed) return

  const { me, refresh } = useMe()
  if (!me.value) {
    try {
      await refresh()
    }
    catch (err) {
      // La cookie decía que había sesión y el servidor que no: se borra (si no, la entrada devolvería aquí sin fin)
      if ((err as { statusCode?: number }).statusCode === 401) {
        await clear().catch(() => null)
        return navigateTo({ path: '/login', query: to.fullPath !== '/' ? { r: to.fullPath } : undefined })
      }
      // Sin conexión o servidor reiniciándose: la sesión sigue bien, se ofrece reintentar
      return abortNavigation(createError({ statusCode: 503, statusMessage: 'No se puede conectar con NUMIQ', fatal: true }))
    }
  }
  if (!me.value?.company && to.path !== '/bienvenida') return navigateTo('/bienvenida')
  // Gestor en modo consulta: los editores e importadores llevan a la lista de lo que se consulta
  if (me.value?.company?.role === 'advisor') {
    const target = readOnlyRedirect(to.path)
    if (target) return navigateTo(target, { replace: true })
  }
})

/** Pantallas que solo sirven para crear o cambiar datos, y adónde va el gestor en su lugar */
function readOnlyRedirect(path: string) {
  const editor = path.match(/^\/(facturas|presupuestos)\/(nueva|nuevo|(\d+)\/editar)$/)
  if (editor) return editor[3] ? `/${editor[1]}/${editor[3]}` : `/${editor[1]}`
  const contacts = path.match(/^\/(clientes|proveedores)\/importar$/)
  if (contacts) return `/${contacts[1]}`
  if (path === '/documentos' || path.startsWith('/documentos/importacion') || path === '/documentos/correo' || path === '/bandeja') return '/documentos/archivo'
  return null
}
