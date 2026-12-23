import { eq } from 'drizzle-orm'
import { z } from 'zod'

const schema = z.object({
  token: z.string().min(20).max(100),
  password: newPasswordField(),
})

/** Nueva contraseña con el enlace del correo; entra directamente en la cuenta */
export default defineEventHandler(async (event) => {
  const input = await readInput(event, schema)
  rateLimit(`reset:${ipKey(event)}`, 10, 15 * 60_000)
  const userId = await consumeUserToken(input.token, 'reset')
  const db = useDb()
  const now = Date.now()
  // Quien recibe el enlace en su correo demuestra que el email es suyo
  await db.update(tables.users).set({ passwordHash: await hashPassword(input.password), emailVerifiedAt: new Date(now), lastLoginAt: new Date(now), sessionsValidFrom: now }).where(eq(tables.users.id, userId))
  const [user] = await db.select().from(tables.users).where(eq(tables.users.id, userId))
  await replaceUserSession(event, { user: sessionUser(user!), loggedInAt: now, secure: { lock: freshLock() } })
  forgetLockInfo(userId)
  clearRateLimit(`login:${user!.email}`)
  await sendPasswordChangedEmail(event, user!)
  await audit(event, { userId, action: 'user.password.reset' })
  return { ok: true }
})
