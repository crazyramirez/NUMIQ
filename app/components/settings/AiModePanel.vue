<script setup lang="ts">
import type { AiMode, AiModesReport } from '#shared/utils/ai-models'
import { AI_MODE_INFO, AI_MODES, aiModelLabel, DEFAULT_AI_MODE } from '#shared/utils/ai-models'

/** Modo de IA: qué modelos usa NUMIQ y cuánto cuestan. Lo elige quien pone la clave; los demás lo ven */
const props = defineProps<{ status: { source: 'own' | 'owner' | null, ownerName: string | null, mode: AiMode | null } }>()
const emit = defineEmits<{ changed: [] }>()

const toast = useToast()
const editable = computed(() => props.status.source === 'own' && !!props.status.mode)
const { data } = await useFetch<AiModesReport>('/api/ai/modes', { lazy: true, immediate: editable.value })

const choice = ref<AiMode | null>(props.status.mode)
watch(() => props.status.mode, m => (choice.value = m))
const saving = ref(false)

const money = (m: { usd: number | null, eur: number | null } | null | undefined) =>
  m?.usd == null ? null : m.eur == null ? aiMoney(m.usd, 'usd') : aiMoney(m.eur, 'eur')

const options = computed(() => AI_MODES.map((id) => {
  const info = AI_MODE_INFO[id]
  return { id, ...info, models: [`Asistente ${aiModelLabel(info.chat)}`, `Documentos ${aiModelLabel(info.docs)}`], cost: money(data.value?.estimates.find(e => e.id === id)) }
}))

async function choose(mode: AiMode) {
  if (saving.value || mode === props.status.mode) return
  choice.value = mode
  saving.value = true
  try {
    await $fetch('/api/ai/mode', { method: 'PUT', body: { mode } })
    emit('changed')
    toast.success(`Modo ${AI_MODE_INFO[mode].label}`, 'Se usa desde la próxima pregunta o documento')
  }
  catch (err) {
    choice.value = props.status.mode
    toast.error('No se pudo cambiar el modo', errorMessage(err))
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <UiCard>
    <h2 id="ai-mode-t" class="section-title">Modo de la IA</h2>
    <template v-if="editable">
      <p class="muted sub">Decide qué modelos de OpenAI usa NUMIQ con tu clave y cuánto gastan. Puedes cambiarlo cuando quieras.</p>
      <div class="modes" role="radiogroup" aria-labelledby="ai-mode-t" :aria-busy="saving">
        <label v-for="o in options" :key="o.id" class="mode" :class="{ on: choice === o.id }">
          <input type="radio" name="ai-mode" class="sr" :value="o.id" :checked="choice === o.id" :disabled="saving" @change="choose(o.id)">
          <span class="top">
            <Icon :name="o.icon" class="ic" aria-hidden="true" />
            <strong class="name">{{ o.label }}</strong>
            <UiBadge v-if="o.id === DEFAULT_AI_MODE" tone="brand" size="sm">Recomendado</UiBadge>
            <Icon :name="choice === o.id ? 'ph:check-circle-fill' : 'ph:circle'" class="mark" aria-hidden="true" />
          </span>
          <span class="txt">{{ o.text }}</span>
          <span class="models"><span v-for="m in o.models" :key="m">{{ m }}</span></span>
          <span v-if="o.cost" class="cost"><strong class="tnum">≈ {{ o.cost }}</strong> al mes con tu uso</span>
        </label>
      </div>
      <p v-if="data?.actual" class="note"><Icon name="ph:info" aria-hidden="true" /><span>Estimado con lo que has usado la IA en los últimos 30 días, que te costó {{ money(data.actual) }}. Si los importes de una factura no cuadran, se relee con un modelo superior.</span></p>
    </template>
    <p v-else-if="status.mode" class="muted sub">Usas el modo <strong>{{ AI_MODE_INFO[status.mode].label }}</strong>, que ha elegido {{ status.ownerName ?? 'quien pone la clave' }}. Solo puede cambiarlo quien pone la clave de OpenAI.</p>
    <p v-else class="muted sub">Quien administra este servidor ha fijado los modelos de IA.</p>
  </UiCard>
</template>

<style scoped>
.sub {
  margin-top: 4px;
  font-size: var(--text-sm);
}

.modes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: var(--s-3);
  margin-top: var(--s-4);
}

.mode {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: var(--s-4);
  cursor: pointer;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
}

.mode:hover {
  border-color: var(--border-strong);
}

.mode.on {
  background: var(--brand-soft);
  border-color: var(--brand);
  box-shadow: inset 0 0 0 1px var(--brand);
}

.mode:focus-within:has(:focus-visible) {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}

.sr {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.top {
  display: flex;
  align-items: center;
  gap: var(--s-2);
}

.ic {
  flex: none;
  width: 20px;
  height: 20px;
  color: var(--text-2);
}

.on .ic,
.on .mark {
  color: var(--brand);
}

.name {
  font-weight: 650;
}

.mark {
  flex: none;
  width: 20px;
  height: 20px;
  margin-left: auto;
  color: var(--text-3);
}

.txt {
  font-size: var(--text-sm);
  color: var(--text-2);
}

.models {
  display: flex;
  flex-wrap: wrap;
  gap: 2px var(--s-3);
  font-size: var(--text-xs);
  color: var(--text-3);
}

.cost {
  padding-top: 4px;
  margin-top: auto;
  font-size: var(--text-sm);
  color: var(--text-2);
}

.cost strong {
  font-weight: 650;
  color: var(--text);
}

.note {
  display: flex;
  gap: 6px;
  margin-top: var(--s-4);
  font-size: var(--text-xs);
  color: var(--text-3);
}

.note svg,
.note .iconify {
  flex: none;
  width: 15px;
  height: 15px;
  margin-top: 1px;
}
</style>
