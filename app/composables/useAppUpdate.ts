/** «build de antes → build nuevo» al actualizar: la página que arranca sabe si la actualización ha llegado */
export const UPDATED_KEY = 'numiq-updated'

/**
 * Nueva versión publicada. Tras un despliegue, las pestañas abiertas siguen con el código anterior hasta
 * recargar: el plugin app-update la detecta y AppToasts muestra el aviso «Actualizar».
 */
export function useAppUpdate() {
  const state = useState('appUpdate', () => ({ latest: '', dismissed: '', failed: '' }))
  const buildId = useRuntimeConfig().app.buildId

  // Si ya se recargó por esta versión y no llegó, insistir solo repetiría la recarga: se espera a la siguiente
  const available = computed(() => !!state.value.latest && state.value.latest !== buildId && state.value.latest !== state.value.failed)

  function apply(path?: string) {
    try {
      sessionStorage.setItem(UPDATED_KEY, `${buildId} ${state.value.latest}`)
    }
    catch {
      // Sin sessionStorage: se actualiza igual, sin el aviso de confirmación
    }
    if (path) window.location.assign(path)
    else window.location.reload()
  }

  return {
    state,
    available,
    // Cerrado el aviso, no vuelve hasta que se publique otra versión
    visible: computed(() => available.value && state.value.latest !== state.value.dismissed),
    dismiss: () => (state.value = { ...state.value, dismissed: state.value.latest }),
    apply,
  }
}
