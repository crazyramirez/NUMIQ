/** Duración máxima de un mensaje de voz: al llegar se envía solo */
const MAX_SECONDS = 120
/** Barras del medidor de voz */
const BARS = 28
/** Volumen (RMS) a partir del cual se da por hecho que alguien habla */
const VOICE_LEVEL = 0.008

/** Primero WebM/Opus (Chrome, Edge, Firefox); Safari antiguo solo graba MP4 */
const FORMATS = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']

/**
 * Hablar en vez de escribir: graba el micrófono y devuelve el texto. Una pulsación empieza y otra termina
 * (sin mantener pulsado ni cortes por silencio: cada uno habla a su ritmo). Si no se ha oído nada no se
 * envía: no cuesta y evita que la transcripción se invente palabras.
 */
export function useVoiceInput(onText: (text: string) => void) {
  const toast = useToast()
  const state = ref<'idle' | 'starting' | 'recording' | 'transcribing'>('idle')
  const seconds = ref(0)
  const levels = ref<number[]>([])

  // Cada grabación lleva su número: lo que llegue de una cancelada se ignora
  let run = 0
  let recorder: MediaRecorder | null = null
  let stream: MediaStream | null = null
  let audio: AudioContext | null = null
  let timer: ReturnType<typeof setInterval> | undefined
  let request: AbortController | null = null

  /** Suelta el micrófono (se apaga el aviso de grabación del navegador) */
  function release() {
    clearInterval(timer)
    stream?.getTracks().forEach(t => t.stop())
    audio?.close().catch(() => {})
    stream = audio = recorder = null
  }

  function cancel() {
    if (state.value === 'idle') return
    run++
    request?.abort()
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    release()
    state.value = 'idle'
  }

  function micError(err: unknown) {
    const name = (err as Error)?.name
    if (name === 'NotAllowedError') toast.error('NUMIQ no puede usar el micrófono', 'Permítelo en los ajustes del navegador para esta página y vuelve a pulsar.')
    else if (name === 'NotFoundError') toast.error('No hay ningún micrófono', 'Conecta uno y vuelve a pulsar.')
    else toast.error('No se pudo abrir el micrófono', 'Comprueba que no lo esté usando otra aplicación.')
  }

  async function start() {
    if (state.value !== 'idle') return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      if (window.isSecureContext) toast.error('Este navegador no permite grabar voz', 'Actualízalo o usa el dictado del teclado.')
      else toast.error('El micrófono necesita una conexión segura', 'Abre NUMIQ con https:// para poder hablarle.')
      return
    }
    const id = ++run
    state.value = 'starting'
    let mic: MediaStream
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    }
    catch (err) {
      if (id !== run) return
      state.value = 'idle'
      micError(err)
      return
    }
    // Cancelado mientras el navegador pedía permiso
    if (id !== run) {
      mic.getTracks().forEach(t => t.stop())
      return
    }
    try {
      record(id, mic)
    }
    catch (err) {
      mic.getTracks().forEach(t => t.stop())
      release()
      state.value = 'idle'
      micError(err)
    }
  }

  function record(id: number, mic: MediaStream) {
    stream = mic
    const rec = new MediaRecorder(mic, { mimeType: FORMATS.find(f => MediaRecorder.isTypeSupported(f)), audioBitsPerSecond: 32_000 })
    recorder = rec
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data)
    }

    // Medidor: enseña que se oye y detecta las grabaciones en silencio
    const ctx = new AudioContext()
    audio = ctx
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    ctx.createMediaStreamSource(mic).connect(analyser)
    ctx.resume().catch(() => {})
    const wave = new Float32Array(analyser.fftSize)
    let measured = 0
    let voiced = 0
    const t0 = performance.now()
    seconds.value = 0
    levels.value = Array.from({ length: BARS }, () => 0)
    timer = setInterval(() => {
      seconds.value = (performance.now() - t0) / 1000
      if (ctx.state === 'running') {
        analyser.getFloatTimeDomainData(wave)
        const rms = Math.sqrt(wave.reduce((s, v) => s + v * v, 0) / wave.length)
        measured++
        if (rms > VOICE_LEVEL) voiced++
        levels.value = [...levels.value.slice(1), Math.min(1, Math.sqrt(rms) * 2)]
      }
      if (seconds.value >= MAX_SECONDS) stop()
    }, 80)

    // También salta sola si se desconecta el micrófono: se aprovecha lo grabado
    rec.onstop = () => {
      if (id !== run) return
      const length = (performance.now() - t0) / 1000
      release()
      // Sin medidor (el navegador lo tiene en pausa) no se puede saber: se envía
      if (!chunks.length || (measured > 0 && voiced < 2)) {
        state.value = 'idle'
        toast.info('No se ha oído nada', 'Pulsa el micrófono, habla y vuelve a pulsar para enviar.')
        return
      }
      transcribe(id, new Blob(chunks, { type: rec.mimeType }), length)
    }
    rec.start()
    state.value = 'recording'
  }

  /** Termina de grabar y lo pasa a texto */
  function stop() {
    if (state.value === 'recording' && recorder?.state === 'recording') recorder.stop()
  }

  async function transcribe(id: number, blob: Blob, length: number) {
    state.value = 'transcribing'
    const form = new FormData()
    form.append('file', blob, 'voz')
    form.append('seconds', length.toFixed(2))
    request = new AbortController()
    let text = ''
    try {
      text = (await $fetch<{ text: string }>('/api/assistant/transcribe', { method: 'POST', body: form, signal: request.signal, retry: 0 })).text
    }
    catch (err) {
      if (id !== run) return
      state.value = 'idle'
      // Lo dicho no se pierde: se puede volver a enviar la misma grabación
      toast.push({
        tone: 'error',
        title: 'No se pudo pasar a texto',
        body: errorMessage(err),
        action: { label: 'Reintentar', run: () => { if (state.value === 'idle') transcribe(++run, blob, length) } },
      }, 12_000)
      return
    }
    if (id !== run) return
    state.value = 'idle'
    if (text) onText(text)
    else toast.info('No se ha entendido', 'Prueba a hablar más cerca del micrófono.')
  }

  onBeforeUnmount(cancel)

  return { state, seconds, levels, start, stop, cancel }
}
