import { and, eq } from 'drizzle-orm'
import type { CalendarItem } from '../../shared/utils/calendar'

/**
 * Calendarios externos: la dirección iCal secreta de Google Calendar, un calendario público de
 * iCloud o el enlace ICS de Outlook. El servidor lo descarga (solo direcciones públicas, nunca la
 * red interna), expande las repeticiones y lo guarda unos minutos.
 */

const FRESH_MS = 20 * 60_000
const MAX_BYTES = 6 * 1024 * 1024
const TIMEOUT_MS = 12_000

/** webcal:// → https://; solo http(s) */
export function normalizeFeedUrl(raw: string) {
  const s = raw.trim().replace(/^webcals?:\/\//i, 'https://')
  let url: URL
  try {
    url = new URL(s)
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Pega la dirección completa del calendario (empieza por https:// o webcal://)', data: { field: 'url' } })
  }
  if (!['https:', 'http:'].includes(url.protocol)) throw createError({ statusCode: 400, statusMessage: 'La dirección debe empezar por https:// o webcal://', data: { field: 'url' } })
  if (url.username || url.password) throw createError({ statusCode: 400, statusMessage: 'La dirección no puede llevar usuario ni contraseña', data: { field: 'url' } })
  return url.toString()
}

/** Descarga el .ics (solo de direcciones públicas, también tras cada redirección) */
export async function fetchIcs(raw: string) {
  const res = await fetchPublic(normalizeFeedUrl(raw), {
    maxBytes: MAX_BYTES,
    timeoutMs: TIMEOUT_MS,
    headers: { 'accept': 'text/calendar, text/plain;q=0.8, */*;q=0.5', 'user-agent': 'NUMIQ-Calendar/1.0' },
  })
  if (res.status === 401 || res.status === 403) throw new Error('El calendario no es público o la dirección secreta ha cambiado')
  if (res.status === 404) throw new Error('No existe ningún calendario en esa dirección')
  if (res.status < 200 || res.status >= 300) throw new Error(`El servidor del calendario respondió ${res.status}`)
  return res.body.toString('utf8')
}

/** Ventana que se guarda: medio año atrás y año y medio adelante */
function feedWindow() {
  const today = madridToday()
  return { from: shiftDays(today, -190), to: shiftDays(today, 550) }
}

type Feed = typeof tables.calendarFeeds.$inferSelect

/** Motivo para el usuario: los errores de red de Node (con direcciones internas) no se enseñan */
function feedError(err: unknown) {
  const e = err as Error & { code?: string }
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return 'El calendario tarda demasiado en responder'
  return e.code || !e.message ? 'No se pudo conectar con el servidor del calendario' : e.message
}

export async function syncFeed(feed: Feed) {
  const db = useDb()
  try {
    const text = await fetchIcs(feed.url)
    const { from, to } = feedWindow()
    const events = parseIcs(text, from, to)
    await db.update(tables.calendarFeeds).set({ cache: events, lastSyncAt: new Date(), lastError: null }).where(eq(tables.calendarFeeds.id, feed.id))
    return { ok: true as const, count: events.length, events }
  }
  catch (err) {
    const message = feedError(err)
    await db.update(tables.calendarFeeds).set({ lastSyncAt: new Date(), lastError: message.slice(0, 300) }).where(eq(tables.calendarFeeds.id, feed.id))
    return { ok: false as const, error: message }
  }
}

const syncing = new Map<number, Promise<unknown>>()

/** Una sincronización por calendario a la vez */
export function syncFeedOnce(feed: Feed) {
  const running = syncing.get(feed.id)
  if (running) return running
  const p = syncFeed(feed).finally(() => syncing.delete(feed.id))
  syncing.set(feed.id, p)
  return p
}

export async function feedItems(companyId: number, userId: number, from: string, to: string): Promise<CalendarItem[]> {
  const feeds = await useDb().select().from(tables.calendarFeeds)
    .where(and(eq(tables.calendarFeeds.companyId, companyId), eq(tables.calendarFeeds.userId, userId), eq(tables.calendarFeeds.active, true)))
  const out: CalendarItem[] = []
  await Promise.all(feeds.map(async (f) => {
    let events = f.cache ?? []
    const stale = !f.lastSyncAt || Date.now() - new Date(f.lastSyncAt).getTime() > FRESH_MS
    if (!f.lastSyncAt) {
      // Primera vez: se espera (con su límite de tiempo); después, se refresca sin hacer esperar
      const r = await syncFeedOnce(f) as Awaited<ReturnType<typeof syncFeed>>
      if (r.ok) events = r.events
    }
    else if (stale) {
      void syncFeedOnce(f)
    }
    const color = isCalendarColor(f.color) ? f.color : 'slate'
    for (const e of events) {
      if ((e.endDate ?? e.date) < from || e.date > to) continue
      out.push({
        id: `feed-${f.id}-${e.uid}`,
        layer: 'feed',
        type: 'external',
        title: e.title,
        subtitle: f.name,
        date: e.date,
        endDate: e.endDate ?? null,
        time: e.time ?? null,
        endTime: e.endTime ?? null,
        color,
        icon: 'ph:calendar-blank',
        location: e.location ?? null,
        notes: e.notes ?? null,
        feedId: f.id,
      })
    }
  }))
  return out
}
