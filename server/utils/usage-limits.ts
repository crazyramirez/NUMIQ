import { and, eq, gte, or, sql } from 'drizzle-orm'

const DAY = 24 * 60 * 60_000

/** Límite por persona y por empresa a la vez: entre todo el equipo, el doble que una persona sola */
export function limitUse(name: string, who: { userId?: number | null, companyId?: number | null }, max: number, windowMs: number, message?: string) {
  if (who.userId) rateLimit(`${name}:u:${who.userId}`, max, windowMs, message)
  if (who.companyId) rateLimit(`${name}:c:${who.companyId}`, max * 2, windowMs, message)
}

/** Destinatarios al día por empresa (NUXT_MAIL_DAILY_LIMIT): da para el lote de facturas del mes */
const dailyMailLimit = () => Math.max(1, Number(process.env.NUXT_MAIL_DAILY_LIMIT) || 500)

/**
 * Antes de escribir a un tercero desde la cuenta de correo de la app, que comparten todas las empresas del
 * servidor: quien envía tiene su email confirmado y ni la empresa ni la persona pasan del tope diario. Sin
 * esto bastaría con registrarse para mandar correo a cualquiera. En el escritorio la cuenta es del usuario.
 */
export async function assertCanSendMail(companyId: number, userId: number | null, recipients: number) {
  if (isDesktop()) return
  const db = useDb()
  const u = tables.users
  const m = tables.companyMembers
  // Envíos automáticos sin persona (recordatorios): responde el titular de la empresa
  const people = userId
    ? await db.select({ email: u.email, verified: u.emailVerifiedAt }).from(u).where(eq(u.id, userId))
    : await db.select({ email: u.email, verified: u.emailVerifiedAt }).from(u).innerJoin(m, eq(m.userId, u.id)).where(and(eq(m.companyId, companyId), eq(m.role, 'owner')))
  // En desarrollo, las cuentas de prueba (@example.com) no pueden confirmar su email
  if (!people.some(p => p.verified || (import.meta.dev && isTestAddress(p.email)))) {
    throw createError({ statusCode: 403, statusMessage: 'Confirma tu email antes de enviar correos: pide el enlace en Ajustes → Tu cuenta' })
  }

  const limit = dailyMailLimit()
  const message = `Has llegado al límite de ${limit} destinatarios de correo en 24 horas: sigue mañana o descarga el PDF y envíalo desde tu correo`
  const s = tables.sentEmails
  const count = (col: typeof s.to | typeof s.cc) => sql`CASE WHEN ${col} IS NULL OR ${col} = '' THEN 0 ELSE 1 + CHAR_LENGTH(${col}) - CHAR_LENGTH(REPLACE(${col}, ',', '')) END`
  const n = sql`(${count(s.to)} + ${count(s.cc)})`
  const [used] = await db.select({
    company: sql<number>`COALESCE(SUM(CASE WHEN ${s.companyId} = ${companyId} THEN ${n} ELSE 0 END), 0)`.mapWith(Number),
    user: sql<number>`COALESCE(SUM(CASE WHEN ${s.sentBy} = ${userId ?? 0} THEN ${n} ELSE 0 END), 0)`.mapWith(Number),
  }).from(s).where(and(
    eq(s.status, 'sent'),
    gte(s.createdAt, sql`NOW() - INTERVAL 1 DAY`),
    userId ? or(eq(s.companyId, companyId), eq(s.sentBy, userId)) : eq(s.companyId, companyId),
  ))
  if ((used?.company ?? 0) + recipients > limit || (used?.user ?? 0) + recipients > limit * 2) throw createError({ statusCode: 429, statusMessage: message })
  // El historial se borra con sus facturas: también se cuentan los envíos en memoria
  rateLimit(`mail:c:${companyId}`, limit, DAY, message)
  if (userId) rateLimit(`mail:u:${userId}`, limit * 2, DAY, message)
}
