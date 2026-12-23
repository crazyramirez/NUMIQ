const guards = new Set<() => boolean>()

/** ¿Hay algo sin guardar en lo que se está editando ahora? */
export const hasUnsavedChanges = () => [...guards].some(dirty => dirty())

/** El usuario ya ha aceptado perderlo: que no se lo vuelva a preguntar el navegador */
export const discardUnsavedChanges = () => guards.clear()

/**
 * Aviso del navegador al recargar o cerrar la pestaña con cambios sin guardar. Salir a otra pantalla de la
 * app es cosa de cada página (`onBeforeRouteLeave`) o de la ventana (`useDiscardGuard`).
 */
export function useUnsavedGuard(dirty: MaybeRefOrGetter<boolean>) {
  const check = () => toValue(dirty)
  // En el escritorio no hay diálogo del navegador: la ventana se quedaría sin cerrar y sin explicación
  const { desktop } = useDesktop()

  function onUnload(e: BeforeUnloadEvent) {
    if (guards.has(check) && check()) e.preventDefault()
  }

  onMounted(() => {
    guards.add(check)
    if (!desktop) window.addEventListener('beforeunload', onUnload)
  })
  onBeforeUnmount(() => {
    guards.delete(check)
    window.removeEventListener('beforeunload', onUnload)
  })
}
