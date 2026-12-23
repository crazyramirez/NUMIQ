/**
 * Formularios en ventana: al cerrar por fuera, con Esc o con la X se pregunta antes de perder lo escrito.
 *
 *   const { mark, quiet, beforeClose } = useDiscardGuard(open, () => form.value)
 *   <UiModal v-model="open" :before-close="beforeClose">
 *
 * `mark()` fija el punto de partida cuando el formulario ya está relleno (listas, datos leídos, valores por
 * defecto). Lo que la app rellena sola más tarde va dentro de `quiet()`, para que no cuente como cambio del usuario.
 */
export function useDiscardGuard(open: Ref<boolean | undefined>, snapshot: () => unknown) {
  const { confirm } = useConfirm()
  let base: string | null = null

  const dirty = () => !!open.value && base !== null && JSON.stringify(snapshot()) !== base

  function mark() {
    const now = base = JSON.stringify(snapshot())
    // Los automatismos del formulario (código postal → provincia…) rellenan algo más en la siguiente pasada
    nextTick(() => {
      if (base === now) base = JSON.stringify(snapshot())
    })
  }

  /** Se va a cargar otra ficha en la misma ventana: hasta el próximo `mark()` no hay nada que descartar */
  function clear() {
    base = null
  }

  function quiet(fill: () => void) {
    const touched = dirty()
    fill()
    if (base !== null && !touched) mark()
  }

  // Cerrada, ya no hay nada que perder; al volver a abrir se marca de nuevo
  watch(open, clear, { flush: 'sync' })

  useUnsavedGuard(dirty)

  return {
    mark,
    quiet,
    clear,
    dirty,
    beforeClose: async () => !dirty() || await confirm({
      title: '¿Descartar los cambios?',
      body: 'Lo que has escrito no se ha guardado y se perderá.',
      confirmLabel: 'Descartar',
      cancelLabel: 'Seguir editando',
      danger: true,
    }),
  }
}
