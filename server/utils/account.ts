import { createHash, randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'
import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'

/**
 * Cuenta de usuario: enlaces de un solo uso (restablecer contraseña, verificar email, invitaciones)
 * y límites de intentos. En la base de datos solo se guarda el hash del enlace.
 */

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export function newToken() {
  const token = randomBytes(32).toString('base64url')
  return { token, hash: hashToken(token) }
}

/** URL pública de la app para los enlaces de los correos (escritorio: ninguna, nadie de fuera llega al equipo) */
export function siteUrl(event: H3Event) {
  if (isDesktop()) return ''
  return (useRuntimeConfig().siteUrl || getRequestURL(event, { xForwardedProto: true }).origin).replace(/\/+$/, '')
}

/** Crea un enlace de un solo uso (anula los anteriores del mismo tipo) */
export async function issueUserToken(userId: number, kind: 'reset' | 'verify', ttlMs: number) {
  const db = useDb()
  const t = tables.userTokens
  await db.update(t).set({ usedAt: new Date() }).where(and(eq(t.userId, userId), eq(t.kind, kind), isNull(t.usedAt)))
  const { token, hash } = newToken()
  await db.insert(t).values({ userId, kind, tokenHash: hash, expiresAt: new Date(Date.now() + ttlMs) })
  return token
}

/** Valida y gasta un enlace; devuelve el usuario */
export async function consumeUserToken(token: string, kind: 'reset' | 'verify') {
  const db = useDb()
  const t = tables.userTokens
  const [row] = await db.select().from(t).where(and(eq(t.tokenHash, hashToken(token)), eq(t.kind, kind)))
  // Se gasta en la misma orden que lo comprueba: dos peticiones a la vez no pueden usar el mismo enlace
  const spent = row && !row.usedAt && row.expiresAt >= new Date()
    ? (await db.update(t).set({ usedAt: new Date() }).where(and(eq(t.id, row.id), isNull(t.usedAt))))[0].affectedRows
    : 0
  if (!row || !spent) throw createError({ statusCode: 400, statusMessage: 'El enlace no es válido o ha caducado: pide uno nuevo' })
  return row.userId
}

/** Las que primero se prueban en un ataque. La longitud mínima deja pasar «12345678» */
const COMMON = new Set(['12345678', '123456789', '1234567890', '87654321', '11111111', '00000000', 'password', 'password1', 'password123', 'contraseña', 'contrasena', 'contraseña1', 'contrasena1', 'qwertyui', 'qwerty123', 'qwertyuiop', '1q2w3e4r', '1q2w3e4r5t', 'asdfghjk', 'abcd1234', 'abc12345', 'iloveyou', 'tequiero', 'teamomucho', 'barcelona', 'realmadrid', 'madrid123', 'españa123', 'espana123', 'administrador', 'admin123', 'admin1234', 'bienvenido', 'numiq123', 'numiq1234', 'numiqnumiq'])

/** Contraseña nueva: 8 caracteres o más y que no sea de las que se adivinan al primer intento */
export const newPasswordField = (short = 'La contraseña necesita al menos 8 caracteres') => z.string().min(8, short).max(200)
  .refine(p => !COMMON.has(p.toLowerCase()) && !/^(.)\1+$/.test(p), 'Esa contraseña es de las más usadas: elige otra más difícil de adivinar')

let decoy: Promise<string> | null = null

/** Contraseña que no abre ninguna cuenta, para tardar lo mismo cuando el email no existe */
export const decoyHash = () => (decoy ??= hashPassword(randomBytes(24).toString('hex')))

/** Aviso de seguridad: la contraseña ha cambiado. Si falla el correo, el cambio ya está hecho */
export async function sendPasswordChangedEmail(event: H3Event, user: { email: string, name: string }) {
  if (!mailEnabled() || isDesktop()) return
  await sendAccountEmail(user.email, {
    subject: 'Has cambiado tu contraseña · NUMIQ',
    title: `Hola, ${user.name.split(' ')[0]}`,
    lines: ['La contraseña de tu cuenta de NUMIQ acaba de cambiar y se ha cerrado la sesión en tus demás dispositivos.', 'Si no has sido tú, elige otra ahora mismo con el botón.'],
    action: { label: 'No he sido yo', url: `${siteUrl(event)}/recuperar` },
    footer: 'Si has sido tú, no tienes que hacer nada.',
  }).catch(err => console.error('[auth] aviso de contraseña cambiada', err))
}

// Límite de intentos en memoria (por proceso): suficiente para frenar fuerza bruta y abusos de envío
interface Hits { times: number[], until: number }
const hits = new Map<string, Hits>()
/** Los fallos anotados sin ventana (recordAttempt) se recuerdan al menos este tiempo */
const KEEP_MS = 60 * 60_000

function recent(key: string, windowMs: number) {
  const now = Date.now()
  return (hits.get(key)?.times ?? []).filter(t => now - t < windowMs)
}

function remember(key: string, times: number[], keepMs: number) {
  const now = Date.now()
  hits.set(key, { times, until: Math.max(hits.get(key)?.until ?? 0, now + keepMs) })
  if (hits.size > 5000 && hits.size % 500 === 0) for (const [k, v] of hits) if (v.until < now) hits.delete(k)
}

export function rateLimit(key: string, max: number, windowMs: number, message = 'Demasiados intentos: espera unos minutos') {
  const list = recent(key, windowMs)
  if (list.length >= max) throw createError({ statusCode: 429, statusMessage: message })
  remember(key, [...list, Date.now()], windowMs)
}

/** ¿Se ha alcanzado el límite? (sin contar este intento) */
export function isRateLimited(key: string, max: number, windowMs: number) {
  return recent(key, windowMs).length >= max
}

/** Anota un intento fallido */
export function recordAttempt(key: string) {
  remember(key, [...recent(key, KEEP_MS), Date.now()], KEEP_MS)
}

export function clearRateLimit(key: string) {
  hits.delete(key)
}

/** Correo de la cuenta (verificación, contraseña, invitaciones) con la imagen de NUMIQ */
export async function sendAccountEmail(to: string, m: { subject: string, title: string, lines: string[], action?: { label: string, url: string }, footer?: string }) {
  if (!mailEnabled()) throw createError({ statusCode: 503, statusMessage: 'El envío de correo no está configurado' })
  // Dominios reservados (RFC 2606): cuentas de prueba, nunca se entregan
  if (isTestAddress(to)) {
    console.info(`[cuenta] correo a ${to} omitido (dominio de pruebas)`)
    return
  }
  const { text, html } = mailLayout({
    brand: 'NUMIQ',
    accent: '#4f46e5',
    title: m.title,
    lines: m.lines,
    action: m.action,
    footer: m.footer ?? 'Si no esperabas este correo, puedes ignorarlo.',
  })
  await sendMail({ to, subject: m.subject, text, html, fromName: 'NUMIQ' })
}

export async function sendVerificationEmail(event: H3Event, user: { id: number, email: string, name: string }) {
  const token = await issueUserToken(user.id, 'verify', 7 * 86_400_000)
  await sendAccountEmail(user.email, {
    subject: 'Confirma tu email · NUMIQ',
    title: `Hola, ${user.name.split(' ')[0]}`,
    lines: ['Confirma tu email para proteger tu cuenta: así podrás recuperarla si olvidas la contraseña.'],
    action: { label: 'Confirmar mi email', url: `${siteUrl(event)}/verificar?token=${token}` },
  })
}

export const ROLE_LABELS: Record<string, string> = {
  owner: 'Propietario',
  admin: 'Administrador',
  member: 'Equipo',
  advisor: 'Gestor (solo consulta)',
}
