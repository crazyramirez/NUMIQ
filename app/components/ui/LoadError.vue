<script setup lang="ts">
/** No se han podido leer los datos: que un fallo de red no parezca una cuenta vacía. Va antes que el estado vacío */
import UiCard from './Card.vue'

withDefaults(defineProps<{
  error?: unknown
  title?: string
  loading?: boolean
  compact?: boolean
  /** Dentro de una tarjeta que ya existe (la lista): sin tarjeta propia */
  bare?: boolean
}>(), { title: 'No hemos podido cargar los datos' })
const emit = defineEmits<{ retry: [] }>()
</script>

<template>
  <component :is="bare ? 'div' : UiCard" role="alert">
    <UiEmpty icon="ph:cloud-warning" :title="title" :text="errorMessage(error)" :compact="compact">
      <UiButton icon="ph:arrow-clockwise" :loading="loading" @click="emit('retry')">Reintentar</UiButton>
      <slot />
    </UiEmpty>
  </component>
</template>
