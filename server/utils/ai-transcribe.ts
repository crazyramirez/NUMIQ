/**
 * Voz a texto con OpenAI, con la misma clave que el resto de la IA. El audio se envía a transcribir y se
 * descarta: no se guarda en NUMIQ.
 */

const ENDPOINT = 'https://api.openai.com/v1/audio/transcriptions'
/** Se cobra por minuto de audio (AUDIO_PRICES). Los modelos anteriores (whisper-1, gpt-4o-*-transcribe) se apagan el 26/02/2027 */
const MODEL = 'gpt-transcribe'

/** Formato real de la grabación por sus primeros bytes: WebM (Chrome, Edge, Firefox), MP4 (Safari), Ogg o WAV */
export function audioKind(data: Buffer): { ext: string, mime: string } | null {
  if (data.length < 12) return null
  if (data.readUInt32BE(0) === 0x1A45DFA3) return { ext: 'webm', mime: 'audio/webm' }
  if (data.toString('latin1', 4, 8) === 'ftyp') return { ext: 'mp4', mime: 'audio/mp4' }
  if (data.toString('latin1', 0, 4) === 'OggS') return { ext: 'ogg', mime: 'audio/ogg' }
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WAVE') return { ext: 'wav', mime: 'audio/wav' }
  return null
}

/** `seconds`: duración medida al grabar, por si OpenAI no devuelve la suya (el coste va por minutos) */
export async function aiTranscribe(audio: { data: Buffer, ext: string, mime: string, seconds: number }): Promise<string> {
  const apiKey = (await currentAiKey())?.key
  if (!apiKey) throw new AiError(MISSING_AI_KEY, 503)

  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(audio.data)], { type: audio.mime }), `voz.${audio.ext}`)
  form.append('model', MODEL)
  form.append('response_format', 'json')
  form.append('languages[]', 'es')
  form.append('prompt', 'Pregunta u orden de un autónomo o una pyme de España a su programa de facturación: facturas, presupuestos, gastos, clientes, banco e impuestos.')
  for (const k of ['NUMIQ', 'VeriFactu', 'IVA', 'IRPF']) form.append('keywords[]', k)

  const t0 = Date.now()
  let res: Response
  try {
    res = await fetch(ENDPOINT, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(60_000) })
  }
  catch (err) {
    throw new AiError((err as Error).name === 'TimeoutError' ? 'La transcripción tardó demasiado: inténtalo de nuevo' : 'No hay conexión con el servicio de IA', 504)
  }
  const json = await res.json().catch(() => null) as {
    text?: string
    usage?: { type?: string, seconds?: number, input_tokens?: number, output_tokens?: number }
    error?: { message?: string, code?: string, type?: string }
  } | null
  if (!res.ok) {
    if (res.status === 400) {
      console.error('[ai] Transcripción rechazada:', json?.error?.message)
      throw new AiError('No se pudo entender la grabación: inténtalo de nuevo', 422)
    }
    throw friendlyError(res.status, json)
  }
  const text = json?.text?.trim() ?? ''
  recordAiUsage({ task: 'voz', model: MODEL, usage: json?.usage, audioSeconds: json?.usage?.seconds ?? audio.seconds, ms: Date.now() - t0, ok: !!text })
  return text
}
