<script setup lang="ts">
/** Tu cuenta: nombre, email (confirmado o no), cambio de contraseña y eliminar la cuenta */
const toast = useToast()
const { me, refresh } = useMe()
const { fetch: refreshSession } = useUserSession()

const name = ref(me.value?.user.name ?? '')
const savingName = ref(false)
const pw = ref({ current: '', next: '', repeat: '' })
const pwErrors = ref<Record<string, string | null>>({})
const savingPw = ref(false)
const sending = ref(false)
const verified = computed(() => !!(me.value?.user as { emailVerifiedAt?: string | null } | undefined)?.emailVerifiedAt)
// Escritorio: cuenta local, sin confirmación de email ni llaves de acceso
const { desktop } = useDesktop()

async function saveName() {
  savingName.value = true
  try {
    await $fetch('/api/me', { method: 'PATCH', body: { name: name.value } })
    await Promise.all([refresh(), refreshSession()])
    toast.success('Nombre actualizado')
  }
  catch (err) {
    toast.error('No se pudo guardar', errorMessage(err))
  }
  finally {
    savingName.value = false
  }
}

async function savePassword() {
  pwErrors.value = {}
  if (pw.value.next.length < 8) pwErrors.value.next = 'Mínimo 8 caracteres'
  if (pw.value.next !== pw.value.repeat) pwErrors.value.repeat = 'No coinciden'
  if (Object.keys(pwErrors.value).length) return
  savingPw.value = true
  try {
    await $fetch('/api/me', { method: 'PATCH', body: { currentPassword: pw.value.current, newPassword: pw.value.next } })
    pw.value = { current: '', next: '', repeat: '' }
    toast.success('Contraseña cambiada', 'Se ha cerrado la sesión en tus demás dispositivos.')
  }
  catch (err) {
    if (errorField(err) === 'currentPassword') pwErrors.value.current = errorMessage(err)
    else toast.error('No se pudo cambiar', errorMessage(err))
  }
  finally {
    savingPw.value = false
  }
}

// ─── Móvil perdido, ordenador prestado… ───
const { confirm } = useConfirm()
const closing = ref(false)
async function closeOthers() {
  const ok = await confirm({
    title: '¿Cerrar la sesión en los demás dispositivos?',
    body: 'Tendrás que volver a entrar en ellos. Aquí sigues dentro.',
    confirmLabel: 'Cerrar las demás',
  })
  if (!ok) return
  closing.value = true
  try {
    await $fetch('/api/me/sessions', { method: 'DELETE' })
    toast.success('Hecho', 'Solo sigue abierta la sesión de este dispositivo.')
  }
  catch (err) {
    toast.error('No se pudieron cerrar', errorMessage(err))
  }
  finally {
    closing.value = false
  }
}

async function resend() {
  sending.value = true
  try {
    const r = await $fetch<{ alreadyVerified?: boolean }>('/api/auth/verify/send', { method: 'POST' })
    if (r.alreadyVerified) await refresh()
    else toast.success('Te hemos enviado el enlace', `Revisa ${me.value?.user.email}`)
  }
  catch (err) {
    toast.error('No se pudo enviar', errorMessage(err))
  }
  finally {
    sending.value = false
  }
}
</script>

<template>
  <div class="stack gap-4">
    <UiCard title="Tu cuenta" icon="ph:user-circle">
      <div class="form-grid">
        <UiInput v-model="name" class="c-6" label="Nombre" autocomplete="name" />
        <div class="c-6 email">
          <span class="label">Email</span>
          <div class="em">
            <span class="truncate">{{ me?.user.email }}</span>
            <template v-if="!desktop">
              <UiBadge v-if="verified" tone="success" size="sm" icon="ph:seal-check-fill">Confirmado</UiBadge>
              <UiBadge v-else tone="warning" size="sm">Sin confirmar</UiBadge>
            </template>
          </div>
          <button v-if="!verified && !desktop" type="button" class="link small" :disabled="sending" @click="resend">{{ sending ? 'Enviando…' : 'Enviarme el enlace de confirmación' }}</button>
        </div>
      </div>
      <div class="act">
        <UiButton variant="primary" icon="ph:check-bold" :loading="savingName" :disabled="!name.trim() || name.trim() === me?.user.name" @click="saveName">Guardar</UiButton>
      </div>
    </UiCard>

    <SettingsPasskeysPanel v-if="!desktop" />

    <SettingsPushPanel />

    <UiCard title="Contraseña" icon="ph:lock-key" subtitle="Usa al menos 8 caracteres; mejor una frase larga.">
      <form class="form-grid" novalidate @submit.prevent="savePassword">
        <UiInput v-model="pw.current" class="c-4" label="Contraseña actual" type="password" autocomplete="current-password" :error="pwErrors.current" />
        <UiInput v-model="pw.next" class="c-4" label="Nueva" type="password" autocomplete="new-password" :error="pwErrors.next" />
        <UiInput v-model="pw.repeat" class="c-4" label="Repite la nueva" type="password" autocomplete="new-password" :error="pwErrors.repeat" />
        <div class="c-12 act">
          <UiButton type="submit" variant="primary" icon="ph:lock-key" :loading="savingPw" :disabled="!pw.current || !pw.next">Cambiar contraseña</UiButton>
        </div>
      </form>
    </UiCard>

    <UiCard v-if="!desktop" title="Sesiones abiertas" icon="ph:devices" subtitle="¿Has perdido el móvil o entraste en un ordenador que no es tuyo? Ciérralas desde aquí.">
      <div class="act">
        <UiButton icon="ph:sign-out" :loading="closing" @click="closeOthers">Cerrar sesión en los demás dispositivos</UiButton>
      </div>
    </UiCard>

    <SettingsAccountDelete />
  </div>
</template>

<style scoped>
.email {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.em {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  min-height: 38px;
  padding: 0 12px;
  background: var(--surface-sunken);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
}

.small {
  align-self: flex-start;
  font-size: var(--text-sm);
}

.act {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--s-4);
}

.form-grid .c-12 {
  grid-column: span 12;
}

.form-grid .act {
  margin-top: 0;
}
</style>
