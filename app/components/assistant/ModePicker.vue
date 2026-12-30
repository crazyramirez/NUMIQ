<script setup lang="ts">
import type { MenuItem } from '~/components/ui/Menu.vue'
import type { AiModeStatus } from '~/composables/useAiMode'

/** Modo de la IA en la cabecera del chat: se ve cuál está puesto y se cambia sin salir de la conversación */
const props = defineProps<{ status: AiModeStatus }>()
const emit = defineEmits<{ changed: [] }>()

const { choice, editable, options, saving, choose } = useAiMode(() => props.status, () => emit('changed'))
const current = computed(() => options.value.find(o => o.id === choice.value))

const items = computed<MenuItem[]>(() => [
  { heading: 'Modo de la IA', hint: editable.value && current.value?.cost ? 'al mes con tu uso' : undefined },
  ...(editable.value
    ? options.value.map((o): MenuItem => ({
        label: o.label,
        icon: o.icon,
        badge: o.recommended ? 'Recomendado' : undefined,
        sub: `${o.chatModel} · ${o.brief}`,
        hint: o.cost ? `≈ ${o.cost}` : undefined,
        radio: true,
        active: o.id === choice.value,
        onClick: () => choose(o.id),
      }))
    : [{ note: `Usas el modo ${current.value?.label}, con ${current.value?.chatModel}. Lo elige ${props.status.ownerName ?? 'otra persona'}, que pone la clave de OpenAI.` }]),
  { divider: true },
  { label: 'Ver modelos y coste', icon: 'ph:chart-bar', to: '/ajustes?s=ia' },
])
</script>

<template>
  <UiMenu v-if="current" :items="items" :width="362">
    <template #default="{ open, toggle }">
      <button type="button" class="mode-b" :class="{ open }" :aria-label="`Modo de la IA: ${current.label}`" :title="`Modo de la IA: ${current.label} (${current.chatModel})`" :aria-busy="saving || undefined" @click="toggle">
        <span v-if="saving" class="spinner" aria-hidden="true" />
        <Icon v-else :name="current.icon" class="m-ic" aria-hidden="true" />
        <span>{{ current.label }}</span>
        <Icon name="ph:caret-down" class="m-caret" aria-hidden="true" />
      </button>
    </template>
  </UiMenu>
</template>

<style scoped>
.mode-b {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  font-size: var(--text-sm);
  font-weight: 560;
  color: var(--text-2);
  white-space: nowrap;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-full);
  transition: background var(--t-fast), border-color var(--t-fast), color var(--t-fast);
}

.mode-b:hover,
.mode-b.open {
  color: var(--text);
  background: var(--surface-hover);
  border-color: var(--border-strong);
}

.m-ic {
  width: 16px;
  height: 16px;
  color: var(--brand-text);
}

.m-caret {
  width: 12px;
  height: 12px;
  color: var(--text-3);
  transition: transform var(--t-fast);
}

.open .m-caret {
  transform: rotate(180deg);
}

.spinner {
  width: 14px;
  height: 14px;
}

@media (max-width: 640px) {
  .mode-b {
    height: 28px;
    padding: 0 9px 0 7px;
  }
}
</style>
