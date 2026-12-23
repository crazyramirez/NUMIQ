<script setup lang="ts">
/** El listado llega al máximo que devuelve el servidor: que se sepa que hay más y que los totales no los cuentan */
defineProps<{ count: number }>()
</script>

<template>
  <p v-if="count >= LIST_LIMIT" class="limit" role="status">
    <Icon name="ph:info" aria-hidden="true" />
    <span>Se muestran solo los {{ num(LIST_LIMIT) }} más recientes, también en los totales. Elige un periodo más corto para verlo todo.</span>
  </p>
</template>

<style scoped>
.limit {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: var(--s-4);
  font-size: var(--text-sm);
  color: var(--text-3);
}

.limit :deep(svg) {
  flex: none;
}
</style>
