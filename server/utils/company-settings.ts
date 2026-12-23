import { eq } from 'drizzle-orm'

type Settings = Record<string, unknown>

/**
 * Cambia unas claves de companies.settings sin pisar las demás. La fila se vuelve a leer bloqueada dentro
 * de la transacción: dos guardados a la vez (o el correo sincronizándose por debajo) no se deshacen entre
 * sí. Con SELECT … FOR UPDATE y no con JSON_SET, que en una columna de texto difiere entre MariaDB y MySQL.
 */
export async function updateCompanySettings(companyId: number, change: (current: Settings) => Settings): Promise<Settings> {
  const c = tables.companies
  return useDb().transaction(async (tx) => {
    const [row] = await tx.select({ settings: c.settings }).from(c).where(eq(c.id, companyId)).for('update')
    if (!row) throw createError({ statusCode: 404, statusMessage: 'Empresa no encontrada' })
    const current = row.settings ?? {}
    const settings = { ...current, ...change(current) }
    await tx.update(c).set({ settings }).where(eq(c.id, companyId))
    return settings
  })
}
