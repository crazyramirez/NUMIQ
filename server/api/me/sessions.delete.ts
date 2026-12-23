/** Cierra la sesión en todos los demás dispositivos (móvil perdido, ordenador prestado). Esta sigue abierta */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  await renewSession(event, user.id)
  await audit(event, { userId: user.id, companyId: user.currentCompanyId, action: 'user.sessions.close' })
  return { ok: true }
})
