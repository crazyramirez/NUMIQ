<script setup lang="ts">
import type { MenuItem } from '~/components/ui/Menu.vue'

const { me, companyName, switchCompany, readOnly } = useMe()
const { clear } = useUserSession()
const toast = useToast()
const { mode: colorMode } = useTheme()
const { collapsed, mini, navOpen } = useSidebar()
const route = useRoute()

watch(() => route.fullPath, () => (navOpen.value = false))

const isActive = (to: string) => (to === '/' ? route.path === '/' : route.path === to || route.path.startsWith(`${to}/`))
// Área de la pantalla actual: Ingresos sigue marcada en Presupuestos, Impuestos en Gestoría…
const activeArea = computed(() => areaOf(route.path).area?.key ?? null)
// Contador de Documentos: importaciones leídas por la IA que esperan confirmación (el gestor no las confirma)
const inbox = useInboxCount()
watch(() => route.path, () => inbox.refresh(), { immediate: true })
// Cada área vuelve a su última pestaña (Ingresos → Presupuestos…); el gestor no importa: Documentos le lleva al archivo
const { areaHref } = useAreaTabs()
const navTo = (item: NavArea) => (readOnly.value && item.key === 'documentos' ? '/documentos/archivo' : areaHref(item))

const companyItems = computed<MenuItem[]>(() => [
  { heading: 'Tus empresas' },
  ...(me.value?.companies ?? []).map(c => ({
    label: c.tradeName || c.legalName,
    icon: c.kind === 'autonomo' ? 'ph:user-circle' : 'ph:buildings',
    active: c.id === me.value?.company?.id,
    onClick: () => c.id !== me.value?.company?.id && switchCompany(c.id),
  })),
  { divider: true },
  { label: 'Añadir empresa', icon: 'ph:plus-circle', to: '/bienvenida?nueva=1' },
  { label: 'Datos de la empresa', icon: 'ph:gear-six', to: '/ajustes' },
])

async function logout() {
  try {
    await $fetch('/api/auth/logout', { method: 'POST' })
  }
  catch (err) {
    // La sesión sigue abierta en el servidor: que no parezca cerrada
    toast.error('No se pudo cerrar la sesión', errorMessage(err))
    return
  }
  await clear()
  me.value = null
  await navigateTo('/login')
}

const pwa = usePwa()
// Novedades sin ver: acceso directo bajo Ajustes hasta que se abren
const news = useNews()

// Cajón del móvil: la apariencia a un toque, sin pasar por el menú de la cuenta
const themes = [
  { value: 'light', label: 'Claro', icon: 'ph:sun' },
  { value: 'dark', label: 'Oscuro', icon: 'ph:moon' },
  { value: 'auto', label: 'Auto', icon: 'ph:circle-half' },
] as const
const themeChoice = computed(() => colorMode.store.value)
const setTheme = (v: typeof themes[number]['value']) => (colorMode.value = v)

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && navOpen.value) navOpen.value = false
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

const userItems = computed<MenuItem[]>(() => [
  { heading: 'Apariencia' },
  { label: 'Claro', icon: 'ph:sun', active: colorMode.store.value === 'light', onClick: () => (colorMode.value = 'light') },
  { label: 'Oscuro', icon: 'ph:moon', active: colorMode.store.value === 'dark', onClick: () => (colorMode.value = 'dark') },
  { label: 'Automático', icon: 'ph:circle-half', active: colorMode.store.value === 'auto', onClick: () => (colorMode.value = 'auto') },
  { divider: true },
  ...(pwa.canInstall.value ? [{ label: 'Instalar la app', icon: 'ph:device-mobile', onClick: pwa.install }] : []),
  { label: 'Tu cuenta', icon: 'ph:user-circle', to: '/ajustes?s=cuenta' },
  { label: 'Cerrar sesión', icon: 'ph:sign-out', danger: true, onClick: logout },
])
</script>

<template>
  <div>
    <Transition name="fade">
      <div v-if="navOpen" class="scrim" aria-hidden="true" @click="navOpen = false" />
    </Transition>
    <aside class="sidebar" :class="{ collapsed: mini, open: navOpen }" aria-label="Navegación principal">
      <div class="top">
        <NuxtLink to="/" class="brand" aria-label="NUMIQ, inicio">
          <AppLogo :size="28" :wordmark="!mini" />
        </NuxtLink>
        <button class="collapse" type="button" :aria-label="mini ? 'Expandir menú' : 'Contraer menú'" @click="collapsed = !collapsed">
          <Icon name="ph:sidebar-simple" />
        </button>
        <button class="close" type="button" aria-label="Cerrar menú" @click="navOpen = false">
          <Icon name="ph:x" />
        </button>
      </div>

      <UiMenu :items="companyItems" align="start" :width="252" class="company-menu">
        <template #default="{ toggle }">
          <button type="button" class="company" :title="companyName" @click="toggle">
            <UiAvatar :name="companyName || '?'" :size="30" square />
            <span v-if="!mini" class="company-text">
              <span class="name truncate">{{ companyName }}</span>
              <span class="nif">{{ me?.company?.nif }}</span>
            </span>
            <Icon v-if="!mini" name="ph:caret-up-down" class="caret" />
          </button>
        </template>
      </UiMenu>

      <nav class="nav">
        <div v-for="(group, gi) in NAV" :key="gi" class="section">
          <hr v-if="gi > 0" class="divider sep">
          <NuxtLink
            v-for="item in group"
            :key="item.key"
            :to="navTo(item)"
            class="item"
            :class="{ active: activeArea === item.key, ai: item.key === 'asistente' }"
            :title="mini ? item.label : undefined"
            :aria-current="activeArea === item.key ? 'page' : undefined"
          >
            <Icon :name="activeArea === item.key ? `${item.icon}-fill` : item.icon" class="ic" aria-hidden="true" />
            <span v-if="!mini" class="grow truncate">{{ item.label }}</span>
            <span v-if="item.key === 'documentos' && inbox.count.value && !readOnly" class="badge-n num" :aria-label="`${inbox.count.value} por revisar`">{{ inbox.count.value > 99 ? '99+' : inbox.count.value }}</span>
            <span v-if="!mini && item.soon" class="soon">Pronto</span>
          </NuxtLink>
        </div>
      </nav>

      <div class="bottom">
        <div class="theme" role="radiogroup" aria-label="Apariencia">
          <button
            v-for="t in themes"
            :key="t.value"
            type="button"
            role="radio"
            class="th"
            :class="{ on: themeChoice === t.value }"
            :aria-checked="themeChoice === t.value"
            @click="setTheme(t.value)"
          >
            <Icon :name="themeChoice === t.value ? `${t.icon}-fill` : t.icon" class="th-ic" aria-hidden="true" />
            {{ t.label }}
          </button>
        </div>
        <NuxtLink :to="SETTINGS_NAV.to" class="item" :class="{ active: isActive(SETTINGS_NAV.to) }" :title="mini ? SETTINGS_NAV.label : undefined">
          <Icon :name="isActive(SETTINGS_NAV.to) ? `${SETTINGS_NAV.icon}-fill` : SETTINGS_NAV.icon" class="ic" aria-hidden="true" />
          <span v-if="!mini" class="grow">{{ SETTINGS_NAV.label }}</span>
        </NuxtLink>
        <NuxtLink v-if="news.unseen.value" to="/ajustes?s=novedades" class="item news-item" :title="mini ? `Novedades: ${news.unseen.value} sin ver` : undefined">
          <Icon name="ph:rocket-launch" class="ic" aria-hidden="true" />
          <span v-if="!mini" class="grow">Novedades</span>
          <span class="news-count num" :aria-label="`${news.unseen.value} sin ver`">{{ news.unseen.value }}</span>
        </NuxtLink>
        <UiMenu :items="userItems" align="start" up :width="230">
          <template #default="{ toggle }">
            <button type="button" class="user" @click="toggle">
              <UiAvatar :name="me?.user.name ?? ''" :size="30" :src="me?.user.avatarUrl" />
              <span v-if="!mini" class="company-text">
                <span class="name truncate">{{ me?.user.name }}</span>
                <span class="nif truncate">{{ me?.user.email }}</span>
              </span>
              <Icon v-if="!mini" name="ph:dots-three" class="caret" />
            </button>
          </template>
        </UiMenu>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.news-item {
  position: relative;
}

.news-count {
  min-width: 20px;
  padding: 0 6px;
  font-size: 11px;
  font-weight: 700;
  line-height: 19px;
  color: #fff;
  text-align: center;
  background: linear-gradient(135deg, var(--brand), color-mix(in srgb, var(--brand) 70%, #ec4899));
  border-radius: 999px;
  box-shadow: 0 4px 10px -4px color-mix(in srgb, var(--brand) 70%, transparent);
}

.collapsed .news-count {
  position: absolute;
  top: 3px;
  right: 3px;
  min-width: 16px;
  padding: 0 4px;
  font-size: 9.5px;
  line-height: 16px;
}

.sidebar {
  position: fixed;
  inset: 0 auto 0 0;
  z-index: var(--z-sidebar);
  display: flex;
  flex-direction: column;
  width: var(--sidebar-w);
  padding: 14px 12px 12px;
  background: color-mix(in srgb, var(--surface) 82%, var(--bg));
  border-right: 1px solid var(--border);
  transition: width var(--t-slow) var(--ease-out), transform var(--t-slow) var(--ease-out);
}

.collapsed {
  width: var(--sidebar-w-collapsed);
}

.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  padding: 0 6px;
  margin-bottom: 14px;
}

.collapsed .top {
  flex-direction: column;
  height: auto;
  gap: 10px;
}

.collapse {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  color: var(--text-4);
  border-radius: var(--r-sm);
  transition: color var(--t-fast), background var(--t-fast);
}

.collapse:hover {
  color: var(--text);
  background: var(--surface-hover);
}

.close,
.theme {
  display: none;
}

.company-menu {
  display: flex;
}

.company,
.user {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px;
  text-align: left;
  border-radius: var(--r-lg);
  transition: background var(--t-fast);
}

.company {
  background: var(--surface);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-xs);
}

.company:hover,
.user:hover {
  background: var(--surface-hover);
}

.collapsed .company {
  justify-content: center;
  padding: 5px;
}

.company-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  line-height: 1.25;
}

.name {
  font-weight: 600;
  font-size: var(--text-sm);
}

.nif {
  font-size: var(--text-xs);
  color: var(--text-3);
}

.caret {
  width: 15px;
  height: 15px;
  color: var(--text-3);
  flex-shrink: 0;
}

.nav {
  flex: 1;
  overflow-y: auto;
  margin: 14px -4px 0;
  padding: 0 4px;
}

.sep {
  margin: 10px 8px;
}

.item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 10px;
  margin-bottom: 1px;
  font-weight: 520;
  color: var(--text-2);
  border-radius: var(--r-md);
  transition: background var(--t-fast), color var(--t-fast);
}

.collapsed .item {
  justify-content: center;
  padding: 0;
}

.item:hover {
  color: var(--text);
  background: var(--surface-hover);
}

.item.active {
  color: var(--text);
  font-weight: 600;
  background: var(--nav-active);
  box-shadow: var(--shadow-sm), 0 0 0 1px var(--border-subtle);
}

.item.active .ic {
  color: var(--brand);
}

.item.ai .ic {
  color: var(--ai-1);
}

.ic {
  width: 19px;
  height: 19px;
  flex-shrink: 0;
  color: var(--text-3);
  transition: color var(--t-fast);
}

.badge-n {
  display: grid;
  place-items: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  font-size: 11px;
  font-weight: 700;
  color: var(--on-brand);
  background: var(--brand);
  border-radius: var(--r-full);
}

.collapsed .badge-n {
  position: absolute;
  top: 2px;
  right: 6px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  font-size: 10px;
}

.soon {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  color: var(--text-3);
  background: var(--surface-active);
  border-radius: var(--r-full);
}

.bottom {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.bottom :deep(.menu) {
  display: flex;
}

.collapsed .user {
  justify-content: center;
}

.scrim {
  display: none;
}

@media (max-width: 1023px) {
  .sidebar {
    width: 280px;
    transform: translateX(-100%);
    box-shadow: var(--shadow-xl);
    background: var(--surface);
  }

  .sidebar.collapsed {
    width: 280px;
  }

  .sidebar.open {
    transform: none;
  }

  .collapse {
    display: none;
  }

  .close {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    margin-right: -6px;
    font-size: 20px;
    color: var(--text-3);
    border-radius: var(--r-md);
  }

  .close:active {
    background: var(--surface-hover);
  }

  .theme {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 2px;
    margin-bottom: 6px;
    padding: 3px;
    background: var(--surface-sunken);
    border: 1px solid var(--border-subtle);
    border-radius: var(--r-lg);
  }

  .th {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 36px;
    font-size: var(--text-sm);
    font-weight: 550;
    color: var(--text-3);
    border-radius: var(--r-md);
    -webkit-tap-highlight-color: transparent;
    transition: color var(--t-fast), background var(--t-fast), box-shadow var(--t-fast);
  }

  .th.on {
    color: var(--text);
    background: var(--surface);
    box-shadow: var(--shadow-sm), 0 0 0 1px var(--border-subtle);
  }

  .th-ic {
    width: 16px;
    height: 16px;
  }

  .th.on .th-ic {
    color: var(--brand);
  }

  /* Con notch o barra de gestos: nada queda debajo */
  .sidebar {
    padding-top: max(14px, env(safe-area-inset-top));
    padding-bottom: max(12px, env(safe-area-inset-bottom));
  }

  .scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: var(--z-sidebar);
    background: var(--overlay);
  }

  /* Cajón del móvil: filas de 44 px, cómodas para el dedo */
  .item {
    height: 44px;
  }
}
</style>
