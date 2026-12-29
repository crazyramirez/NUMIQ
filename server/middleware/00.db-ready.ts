export default defineEventHandler(async (event) => {
  if (!event.path.startsWith('/api/')) return
  // La sesión vive en una cookie cifrada y la versión va en el código: no necesitan base de datos
  if (event.path.startsWith('/api/_auth/') || event.path === '/api/version') return
  try {
    await ensureDbReady()
  }
  catch (err) {
    // El detalle (servidor, usuario…) va al registro del servidor. En el escritorio y en desarrollo ayuda a quien lo ve
    const detail = isDesktop() || import.meta.dev ? `: ${(err as Error).message}` : '. Vuelve a intentarlo en un momento'
    throw createError({ statusCode: 503, statusMessage: `Base de datos no disponible${detail}` })
  }
})
