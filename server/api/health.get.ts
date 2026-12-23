import { sql } from 'drizzle-orm'

/** Estado para vigilar el servidor desde fuera (monitor de Plesk, UptimeRobot…): responde 200 si la base de datos contesta */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    await useDb().execute(sql`SELECT 1`)
    return { ok: true }
  }
  catch (err) {
    console.error('[health]', describeDbError(err))
    throw createError({ statusCode: 503, statusMessage: 'Base de datos no disponible' })
  }
})
