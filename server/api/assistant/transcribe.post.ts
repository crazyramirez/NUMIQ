/** Dos minutos de voz ocupan menos de 2 MB en cualquier navegador */
const MAX_BYTES = 8 * 1024 * 1024
const MAX_SECONDS = 130

/** Pasa a texto lo que se le dice al asistente. No guarda el audio ni responde: el texto sigue el mismo camino que uno escrito */
export default defineEventHandler(async (event) => {
  const { user } = await requireCompany(event, 'advisor')
  await requireAi()
  if (Number(getRequestHeader(event, 'content-length')) > MAX_BYTES + 10_000) throw createError({ statusCode: 413, statusMessage: 'La grabación es demasiado larga' })
  const parts = (await readMultipartFormData(event)) ?? []
  const file = parts.find(p => p.name === 'file' && p.data?.length)
  if (!file) throw createError({ statusCode: 400, statusMessage: 'No ha llegado ninguna grabación' })
  if (file.data.length > MAX_BYTES) throw createError({ statusCode: 413, statusMessage: 'La grabación es demasiado larga' })
  const kind = audioKind(file.data)
  if (!kind) throw createError({ statusCode: 415, statusMessage: 'Este formato de audio no se puede transcribir' })
  const seconds = Number(parts.find(p => p.name === 'seconds')?.data.toString('utf8'))
  // Como el chat: evita gastos desbocados de IA por un bucle o un abuso
  rateLimit(`assistant-voice:${user.id}`, 40, 10 * 60_000)
  try {
    return { text: await aiTranscribe({ data: file.data, ...kind, seconds: seconds > 0 ? Math.min(seconds, MAX_SECONDS) : 0 }) }
  }
  catch (err) {
    if (err instanceof AiError) throw createError({ statusCode: err.status, statusMessage: err.message })
    throw err
  }
})
