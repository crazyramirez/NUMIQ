<script setup lang="ts">
/**
 * Diálogo modal o panel lateral (`side`). Cierra con Esc y con clic fuera; el tabulador no sale de él
 * y al cerrarse devuelve el foco al elemento que lo abrió.
 */
const props = withDefaults(defineProps<{
  title?: string
  subtitle?: string
  /** Nombre para lectores de pantalla cuando el título va en la ranura `head` o en el cuerpo */
  label?: string
  size?: 'sm' | 'md' | 'lg' | 'xl'
  /** Panel lateral derecho en lugar de diálogo centrado */
  side?: boolean
  /** Impide cerrar por fuera (formularios con cambios) */
  persistent?: boolean
  /** En pantallas táctiles, no enfocar un campo al abrir (el teclado taparía lo que hay que ver primero) */
  noTouchKeyboard?: boolean
  /** Se consulta al cerrar por fuera, con Esc o con la X (p. ej. «¿Descartar los cambios?»): false lo deja abierto */
  beforeClose?: () => boolean | Promise<boolean>
}>(), { size: 'md' })

const open = defineModel<boolean>({ default: false })
const panel = ref<HTMLElement>()
let lastFocus: HTMLElement | null = null
const self = Symbol('modal')
// Posición en la pila: el último abierto queda encima aunque su Teleport esté antes en el DOM
// (AppConfirm se monta al arrancar y si no quedaría detrás del modal desde el que se pide)
const depth = ref(0)

let asking = false
async function dismiss() {
  if (asking) return
  if (props.beforeClose) {
    asking = true
    try {
      if (!(await props.beforeClose())) return
    }
    finally {
      asking = false
    }
  }
  open.value = false
}

function close() {
  if (!props.persistent) dismiss()
}

// Modales anidados (p. ej. nuevo proveedor dentro de un gasto): Esc cierra solo el de arriba.
// Entre un listener y otro Vue ya ha sacado de la pila al que se cerró: defaultPrevented marca la tecla como atendida
function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || !open.value || modalStack.at(-1) !== self) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    dismiss()
  }
  else if (e.key === 'Tab' && !onTop(document.activeElement)) trapFocus(e, panel.value)
}

/** El foco está en algo que flota por encima (lista, menú, periodo, visor, bloqueo, avisos): el tabulador es suyo */
function onTop(el: Element | null) {
  if (!el || el === document.body || panel.value?.contains(el) || el.closest('[data-modal]')) return false
  return !el.closest('#__nuxt') || !!el.closest('.toasts')
}

function release() {
  const i = modalStack.indexOf(self)
  if (i >= 0) modalStack.splice(i, 1)
  if (!modalStack.length) document.documentElement.style.overflow = ''
}

// Foco inicial: primero el campo marcado con autofocus aunque haya botones antes (p. ej. «Rellenar con IA»);
// si no hay, el primero del cuerpo (nunca un botón del pie)
const FOCUSABLE = 'input:not([type=hidden]):not([tabindex="-1"]), select, textarea, button:not([tabindex="-1"])'
let watcher: MutationObserver | null = null

function focusFirst() {
  const p = panel.value
  if (!p) return
  if (props.noTouchKeyboard && window.matchMedia('(hover: none)').matches) {
    p.focus()
    return
  }
  const target = p.querySelector<HTMLElement>('[autofocus]') ?? p.querySelector<HTMLElement>(`.body :is(${FOCUSABLE})`)
  ;(target ?? p).focus()
  // Formularios que cargan sus datos: cuando aparece el campo con autofocus, se le pasa el foco
  if (!p.querySelector('[autofocus]')) {
    watcher = new MutationObserver(() => {
      const el = p.querySelector<HTMLElement>('[autofocus]')
      if (!el) return
      if (document.activeElement === p || !p.contains(document.activeElement)) el.focus()
      stopWatching()
    })
    watcher.observe(p, { childList: true, subtree: true })
  }
}

function stopWatching() {
  watcher?.disconnect()
  watcher = null
}

// Teclado del móvil: el navegador no encoge la pantalla, solo la parte visible. El fondo se ajusta a esa
// parte para que la hoja inferior quede siempre encima del teclado
const keyboard = ref<{ top: number, height: number } | null>(null)
function syncViewport() {
  const v = window.visualViewport
  keyboard.value = v && window.innerHeight - v.height > 80 ? { top: v.offsetTop, height: v.height } : null
}
function watchViewport(on: boolean) {
  const v = window.visualViewport
  if (!v) return
  const method = on ? 'addEventListener' : 'removeEventListener'
  v[method]('resize', syncViewport)
  v[method]('scroll', syncViewport)
  if (on) syncViewport()
  else keyboard.value = null
}
const overlayStyle = computed(() => ({
  '--depth': depth.value,
  ...(keyboard.value ? { top: `${keyboard.value.top}px`, bottom: 'auto', height: `${keyboard.value.height}px`, '--visible-h': `${keyboard.value.height}px` } : {}),
}))

async function onOpen() {
  if (modalStack.includes(self)) return
  watchViewport(true)
  lastFocus = document.activeElement as HTMLElement
  depth.value = modalStack.push(self)
  document.documentElement.style.overflow = 'hidden'
  await nextTick()
  if (open.value) focusFirst()
}

function onClose() {
  watchViewport(false)
  stopWatching()
  release()
  lastFocus?.focus?.()
  lastFocus = null
}

watch(open, v => (v ? onOpen() : onClose()))

onMounted(() => {
  window.addEventListener('keydown', onKey)
  // Montado ya abierto (`v-if` con el modal a la vista): sin esto no bloquearía el fondo ni cerraría con Esc
  if (open.value) onOpen()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  if (modalStack.includes(self)) onClose()
})
</script>

<script lang="ts">
const modalStack: symbol[] = []
</script>

<template>
  <Teleport to="body">
    <Transition :name="side ? 'sheet' : 'dialog'" appear>
      <div v-if="open" class="overlay" :class="{ side, kb: !!keyboard }" :style="overlayStyle" @mousedown.self="close">
        <div ref="panel" class="panel" :class="`w-${size}`" data-modal role="dialog" aria-modal="true" :aria-label="label ?? title" tabindex="-1">
          <header v-if="title || $slots.head" class="head">
            <div class="grow">
              <slot name="head">
                <h2 class="title">{{ title }}</h2>
                <p v-if="subtitle" class="subtitle">{{ subtitle }}</p>
              </slot>
            </div>
            <UiButton class="x" variant="ghost" size="sm" square icon="ph:x" aria-label="Cerrar" @click="dismiss" />
          </header>
          <div class="body"><slot /></div>
          <footer v-if="$slots.footer" class="foot ui-modal-foot"><slot name="footer" /></footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: calc(var(--z-modal) + var(--depth, 0));
  display: grid;
  /* Pista limitada al ancho de la pantalla: un texto largo sin cortes no ensancha el diálogo */
  grid-template-columns: minmax(0, 1fr);
  place-items: center;
  padding: var(--s-4);
  background: var(--overlay);
  backdrop-filter: blur(3px);
}

.panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: calc(100dvh - 2 * var(--s-4));
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-2xl);
  box-shadow: var(--shadow-xl);
  outline: none;
}

.w-sm { max-width: 420px; }
.w-md { max-width: 560px; }
.w-lg { max-width: 760px; }
.w-xl { max-width: 1000px; }

.head {
  display: flex;
  align-items: flex-start;
  gap: var(--s-3);
  padding: var(--s-5) var(--s-5) var(--s-4) var(--s-6);
  border-bottom: 1px solid var(--border-subtle);
}

.title {
  font-size: var(--text-lg);
  font-weight: 650;
}

.subtitle {
  margin-top: 3px;
  color: var(--text-3);
  font-size: var(--text-sm);
}

.body {
  flex: 1;
  overflow-y: auto;
  padding: var(--s-6);
}

.foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--s-2);
  padding: var(--s-4) var(--s-6);
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-2);
  border-radius: 0 0 var(--r-2xl) var(--r-2xl);
}

/* Panel lateral */
.side {
  /* Fila del alto de la pantalla: sin esto el panel crece con su contenido y el cuerpo no hace scroll */
  grid-template-rows: minmax(0, 1fr);
  place-items: stretch end;
  padding: var(--s-2);
}

.side .panel {
  height: 100%;
  min-height: 0;
  max-height: none;
  border-radius: var(--r-xl);
}

.side .foot {
  border-radius: 0 0 var(--r-xl) var(--r-xl);
}

/* El panel lateral tiene todo el alto: algo más ancho para que etiquetas y ayudas no se partan */
.side .w-md { max-width: 720px; }

.dialog-enter-active,
.sheet-enter-active {
  transition: opacity var(--t-base) var(--ease-out);
}

.dialog-leave-active,
.sheet-leave-active {
  transition: opacity 140ms var(--ease-in);
}

.dialog-enter-active .panel {
  transition: transform var(--t-slow) var(--ease-spring), opacity var(--t-base) var(--ease-out);
}

.sheet-enter-active .panel {
  transition: transform var(--t-slow) var(--ease-out);
}

.sheet-leave-active .panel,
.dialog-leave-active .panel {
  transition: transform 140ms var(--ease-in), opacity 140ms var(--ease-in);
}

.dialog-enter-from,
.dialog-leave-to,
.sheet-enter-from,
.sheet-leave-to {
  opacity: 0;
}

.dialog-enter-from .panel {
  transform: translateY(10px) scale(0.97);
}

.dialog-leave-to .panel {
  transform: scale(0.98);
}

.sheet-enter-from .panel,
.sheet-leave-to .panel {
  transform: translateX(32px);
}

@media (max-width: 640px) {
  .overlay:not(.side) {
    place-items: end stretch;
    padding: 0;
  }

  .overlay:not(.side) .panel {
    max-height: 92dvh;
    transition: max-height 0.15s;
    border-radius: var(--r-2xl) var(--r-2xl) 0 0;
    padding-bottom: env(safe-area-inset-bottom);
  }

  /* Con el teclado abierto: la hoja ocupa lo visible y su pie queda pegado al teclado */
  .overlay.kb:not(.side) .panel {
    max-height: calc(var(--visible-h) - 8px);
    padding-bottom: 0;
  }

  .side {
    padding: 0;
  }

  .side .panel {
    border-radius: 0;
  }

  .body {
    padding: var(--s-4);
  }

  .dialog-enter-from .panel {
    transform: translateY(40px);
  }
}
</style>

<style>
/*
 * Pie en el móvil: si además de Cancelar y la acción principal hay otras (Eliminar, Hacer
 * recurrente…), esas van en una fila encima y las dos últimas abajo, sin salirse por la izquierda.
 * Sin scoped: los botones vienen por el slot y el :has() mira a los hijos del pie.
 */
@media (max-width: 640px) {
  .ui-modal-foot {
    flex-wrap: wrap;
    padding-inline: var(--s-4);
  }

  .ui-modal-foot:has(> :not(.spacer) ~ :nth-last-child(2))::after {
    content: '';
    flex-basis: 100%;
    order: 1;
  }

  .ui-modal-foot:has(> :not(.spacer) ~ :nth-last-child(2)) > :nth-last-child(-n + 2) {
    order: 2;
    flex: 1 1 auto;
    margin-top: var(--s-2);
  }
}
</style>
