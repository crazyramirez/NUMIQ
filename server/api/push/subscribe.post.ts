import { desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'

/** Dispositivos con avisos por usuario: de sobra para móviles, ordenadores y navegadores */
const MAX_DEVICES = 20

const schema = z.object({
  endpoint: z.string().max(600).refine(isPushEndpoint, 'Este navegador usa un servicio de avisos que no conocemos'),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
})

/** Activa los avisos en este dispositivo (si ya estaba, lo pasa al usuario actual) */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  rateLimit(`push-subscribe:${user.id}`, 30, 10 * 60_000)
  const input = await readInput(event, schema)
  const values = { userId: user.id, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, device: deviceName(event) }
  const db = useDb()
  const s = tables.pushSubscriptions
  await db.insert(s).values(values)
    .onDuplicateKeyUpdate({ set: { userId: values.userId, p256dh: values.p256dh, auth: values.auth, device: values.device } })
  // Cada aviso llama a todos: se quedan los últimos dispositivos
  const mine = await db.select({ id: s.id, endpoint: s.endpoint }).from(s).where(eq(s.userId, user.id)).orderBy(desc(s.id))
  const extra = mine.filter(x => x.endpoint !== input.endpoint).slice(MAX_DEVICES - 1).map(x => x.id)
  if (extra.length) await db.delete(s).where(inArray(s.id, extra))
  await audit(event, { userId: user.id, companyId: user.currentCompanyId, action: 'push.subscribe' })
  return { ok: true }
})
