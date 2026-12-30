/**
 * Modos de IA: quien paga la clave de OpenAI elige en Ajustes → Inteligencia artificial cuánto quiere gastar.
 * Cada modo fija tres modelos: el del asistente, el que lee documentos (y hace las tareas pequeñas) y el que
 * relee una factura cuando los importes no cuadran.
 */
export const AI_MODES = ['ahorro', 'equilibrado', 'preciso', 'maximo'] as const
export type AiMode = typeof AI_MODES[number]

export interface AiModeInfo {
  label: string
  icon: string
  text: string
  /** Para qué va bien, en pocas palabras */
  brief: string
  chat: string
  docs: string
  review: string
}

export const AI_MODE_INFO: Readonly<Record<AiMode, AiModeInfo>> = Object.freeze({
  ahorro: {
    label: 'Ahorro',
    icon: 'ph:leaf',
    text: 'El más barato. Va bien para consultas sencillas; en cambios delicados, revisa la propuesta.',
    brief: 'consultas sencillas',
    chat: 'gpt-6-luna',
    docs: 'gpt-6-luna',
    review: 'gpt-6.1-terra',
  },
  equilibrado: {
    label: 'Equilibrado',
    icon: 'ph:scales',
    text: 'Acierta en el día a día gastando poco. Es el que mejor resultado dio por lo que cuesta.',
    brief: 'el día a día',
    chat: 'gpt-6.1-terra',
    docs: 'gpt-6-luna',
    review: 'gpt-6.1-terra',
  },
  preciso: {
    label: 'Preciso',
    icon: 'ph:target',
    text: 'Para preguntas fiscales difíciles y cambios en muchos registros.',
    brief: 'preguntas difíciles',
    chat: 'gpt-6.2-sol',
    docs: 'gpt-6.1-terra',
    review: 'gpt-6.2-sol',
  },
  maximo: {
    label: 'Máximo',
    icon: 'ph:crown-simple',
    text: 'El modelo más avanzado de OpenAI. Es el más caro.',
    brief: 'lo más avanzado',
    chat: 'gpt-6.3-astra',
    docs: 'gpt-6.2-sol',
    review: 'gpt-6.3-astra',
  },
})

export const DEFAULT_AI_MODE: AiMode = 'equilibrado'

export const isAiMode = (v: unknown): v is AiMode => AI_MODES.includes(v as AiMode)

/** «gpt-6.1-terra» → «GPT-6.1 Terra»; los que no llevan nombre propio, «GPT-5.4 mini» */
export function aiModelLabel(id: string) {
  const [, version, name] = /^gpt-(\d+(?:\.\d+)?)(?:-([a-z]+))?/.exec(id) ?? []
  if (!version) return id
  if (!name) return `GPT-${version}`
  return `GPT-${version} ${/^(mini|nano|pro)$/.test(name) ? name : name[0]!.toUpperCase() + name.slice(1)}`
}

export interface AiModeEstimate {
  id: AiMode
  /** Coste al mes con el uso real de los últimos 30 días; null si aún no hay uso */
  usd: number | null
  eur: number | null
}

export interface AiModesReport {
  /** Lo que costó de verdad ese mismo uso */
  actual: { usd: number, eur: number | null } | null
  estimates: AiModeEstimate[]
}
