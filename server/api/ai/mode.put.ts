import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { AI_MODES, aiModelLabel } from '../../../shared/utils/ai-models'

const schema = z.object({ mode: z.enum(AI_MODES) })

/** Elige el modo de IA. Lo decide quien paga: vale para todo lo que use su clave, también lo de su equipo */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  rateLimit(`openai-mode:${user.id}`, 30, 15 * 60_000)
  const { mode } = await readInput(event, schema)
  if (aiModelsFixed()) throw createError({ statusCode: 409, statusMessage: 'Quien administra este servidor ha fijado los modelos de IA' })
  const own = await findAiKey(user.id, null)
  if (!own) throw createError({ statusCode: 400, statusMessage: 'El modo lo elige quien pone la clave de OpenAI' })
  // Mejor saberlo aquí que en mitad de una factura
  const missing = await missingAiModels(own.key, Object.values(aiModelsFor(mode)))
  if (missing.length) throw createError({ statusCode: 400, statusMessage: `Tu clave de OpenAI no tiene acceso a ${missing.map(aiModelLabel).join(' ni a ')}: actívalo en tu proyecto de OpenAI o elige otro modo` })
  await useDb().update(tables.users).set({ openaiMode: mode }).where(eq(tables.users.id, user.id))
  await audit(event, { userId: user.id, action: 'user.openai_mode.set', data: { mode } })
  return { ok: true, mode }
})
