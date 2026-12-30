import type { MaybeRefOrGetter } from 'vue'
import type { AiMode, AiModesReport } from '#shared/utils/ai-models'
import { AI_MODE_INFO, AI_MODES, aiModelLabel, DEFAULT_AI_MODE } from '#shared/utils/ai-models'

/** De quién es la clave que se usa y con qué modo (de /api/ai/status) */
export interface AiModeStatus {
  source?: 'own' | 'owner' | null
  ownerName?: string | null
  /** null: sin clave, o los modelos los fija el servidor */
  mode?: AiMode | null
}

/**
 * Modo de IA: el elegido, lo que costaría cada uno con el uso real y cómo cambiarlo. Lo elige quien pone la
 * clave; los demás solo lo ven. Lo usan Ajustes → Inteligencia artificial y la cabecera del asistente.
 */
export function useAiMode(status: MaybeRefOrGetter<AiModeStatus | null | undefined>, changed: () => unknown) {
  const toast = useToast()
  const saved = computed(() => toValue(status)?.mode ?? null)
  const editable = computed(() => toValue(status)?.source === 'own' && !!saved.value)
  const { data: report, execute } = useFetch<AiModesReport>('/api/ai/modes', { lazy: true, immediate: false })
  watch(editable, v => v && execute(), { immediate: true })

  const choice = ref<AiMode | null>(saved.value)
  watch(saved, m => (choice.value = m))
  const saving = ref(false)

  const money = (m: { usd: number | null, eur: number | null } | null | undefined) =>
    m?.usd == null ? null : m.eur == null ? aiMoney(m.usd, 'usd') : aiMoney(m.eur, 'eur')

  const options = computed(() => AI_MODES.map((id) => {
    const info = AI_MODE_INFO[id]
    return {
      ...info,
      id,
      recommended: id === DEFAULT_AI_MODE,
      chatModel: aiModelLabel(info.chat),
      docsModel: aiModelLabel(info.docs),
      cost: money(report.value?.estimates.find(e => e.id === id)),
    }
  }))
  /** Lo que costó de verdad ese mismo uso */
  const actual = computed(() => money(report.value?.actual))

  async function choose(mode: AiMode) {
    if (saving.value || mode === saved.value) return
    choice.value = mode
    saving.value = true
    try {
      await $fetch('/api/ai/mode', { method: 'PUT', body: { mode } })
      await changed()
      toast.success(`Modo ${AI_MODE_INFO[mode].label}`, 'Se usa desde la próxima pregunta o documento')
    }
    catch (err) {
      choice.value = saved.value
      toast.error('No se pudo cambiar el modo', errorMessage(err))
    }
    finally {
      saving.value = false
    }
  }

  return { choice, editable, options, actual, saving, choose }
}
