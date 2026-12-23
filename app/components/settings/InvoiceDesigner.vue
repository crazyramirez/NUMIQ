<script setup lang="ts">
/**
 * Diseño de factura a medida: estructura, color, tipografía, logo y textos, con la vista previa
 * del PDF real (el mismo que reciben los clientes) actualizándose mientras se edita.
 */
const props = defineProps<{ canEdit: boolean }>()
const emit = defineEmits<{ saved: [accent: string] }>()
const toast = useToast()
const { confirm } = useConfirm()

const { data, error, status, refresh } = await useFetch<{ design: InvoiceDesign, logoUrl: string | null, signatureImageUrl: string | null, signatureTokens: Record<string, string> }>('/api/invoice-design')
const saved = ref<InvoiceDesign>(normalizeDesign(data.value?.design))
const d = reactive<InvoiceDesign>({ ...saved.value })
const logoUrl = ref(data.value?.logoUrl ?? null)
const dirty = computed(() => JSON.stringify(d) !== JSON.stringify(saved.value))

// Sin el diseño leído, lo que hay en pantalla son los valores por defecto: ni se enseñan ni se guardan
const loaded = ref(!!data.value)
watch(data, (v) => {
  if (loaded.value || !v) return
  saved.value = normalizeDesign(v.design)
  Object.assign(d, saved.value)
  logoUrl.value = v.logoUrl
  sigImageUrl.value = v.signatureImageUrl ?? null
  loaded.value = true
  renderPreview()
})

const LAYOUTS: Array<{ value: DesignLayout, label: string, hint: string }> = [
  { value: 'modern', label: 'Moderna', hint: 'Limpia, con franja de color' },
  { value: 'classic', label: 'Clásica', hint: 'Centrada y enmarcada' },
  { value: 'minimal', label: 'Minimalista', hint: 'Aire y líneas finas' },
  { value: 'bold', label: 'Impacto', hint: 'Cabecera a todo color' },
]
const COLORS = ['#4f46e5', '#7c3aed', '#0369a1', '#0f766e', '#15803d', '#c2410c', '#be123c', '#111827']
const DENSITIES: Array<{ value: DesignDensity, label: string, hint: string, size: number }> = [
  { value: 'normal', label: 'Normal', hint: 'Más aire entre bloques', size: 22 },
  { value: 'compact', label: 'Compacto', hint: 'Más contenido por página', size: 17 },
]
const FONTS: Array<{ value: DesignFont, label: string, hint: string }> = [
  { value: 'Inter', label: 'Inter', hint: 'Neutra y precisa' },
  { value: 'Manrope', label: 'Manrope', hint: 'Geométrica y moderna' },
  { value: 'Lora', label: 'Lora', hint: 'Serif elegante' },
]

// Forma de pago con la que empiezan facturas y presupuestos nuevos
const PAYMENT_DEFAULT_OPTIONS = [
  ...Object.entries(PAYMENT_METHODS).map(([value, label]) => ({ value, label })),
  { value: null, label: 'Sin forma de pago' },
]

// ─── Vista previa: el PDF real, regenerado con cada cambio ───────────────────
// Columnas de la tabla de conceptos
const LINE_COLUMN_OPTIONS: Array<{ value: LineColumnsMode, label: string, hint: string }> = [
  { value: 'auto', label: 'Automática', hint: 'Cantidad y precio solo si alguna cantidad no es 1; IVA solo si hay varios tipos' },
  { value: 'full', label: 'Completa', hint: 'Concepto, cantidad, precio, IVA e importe en todas las facturas' },
  { value: 'amount', label: 'Concepto e importe', hint: 'Cada concepto con su importe, sin cantidades ni IVA por línea' },
  { value: 'concept', label: 'Solo concepto', hint: 'Lista de conceptos; los importes, solo en el cuadro de totales' },
]

const previewKind = ref<'invoice' | 'quote'>('invoice')
const previewKindOptions = [
  { value: 'invoice', label: 'Factura' },
  { value: 'quote', label: 'Presupuesto' },
]

const previewUrl = ref<string | null>(null)
const viewer = useFileViewer()
const previewBytes = shallowRef<ArrayBuffer | null>(null)
const previewing = ref(false)
const previewError = ref<string | null>(null)
let seq = 0

async function renderPreview() {
  const mine = ++seq
  previewing.value = true
  previewError.value = null
  try {
    const blob = await $fetch<Blob>('/api/invoice-design/preview', {
      method: 'POST',
      query: { kind: previewKind.value },
      body: { ...d },
      responseType: 'blob',
    })
    if (mine !== seq) return
    const bytes = await blob.arrayBuffer()
    if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
    previewUrl.value = URL.createObjectURL(blob)
    previewBytes.value = bytes
  }
  catch (err) {
    if (mine === seq) previewError.value = errorMessage(err, 'No se pudo generar la vista previa')
  }
  finally {
    if (mine === seq) previewing.value = false
  }
}

const schedulePreview = useDebounceFn(renderPreview, 450)
watch(d, () => {
  if (!loaded.value) return
  schedulePreview()
  if (props.canEdit && dirty.value) {
    debouncedAutoSave()
  }
}, { deep: true })
watch(previewKind, renderPreview)
onMounted(() => {
  if (loaded.value) renderPreview()
})
onBeforeUnmount(() => {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewBytes.value = null
})

// ─── Logo ────────────────────────────────────────────────────────────────────
const fileInput = ref<HTMLInputElement>()
const uploading = ref(false)
const dragging = ref(false)

async function uploadLogo(file: File | undefined) {
  if (!file) return
  if (file.size > 2 * 1024 * 1024) {
    toast.error('El logo supera 2 MB', 'Prueba con un PNG o SVG más ligero.')
    return
  }
  uploading.value = true
  try {
    const body = new FormData()
    body.append('file', file)
    const r = await $fetch<{ logoUrl: string }>('/api/company/logo', { method: 'POST', body })
    logoUrl.value = r.logoUrl
    d.showLogo = true
    toast.success('Logo actualizado')
    renderPreview()
  }
  catch (err) {
    toast.error('No se pudo subir el logo', errorMessage(err))
  }
  finally {
    uploading.value = false
    if (fileInput.value) fileInput.value.value = ''
  }
}

function onDrop(e: DragEvent) {
  dragging.value = false
  if (props.canEdit) uploadLogo(e.dataTransfer?.files?.[0])
}

async function removeLogo() {
  if (!(await confirm({ title: '¿Quitar el logo?', body: 'Tus documentos mostrarán el nombre de la empresa en su lugar.', confirmLabel: 'Quitar', danger: true }))) return
  try {
    await $fetch('/api/company/logo', { method: 'DELETE' })
    logoUrl.value = null
    renderPreview()
  }
  catch (err) {
    toast.error('No se pudo quitar el logo', errorMessage(err))
  }
}

// ─── Guardar y Autoguardado ──────────────────────────────────────────────────
const saving = ref(false)
const autoSaving = ref(false)
const lastSaved = ref<Date | null>(null)

/** Los guardados van de uno en uno: así una respuesta lenta no pisa a otra más nueva */
let running: Promise<void> | null = null

async function save(silent: boolean | Event = false) {
  while (running) await running
  running = send(silent === true)
  try {
    await running
  }
  finally {
    running = null
  }
}

async function send(isSilent: boolean) {
  if (!props.canEdit || !loaded.value || !dirty.value) return
  saving.value = true
  if (isSilent) autoSaving.value = true
  // Lo que se envía ahora: si se sigue escribiendo mientras tanto, eso queda pendiente para el siguiente guardado
  const sent = JSON.parse(JSON.stringify(d)) as InvoiceDesign
  try {
    await $fetch('/api/invoice-design', { method: 'PUT', body: sent })
    saved.value = sent
    lastSaved.value = new Date()
    emit('saved', sent.accentColor)
    if (!isSilent) toast.success('Diseño guardado', 'Se aplica a todos tus PDF y correos desde ahora.')
    refresh()
  }
  catch (err) {
    if (!isSilent) toast.error('No se pudo guardar el diseño', errorMessage(err))
  }
  finally {
    saving.value = false
    autoSaving.value = false
  }
}

const debouncedAutoSave = useDebounceFn(() => {
  if (props.canEdit && dirty.value) {
    save(true)
  }
}, 600)

function reset() {
  Object.assign(d, saved.value)
}

function downloadPreview() {
  if (!previewUrl.value) return
  const a = document.createElement('a')
  a.href = previewUrl.value
  a.download = previewKind.value === 'quote' ? 'Vista-previa-presupuesto.pdf' : 'Vista-previa-factura.pdf'
  a.click()
}

const fontStyle = (f: DesignFont) => ({ fontFamily: f === 'Inter' ? 'var(--font-sans)' : `'${f}', serif` })

const emailTab = ref<'invoice' | 'quote'>('invoice')

const EMAIL_TOKENS = [
  { k: '{cliente}', l: 'Cliente' },
  { k: '{numero}', l: 'Nº doc.' },
  { k: '{importe}', l: 'Importe' },
  { k: '{vencimiento}', l: 'Vencimiento' },
  { k: '{empresa}', l: 'Empresa' },
]

function insertToken(kind: 'invoice' | 'quote', token: string) {
  if (kind === 'invoice') {
    const cur = d.defaultEmailMessage ?? ''
    d.defaultEmailMessage = `${cur}${cur && !/\s$/.test(cur) ? ' ' : ''}${token}`
  }
  else {
    const cur = d.defaultEmailMessageQuote ?? ''
    d.defaultEmailMessageQuote = `${cur}${cur && !/\s$/.test(cur) ? ' ' : ''}${token}`
  }
}

// ✨ IA en los textos por defecto: quién factura (para el tono) y cómo cobra
function designAiContext() {
  return {
    empresa: sigTokens.value.empresa || null,
    forma_de_pago_habitual: d.paymentMethod ? PAYMENT_METHODS[d.paymentMethod] ?? null : null,
    texto_de_pago: d.paymentText || null,
  }
}

// ─── Firma de los correos ────────────────────────────────────────────────────
const SIGNATURE_TOKENS = [
  { k: '{empresa}', l: 'Nombre comercial' },
  { k: '{razon_social}', l: 'Razón social' },
  { k: '{nif}', l: 'NIF' },
  { k: '{web}', l: 'Web' },
  { k: '{email}', l: 'Email' },
  { k: '{telefono}', l: 'Teléfono' },
  { k: '{direccion}', l: 'Dirección' },
]
const SIGNATURE_SIZES = [
  { value: 'sm', label: 'Pequeña' },
  { value: 'md', label: 'Mediana' },
  { value: 'lg', label: 'Grande' },
]
const SIGNATURE_LAYOUTS = [
  { value: 'below', label: 'Debajo del texto' },
  { value: 'left', label: 'A la izquierda' },
]
const sigTokens = computed(() => data.value?.signatureTokens ?? {})
// Vista previa con los datos de la empresa (el HTML sale de bloques, con todo el texto escapado)
const sigHtml = computed(() => richToHtml(renderSignature(d.emailSignature, sigTokens.value)))
const sigBox = computed(() => SIGNATURE_IMAGE_BOX[d.emailSignatureImageSize])
const sigImageUrl = ref(data.value?.signatureImageUrl ?? null)
const sigInput = ref<HTMLInputElement>()
const sigUploading = ref(false)

/** Cada campo, en su propia línea al final */
function insertSignatureToken(token: string) {
  d.emailSignature = [...(d.emailSignature ?? []), { k: 'p', c: [{ t: token }] }]
}

/** Plantilla con los datos de la empresa (las líneas sin dato no se muestran) */
function fillSignature() {
  const line = (t: string, b = false): RichBlock => ({ k: 'p', c: [{ t, ...(b ? { b } : {}) }] })
  d.emailSignature = [line('Un saludo'), line(''), line('{empresa}', true), line('{web}'), line('{email}'), line('{telefono}')]
}

/** SVG → PNG nítido (Gmail y Outlook no muestran SVG), con el doble de la medida mayor de la firma */
async function svgToPng(svg: Blob): Promise<Blob> {
  const text = await svg.text()
  const box = text.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
  const ratio = box ? Number(box[1]) / Number(box[2]) : 0
  const img = new Image()
  img.src = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }))
  try {
    await img.decode()
    const r = ratio || (img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 2)
    const max = SIGNATURE_IMAGE_BOX.lg
    const w = Math.round(Math.min(max.w, max.h * r) * 2)
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: Math.round(w / r) })
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((ok, ko) => canvas.toBlob(b => (b ? ok(b) : ko(new Error('No se pudo convertir el SVG'))), 'image/png'))
  }
  finally {
    URL.revokeObjectURL(img.src)
  }
}

async function uploadSignatureImage(file: Blob | undefined, fromLogo = false) {
  sigUploading.value = true
  try {
    if (fromLogo && logoUrl.value) file = await $fetch<Blob>(logoUrl.value, { responseType: 'blob' })
    if (!file) return
    if (file.type === 'image/svg+xml') file = await svgToPng(file)
    if (file.size > 1024 * 1024) {
      toast.error('La imagen supera 1 MB', 'Prueba con un PNG o JPG más ligero.')
      return
    }
    const body = new FormData()
    body.append('file', file, file instanceof File ? file.name : 'firma.png')
    const r = await $fetch<{ imageUrl: string }>('/api/company/email-signature', { method: 'POST', body })
    sigImageUrl.value = r.imageUrl
    toast.success('Imagen de la firma actualizada')
  }
  catch (err) {
    toast.error('No se pudo guardar la imagen', errorMessage(err))
  }
  finally {
    sigUploading.value = false
    if (sigInput.value) sigInput.value.value = ''
  }
}

async function removeSignatureImage() {
  if (!(await confirm({ title: '¿Quitar la imagen de la firma?', body: 'Tus correos llevarán solo el texto de la firma.', confirmLabel: 'Quitar', danger: true }))) return
  try {
    await $fetch('/api/company/email-signature', { method: 'DELETE' })
    sigImageUrl.value = null
  }
  catch (err) {
    toast.error('No se pudo quitar la imagen', errorMessage(err))
  }
}
</script>

<template>
  <UiLoadError v-if="!loaded" title="No hemos podido cargar el diseño" :error="error" :loading="status === 'pending'" @retry="refresh()" />
  <div v-else class="designer">
    <div class="controls">
      <UiCard title="Estructura" subtitle="La base de tus facturas y presupuestos" icon="ph:layout">
        <div class="layouts" role="radiogroup" aria-label="Estructura">
          <button
            v-for="l in LAYOUTS"
            :key="l.value"
            type="button"
            role="radio"
            :aria-checked="d.layout === l.value"
            class="layout"
            :class="{ on: d.layout === l.value }"
            :disabled="!canEdit"
            :style="{ '--a': d.accentColor }"
            @click="d.layout = l.value"
          >
            <span class="thumb" :class="`t-${l.value}`" aria-hidden="true">
              <i class="t-band" /><i class="t-bar" /><i class="t-title" /><i class="t-rule" />
              <i class="t-row" /><i class="t-row" /><i class="t-row" /><i class="t-total" />
            </span>
            <span class="l-name">{{ l.label }}</span>
            <span class="l-hint">{{ l.hint }}</span>
          </button>
        </div>
      </UiCard>

      <UiCard title="Color y tipografía" icon="ph:palette">
        <div class="stack gap-4">
          <div class="field">
            <span class="label">Color de acento</span>
            <div class="swatches">
              <button
                v-for="c in COLORS"
                :key="c"
                type="button"
                class="sw"
                :class="{ on: d.accentColor.toLowerCase() === c }"
                :style="{ background: c }"
                :aria-label="`Color ${c}`"
                :disabled="!canEdit"
                @click="d.accentColor = c"
              >
                <Icon v-if="d.accentColor.toLowerCase() === c" name="ph:check-bold" :style="{ color: onColor(c) }" />
              </button>
              <label class="sw custom" :style="{ background: COLORS.includes(d.accentColor.toLowerCase()) ? undefined : d.accentColor }" title="Color personalizado">
                <Icon name="ph:eyedropper" :style="{ color: COLORS.includes(d.accentColor.toLowerCase()) ? undefined : onColor(d.accentColor) }" />
                <input v-model="d.accentColor" type="color" :disabled="!canEdit" aria-label="Color personalizado">
              </label>
            </div>
          </div>
          <div class="field">
            <span class="label">Tipografía</span>
            <div class="fonts" role="radiogroup" aria-label="Tipografía">
              <button
                v-for="f in FONTS"
                :key="f.value"
                type="button"
                role="radio"
                :aria-checked="d.font === f.value"
                class="font"
                :class="{ on: d.font === f.value }"
                :disabled="!canEdit"
                @click="d.font = f.value"
              >
                <span class="aa" :style="fontStyle(f.value)">Aa</span>
                <span class="f-name">{{ f.label }}</span>
                <span class="f-hint">{{ f.hint }}</span>
              </button>
            </div>
          </div>
          <div class="field">
            <span class="label">Tamaño de letra</span>
            <div class="fonts two" role="radiogroup" aria-label="Tamaño de letra">
              <button
                v-for="o in DENSITIES"
                :key="o.value"
                type="button"
                role="radio"
                :aria-checked="d.density === o.value"
                class="font"
                :class="{ on: d.density === o.value }"
                :disabled="!canEdit"
                @click="d.density = o.value"
              >
                <span class="aa" :style="{ ...fontStyle(d.font), fontSize: `${o.size}px` }">Aa</span>
                <span class="f-name">{{ o.label }}</span>
                <span class="f-hint">{{ o.hint }}</span>
              </button>
            </div>
          </div>
        </div>
      </UiCard>

      <UiCard title="Logo" icon="ph:image-square">
        <div class="stack gap-4">
          <div
            class="drop"
            :class="{ dragging, has: !!logoUrl }"
            @dragover.prevent="dragging = canEdit"
            @dragleave="dragging = false"
            @drop.prevent="onDrop"
          >
            <img v-if="logoUrl" :src="logoUrl" alt="Logo actual" class="logo-img">
            <div v-else class="drop-empty">
              <Icon name="ph:upload-simple" class="drop-ic" />
              <p class="no-touch"><strong>Arrastra tu logo</strong> o elígelo</p>
              <p class="touch-only"><strong>Sube tu logo</strong></p>
              <p class="hint">PNG o SVG con fondo transparente · máx. 2 MB</p>
            </div>
            <div v-if="canEdit" class="drop-actions">
              <UiButton size="sm" :icon="logoUrl ? 'ph:arrows-clockwise' : 'ph:folder-open'" :loading="uploading" @click="fileInput?.click()">{{ logoUrl ? 'Cambiar' : 'Elegir archivo' }}</UiButton>
              <UiButton v-if="logoUrl" size="sm" variant="ghost" icon="ph:trash" @click="removeLogo">Quitar</UiButton>
            </div>
            <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/svg+xml" class="sr-only" @change="uploadLogo(($event.target as HTMLInputElement).files?.[0])">
          </div>
          <UiSwitch v-model="d.showLogo" :disabled="!canEdit || !logoUrl" label="Mostrar el logo en los documentos" hint="Sin logo se muestra el nombre comercial" />
        </div>
      </UiCard>

      <UiCard title="Contenido" icon="ph:list-checks">
        <div class="stack gap-4">
          <UiSelect v-model="d.lineColumns" label="Tabla de conceptos" :options="LINE_COLUMN_OPTIONS" :disabled="!canEdit" :hint="LINE_COLUMN_OPTIONS.find(o => o.value === d.lineColumns)?.hint" />
          <UiSwitch v-if="d.lineColumns === 'auto' || d.lineColumns === 'full'" :model-value="d.discountColumn === 'always'" :disabled="!canEdit" label="Columna de descuento siempre visible" hint="Si no, solo aparece cuando alguna línea lleva descuento" @update:model-value="d.discountColumn = $event ? 'always' : 'auto'" />
          <UiSwitch v-model="d.showItemCodes" :disabled="!canEdit" label="Referencia de producto (SKU)" hint="Columna «Ref.» con el código de tu catálogo" />
          <div class="pay-defaults">
            <UiSelect v-model="d.paymentMethod" label="Forma de pago en facturas" :options="PAYMENT_DEFAULT_OPTIONS" :disabled="!canEdit" />
            <UiSelect v-model="d.quotePaymentMethod" label="Forma de pago en presupuestos" :options="PAYMENT_DEFAULT_OPTIONS" :disabled="!canEdit" />
            <UiSwitch v-model="d.showDueDate" :disabled="!canEdit" label="Vencimiento en facturas" />
            <UiSwitch v-model="d.quoteShowDueDate" :disabled="!canEdit" label="«Válido hasta» en presupuestos" />
            <p class="hint pay-defaults-hint">Así empiezan los documentos nuevos. Cambia sola cuando eliges otra forma de pago o quitas uno de estos datos en un documento.</p>
          </div>
          <UiSwitch v-model="d.showPaymentInfo" :disabled="!canEdit" label="Datos de pago" hint="IBAN y texto de pago al pie de las facturas" />
          <UiTextarea v-model="d.paymentText" label="Texto de pago" :ai="{ field: 'payment_text', context: designAiContext }" placeholder="Pago a 30 días mediante transferencia bancaria.&#10;Indica el número de factura en el concepto." hint="Puedes usar varias líneas" rows="3" maxlength="500" :disabled="!canEdit || !d.showPaymentInfo" />
          <UiInput
            v-model="d.customerReferenceLabel"
            label="Etiqueta para orden de pedido o referencia"
            placeholder="Orden de Pedido"
            hint="Texto que encabeza el número de pedido en la factura (por defecto: Orden de Pedido)"
            maxlength="40"
            :disabled="!canEdit"
          />
          <UiTextarea v-model="d.footerText" label="Pie de página legal" placeholder="Inscrita en el Registro Mercantil de… · Protección de datos: …" hint="Aparece en todas las páginas. Vacío: tu razón social, NIF y contacto" rows="3" maxlength="600" :disabled="!canEdit" />
        </div>
      </UiCard>

      <UiCard title="Observaciones y condiciones" icon="ph:note-pencil">
        <div class="stack gap-4">
          <div class="form-grid">
            <UiInput v-model="d.notesLabel" class="c-6" label="Título en facturas" placeholder="Sin título" hint="Vacío: el texto va sin título" maxlength="40" :disabled="!canEdit" />
            <UiInput v-model="d.termsLabel" class="c-6" label="Título en presupuestos" placeholder="Sin título" hint="Vacío: el texto va sin título" maxlength="40" :disabled="!canEdit" />
          </div>
          <UiTextarea v-model="d.defaultNotes" label="Observaciones por defecto" :ai="{ field: 'default_notes', context: designAiContext, writeHint: 'Un agradecimiento breve y profesional' }" placeholder="Ej. Gracias por confiar en nosotros." hint="Aparecen ya escritas en cada factura nueva; puedes cambiarlas en cada una" rows="3" maxlength="1000" :disabled="!canEdit" />
          <UiTextarea v-model="d.defaultTerms" label="Condiciones por defecto" :ai="{ field: 'default_terms', context: designAiContext, writeHint: 'Validez y condiciones habituales, sin inventar plazos' }" placeholder="Validez, plazos de entrega, forma de pago…" hint="Aparecen ya escritas en cada presupuesto nuevo" rows="3" maxlength="1000" :disabled="!canEdit" />
        </div>
      </UiCard>

      <UiCard title="Envío por email" icon="ph:paper-plane-tilt">
        <div class="stack gap-4">
          <p class="card-intro-text">Personaliza el asunto y el mensaje que se rellenan automáticamente al enviar facturas o presupuestos por correo a tus clientes.</p>

          <UiSegmented
            v-model="emailTab"
            :options="[
              { value: 'invoice', label: 'Factura' },
              { value: 'quote', label: 'Presupuesto' },
            ]"
            label="Tipo de documento para email"
          />

          <template v-if="emailTab === 'invoice'">
            <UiInput
              v-model="d.defaultEmailSubject"
              label="Asunto por defecto"
              placeholder="Factura {numero} · {empresa}"
              maxlength="200"
              :disabled="!canEdit"
            />
            <div class="field">
              <div class="tok-head">
                <span class="tok-title"><span class="label">Mensaje por defecto</span><AiWrite v-if="canEdit" v-model="d.defaultEmailMessage" field="email_message" :context="() => ({ ...designAiContext(), documento: 'factura', variables_disponibles: EMAIL_TOKENS.map(t => `${t.k} = ${t.l}`) })" write-hint="Un mensaje breve para enviar la factura" /></span>
                <span class="tok-label">Insertar campo:</span>
              </div>
              <div class="tokens">
                <button
                  v-for="t in EMAIL_TOKENS"
                  :key="t.k"
                  type="button"
                  class="token"
                  :disabled="!canEdit"
                  :title="`Insertar ${t.l}`"
                  @click="insertToken('invoice', t.k)"
                >
                  <Icon name="ph:plus" /> {{ t.k }} <span class="tok-desc">({{ t.l }})</span>
                </button>
              </div>
              <UiTextarea
                v-model="d.defaultEmailMessage"
                rows="6"
                placeholder="Hola, {cliente}:\n\nTe enviamos la factura..."
                maxlength="3000"
                :disabled="!canEdit"
              />
            </div>
          </template>

          <template v-else>
            <UiInput
              v-model="d.defaultEmailSubjectQuote"
              label="Asunto por defecto"
              placeholder="Presupuesto {numero} · {empresa}"
              maxlength="200"
              :disabled="!canEdit"
            />
            <div class="field">
              <div class="tok-head">
                <span class="tok-title"><span class="label">Mensaje por defecto</span><AiWrite v-if="canEdit" v-model="d.defaultEmailMessageQuote" field="email_message" :context="() => ({ ...designAiContext(), documento: 'presupuesto', variables_disponibles: EMAIL_TOKENS.filter(x => x.k !== '{vencimiento}').map(t => `${t.k} = ${t.l}`) })" write-hint="Un mensaje breve para enviar el presupuesto" /></span>
                <span class="tok-label">Insertar campo:</span>
              </div>
              <div class="tokens">
                <button
                  v-for="t in EMAIL_TOKENS.filter(x => x.k !== '{vencimiento}')"
                  :key="t.k"
                  type="button"
                  class="token"
                  :disabled="!canEdit"
                  :title="`Insertar ${t.l}`"
                  @click="insertToken('quote', t.k)"
                >
                  <Icon name="ph:plus" /> {{ t.k }} <span class="tok-desc">{{ t.l }}</span>
                </button>
              </div>
              <UiTextarea
                v-model="d.defaultEmailMessageQuote"
                rows="6"
                placeholder="Hola, {cliente}:\n\nTe enviamos el presupuesto..."
                maxlength="3000"
                :disabled="!canEdit"
              />
            </div>
          </template>
        </div>
      </UiCard>

      <UiCard title="Firma del correo" subtitle="Al pie de las facturas, presupuestos y recordatorios que envías" icon="ph:signature">
        <div class="stack gap-4">
          <div class="field">
            <div class="tok-head">
              <span class="label">Texto de la firma</span>
              <button v-if="canEdit" type="button" class="sig-fill" @click="fillSignature">
                <Icon name="ph:magic-wand" /> Usar datos de la empresa
              </button>
            </div>
            <div class="tokens">
              <button
                v-for="t in SIGNATURE_TOKENS"
                :key="t.k"
                type="button"
                class="token"
                :disabled="!canEdit"
                :title="`Insertar ${t.l}${sigTokens[t.k.slice(1, -1)] ? `: ${sigTokens[t.k.slice(1, -1)]}` : ' (sin rellenar en Empresa)'}`"
                @click="insertSignatureToken(t.k)"
              >
                <Icon name="ph:plus" /> {{ t.l }}
              </button>
            </div>
            <UiRichText
              v-model="d.emailSignature"
              compact
              label="Texto de la firma"
              placeholder="Despedida, nombre, cargo, datos de contacto…"
              :disabled="!canEdit"
            />
            <p class="hint">Selecciona texto para ponerlo en negrita, cursiva o subrayado. Los campos se rellenan con los datos de Ajustes › Empresa y una línea sin dato no aparece. Cierra todos tus correos a clientes (el mensaje no lleva despedida); sin firma, se despiden con «Un saludo» y el nombre de tu empresa.</p>
          </div>

          <div class="field">
            <span class="label">Imagen</span>
            <div class="sig-img">
              <div class="sig-thumb" :class="{ has: !!sigImageUrl }">
                <img v-if="sigImageUrl" :src="sigImageUrl" alt="Imagen de la firma">
                <Icon v-else name="ph:image" />
              </div>
              <div class="sig-img-side">
                <p class="hint">Logo, sello o banner · PNG, JPG o SVG · máx. 1 MB</p>
                <div v-if="canEdit" class="drop-actions">
                  <UiButton size="sm" :icon="sigImageUrl ? 'ph:arrows-clockwise' : 'ph:upload-simple'" :loading="sigUploading" @click="sigInput?.click()">{{ sigImageUrl ? 'Cambiar' : 'Subir imagen' }}</UiButton>
                  <UiButton v-if="logoUrl && !sigImageUrl" size="sm" variant="ghost" icon="ph:image-square" :disabled="sigUploading" @click="uploadSignatureImage(undefined, true)">Usar el logo</UiButton>
                  <UiButton v-if="sigImageUrl" size="sm" variant="ghost" icon="ph:trash" @click="removeSignatureImage">Quitar</UiButton>
                </div>
              </div>
              <input ref="sigInput" type="file" accept="image/png,image/jpeg,image/svg+xml" class="sr-only" @change="uploadSignatureImage(($event.target as HTMLInputElement).files?.[0])">
            </div>
          </div>

          <div v-if="sigImageUrl" class="form-grid">
            <UiSelect v-model="d.emailSignatureImageSize" class="c-6" label="Tamaño" :options="SIGNATURE_SIZES" :disabled="!canEdit" />
            <UiSelect v-model="d.emailSignatureImageLayout" class="c-6" label="Posición" :options="SIGNATURE_LAYOUTS" :disabled="!canEdit || !sigHtml" />
          </div>

          <div v-if="sigHtml || sigImageUrl" class="field">
            <span class="label">Así se verá</span>
            <div class="sig-preview" :style="{ '--a': d.accentColor, '--img-w': `${sigBox.w}px` }">
              <div class="sig-body" :class="{ left: !!sigImageUrl && !!sigHtml && d.emailSignatureImageLayout === 'left' }">
                <div v-if="sigHtml" class="sig-text" v-html="sigHtml" />
                <img v-if="sigImageUrl" :src="sigImageUrl" alt="" :style="{ maxWidth: `min(${sigBox.w}px, 100%)`, maxHeight: `${sigBox.h}px` }">
              </div>
            </div>
          </div>
        </div>
      </UiCard>
    </div>

    <div class="preview-col">
      <div class="preview card">
        <div class="pv-head">
          <div class="pv-head-left">
            <span class="row gap-2 ai-center">
              <Icon name="ph:file-pdf" class="pv-ic" />
              <span class="section-title">Vista previa</span>
            </span>
            <UiSegmented
              v-model="previewKind"
              :options="previewKindOptions"
              label="Tipo de documento a previsualizar"
            />
          </div>
          <span v-if="previewing || autoSaving || saving" class="pv-state"><span class="spin" /> Guardando y actualizando…</span>
          <span v-else-if="canEdit" class="pv-state ok"><Icon name="ph:check-circle-fill" /> Guardado automáticamente</span>
        </div>
        <div class="pv-body">
          <DocsPdfPreview
            v-if="previewBytes || previewUrl"
            :data="previewBytes"
            :url="previewUrl"
            :label="previewKind === 'quote' ? 'Vista previa del presupuesto en PDF' : 'Vista previa de la factura en PDF'"
            class="pv-frame"
            :class="{ dim: previewing }"
          />
          <div v-else-if="previewError" class="pv-empty"><Icon name="ph:warning-circle" /> {{ previewError }}</div>
          <div v-else class="pv-empty"><span class="skeleton pv-sk" /></div>
          <button v-if="previewUrl" type="button" class="pv-open" @click="viewer.open({ url: previewUrl, name: 'Vista previa de factura.pdf', mime: 'application/pdf' })">
            <Icon name="ph:arrows-out" /> Ampliar vista previa
          </button>
        </div>
      </div>
    </div>

    <Transition name="bar">
      <div v-if="dirty && canEdit" class="save-bar" role="region" aria-label="Diseño sin guardar">
        <span class="dot" />
        <span class="grow">Cambios en el diseño sin guardar</span>
        <UiButton variant="ghost" @click="reset">Descartar</UiButton>
        <UiButton icon="ph:download-simple" class="dl" :disabled="!previewUrl" @click="downloadPreview">PDF de prueba</UiButton>
        <UiButton variant="primary" icon="ph:check-bold" :loading="saving" @click="save">Guardar diseño</UiButton>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.pay-defaults {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: var(--s-3) var(--s-4);
}

.pay-defaults-hint {
  grid-column: 1 / -1;
  margin-top: calc(var(--s-1) * -1);
}

.designer {
  display: grid;
  grid-template-columns: minmax(0, 400px) minmax(0, 1fr);
  gap: var(--s-5);
  align-items: start;
  padding-bottom: var(--s-9);
}

.controls {
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
}

/* Estructuras con miniatura dibujada */
.layouts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--s-3);
}

.layout {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px;
  text-align: left;
  border: 1.5px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--surface);
  transition: border-color var(--t-fast), box-shadow var(--t-base);
}

.layout:hover:not(:disabled) {
  border-color: var(--border-strong);
}

.layout.on {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px var(--brand-ring);
}

.thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 210 / 150;
  margin-bottom: 8px;
  overflow: hidden;
  background: #fff;
  border-radius: 6px;
  box-shadow: inset 0 0 0 1px #e5e7ec;
}

.thumb i {
  position: absolute;
  display: block;
  border-radius: 2px;
}

.t-band { left: 0; right: 0; top: 0; height: 0; background: var(--a); }
.t-bar { left: 0; right: 0; top: 0; height: 4px; background: var(--a); }
.t-title { right: 10%; top: 14%; width: 30%; height: 9%; background: #1d2230; }
.t-rule { left: 10%; right: 10%; top: 40%; height: 2px; background: #1d2230; }
.t-row { left: 10%; right: 10%; height: 4%; background: #e9ebf0; }
.t-row:nth-of-type(5) { top: 50%; }
.t-row:nth-of-type(6) { top: 60%; }
.t-row:nth-of-type(7) { top: 70%; }
.t-total { right: 10%; bottom: 8%; width: 34%; height: 10%; background: color-mix(in srgb, var(--a) 14%, white); }

.t-classic .t-bar { display: none; }
.t-classic .t-title { left: 30%; right: 30%; width: auto; top: 10%; height: 7%; background: #1d2230; }
.t-classic .t-rule { top: 26%; height: 2px; background: var(--a); }
.t-classic .t-row { box-shadow: 0 0 0 1px #e3e6ec; background: #fff; }
.t-classic .t-row:nth-of-type(5) { background: color-mix(in srgb, var(--a) 16%, white); }
.t-classic .t-total { background: var(--a); }

.t-minimal .t-bar { display: none; }
.t-minimal .t-title { background: var(--a); height: 11%; }
.t-minimal .t-rule { height: 1px; background: #d9dce3; }
.t-minimal .t-row { height: 1px; background: #e3e6ec; }
.t-minimal .t-total { height: 2px; background: var(--a); bottom: 12%; }

.t-bold .t-bar { display: none; }
.t-bold .t-band { height: 30%; }
.t-bold .t-title { background: #fff; opacity: 0.9; }
.t-bold .t-rule { top: 42%; height: 7%; background: var(--a); }
.t-bold .t-row:nth-of-type(6) { background: color-mix(in srgb, var(--a) 10%, white); }
.t-bold .t-total { background: var(--a); }

.l-name {
  font-weight: 600;
}

.l-hint {
  font-size: var(--text-xs);
  color: var(--text-3);
}

/* Color */
.swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sw {
  position: relative;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  /* Borde visible en claro y en oscuro (el color tinta se perdería sobre fondo oscuro) */
  box-shadow: inset 0 0 0 1px rgb(128 128 128 / 0.4);
  transition: transform var(--t-fast) var(--ease-spring), box-shadow var(--t-fast);
}

.sw:hover:not(:disabled) {
  transform: scale(1.08);
}

.sw.on {
  box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--text);
}

.sw.custom {
  cursor: pointer;
  background: conic-gradient(from 0deg, #ef4444, #f59e0b, #22c55e, #06b6d4, #6366f1, #d946ef, #ef4444);
}

.sw.custom input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.sw :deep(svg) {
  width: 15px;
  height: 15px;
  color: #fff;
}

/* Tipografía */
.fonts {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.fonts.two {
  grid-template-columns: repeat(2, 1fr);
}

/* «Aa» a dos tamaños sobre la misma línea base */
.fonts.two .aa {
  display: flex;
  align-items: flex-end;
  height: 27px;
}

.font {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  padding: 10px;
  text-align: left;
  border: 1.5px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--surface);
  transition: border-color var(--t-fast), box-shadow var(--t-base);
}

.font.on {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px var(--brand-ring);
}

.aa {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.1;
}

.f-name {
  margin-top: 4px;
  font-weight: 600;
  font-size: var(--text-sm);
}

.f-hint {
  font-size: var(--text-2xs);
  color: var(--text-3);
}

/* Logo */
.drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s-3);
  padding: var(--s-5);
  text-align: center;
  border: 1.5px dashed var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface-2);
  transition: border-color var(--t-fast), background var(--t-fast);
}

.drop.dragging {
  border-color: var(--brand);
  background: var(--brand-soft);
}

.drop.has {
  /* Logo sobre fondo claro: así se verá en el PDF */
  background:
    repeating-conic-gradient(#f1f3f6 0 25%, #fff 0 50%) 0 0 / 16px 16px;
}

.logo-img {
  max-width: 220px;
  max-height: 80px;
  object-fit: contain;
}

.drop-ic {
  width: 26px;
  height: 26px;
  color: var(--brand-text);
}

.drop-empty p {
  margin-top: 4px;
}

.drop-actions {
  display: flex;
  gap: var(--s-2);
}

/* Vista previa */
.preview-col {
  position: sticky;
  top: calc(var(--topbar-h) + var(--s-5));
}

.preview {
  overflow: hidden;
}

.pv-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  padding: var(--s-3) var(--s-4);
  border-bottom: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}

.pv-head-left {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  flex-wrap: wrap;
}

.pv-ic {
  width: 18px;
  height: 18px;
  color: var(--danger-solid);
}

.pv-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-xs);
  color: var(--text-3);
}

.pv-state.ok :deep(svg) {
  color: var(--success-solid);
}

.spin {
  width: 12px;
  height: 12px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

.pv-body {
  position: relative;
  height: min(calc(100dvh - var(--topbar-h) - 140px), 960px);
  min-height: 520px;
  background: var(--surface-2);
  overflow: hidden;
}

.pv-frame {
  width: 100%;
  height: 100%;
  border: 0;
  transition: opacity var(--t-base);
}

.pv-frame.dim {
  opacity: 0.65;
}

.pv-empty {
  display: grid;
  place-items: center;
  height: 100%;
  padding: var(--s-6);
  color: #e5e7eb;
}

.pv-sk {
  width: 60%;
  aspect-ratio: 210 / 297;
  border-radius: 4px;
}

.pv-open {
  display: none;
}

.save-bar {
  position: fixed;
  left: 50%;
  bottom: calc(var(--s-5) + var(--bnav) + var(--safe-b));
  z-index: var(--z-sticky);
  display: flex;
  align-items: center;
  gap: var(--s-2);
  width: min(720px, calc(100vw - 2 * var(--s-4)));
  padding: 10px 10px 10px 18px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-xl);
  transform: translateX(-50%);
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--warning-solid);
}

.bar-enter-active {
  transition: transform var(--t-slow) var(--ease-spring), opacity var(--t-base);
}

.bar-leave-active {
  transition: transform 160ms var(--ease-in), opacity 160ms;
}

.bar-enter-from,
.bar-leave-to {
  opacity: 0;
  transform: translate(-50%, 16px);
}

@media (max-width: 1180px) {
  .designer {
    grid-template-columns: minmax(0, 1fr);
  }

  .preview-col {
    position: static;
    order: -1;
  }

  .pv-body {
    height: 70vh;
    min-height: 420px;
  }
}

@media (max-width: 767px) {
  /* Los navegadores móviles no muestran PDF incrustados: botón para abrirlo */
  .pv-frame {
    display: none;
  }

  .pv-body {
    display: grid;
    place-items: center;
    height: auto;
    min-height: 0;
    padding: var(--s-6);
    background: var(--surface-sunken);
  }

  .pv-open {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 10px 16px;
    font-weight: 600;
    color: var(--brand-text);
    background: var(--brand-soft);
    border-radius: var(--r-md);
  }

  .fonts {
    grid-template-columns: 1fr 1fr 1fr;
  }

  .dl {
    display: none;
  }

  .save-bar span.grow {
    font-size: var(--text-sm);
  }
}

.card-intro-text {
  font-size: var(--text-sm);
  color: var(--text-3);
  margin-bottom: var(--s-1);
}

.tok-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--s-1);
}

.tok-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.tok-label {
  font-size: var(--text-2xs);
  color: var(--text-3);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  font-weight: 600;
}

.tokens {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: var(--s-2);
}

.token {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 10px;
  font-size: var(--text-xs);
  font-weight: 550;
  color: var(--text-2);
  background: var(--surface-sunken);
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-full);
  cursor: pointer;
  transition: border-color var(--t-fast), color var(--t-fast), background var(--t-fast);
}

.token:hover:not(:disabled) {
  color: var(--text);
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.token :deep(svg) {
  width: 12px;
  height: 12px;
  color: var(--brand);
}

.tok-desc {
  font-size: var(--text-2xs);
  color: var(--text-3);
}

/* Firma del correo */
.sig-fill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--brand-text);
}

.sig-fill :deep(svg) {
  width: 14px;
  height: 14px;
}

.sig-img {
  display: flex;
  align-items: center;
  gap: var(--s-3);
}

.sig-thumb {
  display: grid;
  place-items: center;
  flex: none;
  width: 96px;
  height: 64px;
  padding: 6px;
  border: 1.5px dashed var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface-2);
  color: var(--text-3);
}

.sig-thumb.has {
  border-style: solid;
  border-color: var(--border);
  /* Fondo claro: así se verá en el correo */
  background: #fff;
}

.sig-thumb img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.sig-thumb :deep(svg) {
  width: 22px;
  height: 22px;
}

.sig-img-side {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  min-width: 0;
}

/* Vista previa sobre blanco, como en el correo */
.sig-preview {
  padding: var(--s-4);
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
}

.sig-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
}

.sig-body.left {
  flex-direction: row;
  align-items: center;
  gap: 16px;
}

/* La tarjeta es más estrecha que el correo: la imagen cede sitio al texto */
.sig-body.left img {
  order: -1;
  flex: 0 1 auto;
  min-width: 0;
  width: auto;
  max-width: min(var(--img-w, 180px), 40%) !important;
}

.sig-body.left .sig-text {
  flex: 1 0 55%;
  min-width: 0;
  padding-left: 16px;
  border-left: 2px solid var(--a);
}

.sig-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.55;
  color: #3f4654;
  white-space: pre-line;
  overflow-wrap: break-word;
}

/* Como en el correo: cada párrafo, una línea */
.sig-text :deep(p),
.sig-text :deep(ul),
.sig-text :deep(ol) {
  margin: 0;
}

.sig-text :deep(h3) {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #11141b;
}

.sig-text :deep(ul),
.sig-text :deep(ol) {
  padding-left: 20px;
  list-style: disc;
}

.sig-text :deep(ol) {
  list-style: decimal;
}

.sig-body img {
  display: block;
  object-fit: contain;
}
</style>
