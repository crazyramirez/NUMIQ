export interface Toast {
  id: number
  tone: 'success' | 'error' | 'info'
  title: string
  body?: string
  action?: { label: string, run: () => void }
}

let seq = 0

// Lo que le queda a cada aviso en pantalla (se detiene mientras se lee: `hold` / `resume`)
const timers = new Map<number, { left: number, since: number, timer?: ReturnType<typeof setTimeout> }>()
let held = false

export function useToast() {
  const toasts = useState<Toast[]>('toasts', () => [])

  function dismiss(id: number) {
    clearTimeout(timers.get(id)?.timer)
    timers.delete(id)
    toasts.value = toasts.value.filter(t => t.id !== id)
  }

  function start(id: number) {
    const t = timers.get(id)
    if (!t) return
    t.since = Date.now()
    t.timer = setTimeout(() => dismiss(id), t.left)
  }

  function hold() {
    if (held) return
    held = true
    for (const t of timers.values()) {
      clearTimeout(t.timer)
      t.left = Math.max(1500, t.left - (Date.now() - t.since))
    }
  }

  function resume() {
    if (!held) return
    held = false
    for (const id of timers.keys()) start(id)
  }

  function push(t: Omit<Toast, 'id'>, ms = 4200) {
    const id = ++seq
    toasts.value = [...toasts.value.slice(-3), { ...t, id }]
    if (ms) {
      timers.set(id, { left: ms, since: Date.now() })
      if (!held) start(id)
    }
    return id
  }

  return {
    toasts,
    dismiss,
    hold,
    resume,
    success: (title: string, body?: string) => push({ tone: 'success', title, body }),
    error: (title: string, body?: string) => push({ tone: 'error', title, body }, 6500),
    info: (title: string, body?: string) => push({ tone: 'info', title, body }),
    push,
  }
}

/** Campo del formulario al que se refiere un error de validación del servidor (readInput) */
export function errorField(err: unknown): string | undefined {
  return (err as { data?: { data?: { field?: string } } })?.data?.data?.field || undefined
}

/** La petición se quedó sin respuesta: sin red o con el servidor parado (no es un error del servidor ni una cancelación) */
export function isOffline(err: unknown): boolean {
  const e = err as { message?: string, response?: unknown, cause?: unknown } | null | undefined
  if (!e || e.response) return false
  if (e instanceof TypeError) return /fetch|network|load failed/i.test(e.message)
  return !!e.cause && e.cause !== e && isOffline(e.cause)
}

/** Mensaje legible de un error de $fetch */
export function errorMessage(err: unknown, fallback = 'Algo ha fallado. Inténtalo de nuevo.') {
  if (isOffline(err)) return 'Sin conexión con NUMIQ. Comprueba tu conexión e inténtalo de nuevo.'
  const e = err as { data?: { statusMessage?: string, message?: string }, statusMessage?: string, message?: string }
  return e?.data?.statusMessage || e?.statusMessage || e?.data?.message || fallback
}
