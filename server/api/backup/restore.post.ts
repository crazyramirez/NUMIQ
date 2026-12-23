import { and, eq } from 'drizzle-orm'
import { restoreFullClone } from '../../utils/clone'

export default defineEventHandler(async (event) => {
  // Sustituye la base de datos entera, la de todas las cuentas: solo quien administra el servidor
  await requireServerAdmin(event)
  const { user } = await requireCompany(event, 'admin')

  const files = await readMultipartFormData(event)
  const cloneFile = files?.find(f => f.name === 'file' || f.filename?.endsWith('.zip'))

  if (!cloneFile || !cloneFile.data) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Debes seleccionar un archivo .zip de clonación generado por NUMIQ.',
    })
  }

  try {
    const result = await restoreFullClone(cloneFile.data, { afterDb: reopenDb })
    forgetLockInfo()

    // Las cuentas son ahora las de la copia: la sesión solo sigue si es de la misma persona (mismo número y email)
    const [same] = await useDb().select({ id: tables.users.id, companyId: tables.users.currentCompanyId }).from(tables.users)
      .where(and(eq(tables.users.id, user.id), eq(tables.users.email, user.email)))
    if (same) await audit(event, { companyId: same.companyId, userId: same.id, action: 'backup.restore', data: { ...result } })
    else await clearUserSession(event)
    return { ...result, signedOut: !same }
  }
  catch (err: any) {
    console.error('[restore] Error restaurando clon:', err)
    throw createError({
      statusCode: 400,
      statusMessage: err.message || 'No se pudo restaurar el archivo de clonación.',
    })
  }
})
