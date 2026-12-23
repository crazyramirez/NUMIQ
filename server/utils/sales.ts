import { randomBytes } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, max, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { PartySnapshot } from '../db/schema'
import type { SalesInvoiceLink, SalesSourceLink } from '../../shared/types/sales-links'

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD')

export const salesLineSchema = z.object({
  itemId: z.number().int().positive().nullish(),
  // Vacío solo en las facturas «solo descripción» (todas las líneas sin concepto): se comprueba al guardar
  description: z.string().trim().max(2000),
  quantity: z.number().finite().min(-999999).max(999999),
  unitPrice: z.number().finite().min(-99999999).max(99999999),
  discountPct: z.number().min(0).max(100).default(0),
  vatRate: z.number().min(0).max(100),
  surchargeRate: z.number().min(0).max(100).default(0),
  irpfApplies: z.boolean().default(true),
})

export const salesInputSchema = z.object({
  number: z.string().trim().max(40).nullish(),
  kind: z.enum(['quote', 'proforma', 'invoice', 'rectifying']).default('invoice'),
  seriesId: z.number().int().positive().nullish(),
  contactId: z.number().int().positive().nullish(),
  customerReference: z.string().trim().max(80, 'Máximo 80 caracteres').nullish(),
  issueDate: isoDate,
  dueDate: isoDate.nullish(),
  operationDate: isoDate.nullish(),
  irpfRate: z.number().min(0).max(100).default(0),
  /** null: el documento no lleva forma de pago */
  paymentMethod: z.enum(DOC_PAYMENT_METHODS).nullable().default('transfer'),
  description: richDocSchema.nullish(),
  notes: z.string().max(5000).nullish(),
  terms: z.string().max(5000).nullish(),
  rectifiesId: z.number().int().positive().nullish(),
  rectificationCode: z.enum(['R1', 'R2', 'R3', 'R4', 'R5']).nullish(),
  rectificationReason: z.string().max(255).nullish(),
  lines: z.array(salesLineSchema).min(1, 'Añade al menos una línea').max(500),
  /** «Solo descripción»: los conceptos de antes, para recuperarlos al volver (sin enviar = no se tocan) */
  keptLines: z.array(salesLineSchema).max(500).nullish(),
  /** Páginas adicionales (condiciones, memoria, fotos…); sin enviar = no se tocan */
  extraPages: docPagesSchema.nullish(),
  /** Firma: null = lo que diga Ajustes; sin enviar = no se toca */
  sign: z.boolean().nullable().optional(),
  signatureId: z.number().int().positive().nullable().optional(),
})

export type SalesInput = z.infer<typeof salesInputSchema>

export function companySnapshot(c: typeof tables.companies.$inferSelect): PartySnapshot {
  return {
    name: c.legalName,
    nif: c.nif, email: c.email, address: c.address, postalCode: c.postalCode, city: c.city, province: c.province, country: c.country,
  }
}

export function contactSnapshot(c: Pick<typeof tables.contacts.$inferSelect, 'name' | 'nif' | 'email' | 'address' | 'postalCode' | 'city' | 'province' | 'country'>): PartySnapshot {
  return { name: c.name, nif: c.nif, email: c.email, address: c.address, postalCode: c.postalCode, city: c.city, province: c.province, country: c.country }
}

async function defaultSeriesId(companyId: number, kind: SalesInput['kind']) {
  const [s] = await useDb().select({ id: tables.series.id }).from(tables.series)
    .where(and(eq(tables.series.companyId, companyId), eq(tables.series.kind, kind), isNull(tables.series.archivedAt)))
    .orderBy(desc(tables.series.isDefault))
    .limit(1)
  return s?.id ?? null
}

/**
 * La serie y la factura rectificada que llegan de fuera han de ser de la empresa (y del tipo que toca).
 * `current`: el documento que se edita; la serie que ya tenía vale aunque hoy no se pudiera elegir.
 */
async function assertDocumentRefs(companyId: number, input: Pick<SalesInput, 'kind' | 'seriesId' | 'rectifiesId'>, current?: { seriesId: number | null }) {
  const db = useDb()
  if (input.seriesId) {
    const [s] = await db.select({ kind: tables.series.kind, archivedAt: tables.series.archivedAt }).from(tables.series)
      .where(and(eq(tables.series.id, input.seriesId), eq(tables.series.companyId, companyId)))
    if (!s || (current?.seriesId !== input.seriesId && (s.kind !== input.kind || s.archivedAt))) {
      throw createError({ statusCode: 400, statusMessage: 'Elige una serie de numeración de este tipo de documento', data: { field: 'seriesId' } })
    }
  }
  if (input.rectifiesId) {
    const s = tables.salesDocuments
    const [original] = await db.select({ id: s.id }).from(s)
      .where(and(eq(s.id, input.rectifiesId), eq(s.companyId, companyId), inArray(s.kind, ['invoice', 'rectifying'])))
    if (!original) throw createError({ statusCode: 400, statusMessage: 'No se encuentra la factura que rectifica', data: { field: 'rectifiesId' } })
  }
}

/** Artículos de las líneas que son de la empresa: el resto (borrados o ajenos) se guardan como línea suelta */
export async function ownItemIds(companyId: number, lines: Array<{ itemId?: number | null }>) {
  const ids = [...new Set(lines.map(l => l.itemId).filter((x): x is number => !!x))]
  if (!ids.length) return new Set<number>()
  const rows = await useDb().select({ id: tables.items.id }).from(tables.items)
    .where(and(eq(tables.items.companyId, companyId), inArray(tables.items.id, ids)))
  return new Set(rows.map(r => r.id))
}

/** Ningún otro documento del mismo tipo (facturas con rectificativas, presupuestos, proformas) lleva ese número */
async function assertNumberFree(tx: Pick<ReturnType<typeof useDb>, 'select'>, companyId: number, kind: string, number: string, exceptId?: number) {
  const s = tables.salesDocuments
  const [dup] = await tx.select({ id: s.id }).from(s)
    .where(and(eq(s.companyId, companyId), inArray(s.kind, numberFamily(kind)), eq(s.number, number), exceptId ? ne(s.id, exceptId) : undefined))
    .limit(1)
  if (dup) {
    const what = kind === 'quote' ? 'un presupuesto' : kind === 'proforma' ? 'una proforma' : 'una factura'
    throw createError({ statusCode: 409, statusMessage: `Ya tienes ${what} con el número ${number}`, data: { field: 'number' } })
  }
}

/** Crea o actualiza un documento. Las facturas emitidas sin VeriFactu o importadas se pueden modificar. */
export async function saveSalesDraft(companyId: number, userId: number, input: SalesInput, id?: number) {
  const db = useDb()
  if (isConceptless(input.lines)) {
    if (!richToPlain(input.description)?.trim()) throw createError({ statusCode: 400, statusMessage: 'Sin conceptos, describe el trabajo en la descripción', data: { field: 'description' } })
  }
  else {
    const blank = input.lines.findIndex(l => !l.description.trim())
    if (blank >= 0) throw createError({ statusCode: 400, statusMessage: 'Describe el concepto', data: { field: `lines.${blank}.description` } })
  }
  if (input.contactId) {
    const [c] = await db.select({ id: tables.contacts.id }).from(tables.contacts)
      .where(and(eq(tables.contacts.id, input.contactId), eq(tables.contacts.companyId, companyId)))
    if (!c) throw createError({ statusCode: 400, statusMessage: 'Cliente no encontrado' })
  }
  const [current] = id
    ? await db.select({ seriesId: tables.salesDocuments.seriesId }).from(tables.salesDocuments)
        .where(and(eq(tables.salesDocuments.id, id), eq(tables.salesDocuments.companyId, companyId)))
    : []
  await assertDocumentRefs(companyId, input, current)
  const ownItems = await ownItemIds(companyId, [...input.lines, ...(input.keptLines ?? [])])
  const ownItem = (itemId?: number | null) => (itemId && ownItems.has(itemId) ? itemId : null)
  const totals = computeTotals(input.lines, input.irpfRate)
  const values: Record<string, unknown> = {
    kind: input.kind,
    seriesId: input.seriesId ?? await defaultSeriesId(companyId, input.kind),
    contactId: input.contactId ?? null,
    customerReference: input.customerReference || null,
    issueDate: input.issueDate,
    dueDate: input.dueDate ?? null,
    operationDate: input.operationDate ?? null,
    irpfRate: input.irpfRate,
    paymentMethod: input.paymentMethod,
    description: input.description ?? null,
    notes: input.notes ?? null,
    terms: input.terms ?? null,
    rectifiesId: input.rectifiesId ?? null,
    rectificationCode: input.rectificationCode ?? null,
    rectificationReason: input.rectificationReason ?? null,
    subtotal: totals.subtotal,
    discountTotal: totals.discountTotal,
    taxBase: totals.taxBase,
    vatTotal: totals.vatTotal,
    surchargeTotal: totals.surchargeTotal,
    irpfTotal: totals.irpfTotal,
    total: totals.total,
  }
  // Con conceptos no hace falta guardar ninguno aparte; en «Solo descripción», los que mande el editor
  if (!isConceptless(input.lines)) values.keptLines = null
  else if (input.keptLines !== undefined) {
    values.keptLines = input.keptLines?.length
      ? input.keptLines.map(l => ({ ...l, itemId: ownItem(l.itemId), discountPct: l.discountPct ?? 0, surchargeRate: l.surchargeRate ?? 0, irpfApplies: l.irpfApplies ?? true }))
      : null
  }
  if (input.extraPages !== undefined) values.extraPages = input.extraPages ?? null
  if (input.sign !== undefined) values.sign = input.sign
  if (input.signatureId !== undefined) {
    if (input.signatureId) await findSignature(companyId, input.signatureId)
    values.signatureId = input.signatureId
  }

  return db.transaction(async (tx) => {
    let docId = id
    if (docId) {
      const [doc] = await tx.select({
        id: tables.salesDocuments.id,
        status: tables.salesDocuments.status,
        kind: tables.salesDocuments.kind,
        imported: tables.salesDocuments.imported,
        number: tables.salesDocuments.number,
        contactId: tables.salesDocuments.contactId,
        seriesId: tables.salesDocuments.seriesId,
        year: tables.salesDocuments.year,
      }).from(tables.salesDocuments)
        .where(and(eq(tables.salesDocuments.id, docId), eq(tables.salesDocuments.companyId, companyId)))
      if (!doc) throw createError({ statusCode: 404, statusMessage: 'Documento no encontrado' })

      if (doc.status !== 'draft' && values.kind !== 'quote' && values.kind !== 'proforma' && !doc.imported) {
        const [hasVf] = await tx.select({ id: tables.verifactuRecords.id })
          .from(tables.verifactuRecords)
          .where(and(eq(tables.verifactuRecords.companyId, companyId), eq(tables.verifactuRecords.salesDocumentId, docId)))
          .limit(1)
        if (hasVf) {
          throw createError({ statusCode: 409, statusMessage: 'Esta factura tiene registro VeriFactu y no se puede modificar: emite una rectificativa' })
        }
      }

      const updateValues: Record<string, unknown> = { ...values }
      // Número a mano. Borrador: el suyo o vacío (automático al emitir). Emitido: nunca se queda sin número
      const manual = input.number === undefined ? undefined : input.number?.trim() || null
      if (manual !== undefined && manual !== doc.number && (doc.status === 'draft' || manual)) {
        if (manual) await assertNumberFree(tx, companyId, input.kind, manual, docId)
        updateValues.number = manual
        if (doc.status !== 'draft') {
          const seriesId = (values.seriesId as number | null) ?? null
          updateValues.sequence = seriesId ? await claimManualNumber(tx, companyId, seriesId, Number(input.issueDate.slice(0, 4)), manual!, docId) : null
        }
      }
      else if (doc.status !== 'draft' && doc.number) {
        // Mismo número en otro año u otra serie: la secuencia que tenía ya no le corresponde y chocaría allí
        const year = Number(input.issueDate.slice(0, 4))
        const seriesId = (values.seriesId as number | null) ?? null
        if (year !== doc.year || seriesId !== doc.seriesId) {
          updateValues.sequence = seriesId ? await claimManualNumber(tx, companyId, seriesId, year, doc.number, docId, { keepNumber: true }) : null
        }
      }
      if (doc.status !== 'draft') {
        const contact = input.contactId
          ? (await tx.select().from(tables.contacts).where(eq(tables.contacts.id, input.contactId)))[0]
          : undefined
        // Sin contacto desde antes (se eliminó la ficha): se conserva la copia de sus datos
        if (contact) updateValues.customer = contactSnapshot(contact)
        else if (doc.contactId) updateValues.customer = null
        updateValues.year = Number(input.issueDate.slice(0, 4))
      }

      await tx.update(tables.salesDocuments).set(updateValues).where(eq(tables.salesDocuments.id, docId))
      await tx.delete(tables.salesDocumentLines).where(eq(tables.salesDocumentLines.documentId, docId))
    }
    else {
      // Número escrito a mano: se guarda ya y se usa al emitir (vacío: el siguiente de la serie)
      const manual = input.number?.trim() || null
      if (manual) await assertNumberFree(tx, companyId, input.kind, manual)
      const [res] = await tx.insert(tables.salesDocuments).values({
        ...values,
        number: manual,
        companyId,
        status: 'draft',
        createdBy: userId,
      } as typeof tables.salesDocuments.$inferInsert).$returningId()
      docId = res!.id
    }
    await tx.insert(tables.salesDocumentLines).values(input.lines.map((l, position) => ({
      ...l,
      itemId: ownItem(l.itemId),
      documentId: docId!,
      position,
      base: lineAmounts(l).base,
    })))
    if (id) {
      await refreshPaidStatus(docId!, tx)
    }
    return docId!
  })
}

/**
 * Emite un borrador: número correlativo, datos de emisor y cliente congelados y, si es factura,
 * registro VeriFactu encadenado. Todo en una transacción.
 */
export async function issueSalesDocument(companyId: number, id: number) {
  const db = useDb()
  return db.transaction(async (tx) => {
    const [doc] = await tx.select().from(tables.salesDocuments)
      .where(and(eq(tables.salesDocuments.id, id), eq(tables.salesDocuments.companyId, companyId)))
      .for('update')
    if (!doc) throw createError({ statusCode: 404, statusMessage: 'Documento no encontrado' })
    if (doc.status !== 'draft') throw createError({ statusCode: 409, statusMessage: 'Este documento ya está emitido' })
    if (!doc.seriesId) throw createError({ statusCode: 400, statusMessage: 'Elige una serie de numeración' })
    const isInvoice = doc.kind === 'invoice' || doc.kind === 'rectifying'
    if (isInvoice && !doc.contactId) throw createError({ statusCode: 400, statusMessage: 'La factura necesita un cliente' })
    const series = await lockSeries(tx, companyId, doc.seriesId)

    const [company] = await tx.select().from(tables.companies).where(eq(tables.companies.id, companyId))
    const contact = doc.contactId
      ? (await tx.select().from(tables.contacts).where(eq(tables.contacts.id, doc.contactId)))[0]
      : undefined
    if (isInvoice && !contact?.nif) throw createError({ statusCode: 400, statusMessage: 'El cliente necesita NIF para emitir una factura completa' })

    const year = Number(doc.issueDate.slice(0, 4))
    if (isInvoice) {
      // Correlatividad: no se puede emitir con fecha anterior a la última factura de la serie
      const [last] = await tx.select({ d: max(tables.salesDocuments.issueDate) }).from(tables.salesDocuments)
        .where(and(eq(tables.salesDocuments.companyId, companyId), eq(tables.salesDocuments.seriesId, doc.seriesId), series.yearlyReset ? eq(tables.salesDocuments.year, year) : undefined, isNotNull(tables.salesDocuments.number), ne(tables.salesDocuments.status, 'draft'), ne(tables.salesDocuments.id, id)))
      if (last?.d && last.d > doc.issueDate) {
        throw createError({ statusCode: 409, statusMessage: `La fecha no puede ser anterior a la última factura de la serie (${last.d})` })
      }
    }

    // Número escrito a mano en el borrador, o el siguiente de la serie
    let number: string
    let sequence: number | null
    if (doc.number) {
      await assertNumberFree(tx, companyId, doc.kind, doc.number, id)
      number = doc.number
      sequence = await claimManualNumber(tx, companyId, doc.seriesId, year, doc.number, id)
    }
    else {
      ({ sequence, number } = await takeNextNumber(tx, companyId, doc.seriesId, year))
    }
    await tx.update(tables.salesDocuments).set({
      number,
      sequence,
      year,
      status: 'issued',
      issuer: companySnapshot(company!),
      customer: contact ? contactSnapshot(contact) : null,
      publicToken: randomBytes(24).toString('base64url'),
    }).where(eq(tables.salesDocuments.id, id))

    // VeriFactu pospuesto como mínimo a 2028: desactivado de la app para no generar huellas ni bloquear edición
    const VERIFACTU_ACTIVE = false
    if (VERIFACTU_ACTIVE && isInvoice && company!.verifactuEnabled) {
      await createAltaRecord(tx, { ...doc, number }, company!.nif)
    }
    if (doc.kind === 'invoice' && doc.sourceId) {
      await tx.update(tables.salesDocuments).set({ status: 'invoiced' }).where(eq(tables.salesDocuments.id, doc.sourceId))
    }
    return number
  })
}

/** Recalcula lo cobrado de un documento y su estado */
export async function refreshPaidStatus(documentId: number, db: Pick<ReturnType<typeof useDb>, 'select' | 'update'> = useDb()) {
  const rows = await db.select({ amount: tables.payments.amount }).from(tables.payments).where(eq(tables.payments.salesDocumentId, documentId))
  const paid = round2(rows.reduce((s, r) => s + r.amount, 0))
  const [doc] = await db.select({ total: tables.salesDocuments.total, status: tables.salesDocuments.status, sentAt: tables.salesDocuments.sentAt, paidAt: tables.salesDocuments.paidAt }).from(tables.salesDocuments).where(eq(tables.salesDocuments.id, documentId))
  if (!doc) return
  const paidDiff = round2(Math.abs(doc.total) - Math.abs(paid))
  const isPaid = rows.length > 0 && (
    paidDiff <= 0.005 ||
    (paidDiff <= 1.00 && Math.abs(paid) >= Math.abs(doc.total) * 0.95)
  )
  const status = isPaid ? 'paid' : paid !== 0 ? 'partial' : (doc.status === 'paid' || doc.status === 'partial' ? doc.sentAt ? 'sent' : 'issued' : doc.status)
  await db.update(tables.salesDocuments).set({ paidTotal: paid, status, paidAt: status === 'paid' ? doc.paidAt ?? new Date() : null }).where(eq(tables.salesDocuments.id, documentId))
}

export const OPEN_STATUSES = ['issued', 'sent', 'partial'] as const

/** Emitido y con cobro pendiente */
export function isOpenStatus(status: string) {
  return (OPEN_STATUSES as readonly string[]).includes(status)
}

/** Facturas emitidas desde presupuestos: una consulta para todo el listado y siempre de la empresa. */
/**
 * Concepto corto de cada documento para las listas: su descripción en texto plano o, si no tiene,
 * sus líneas unidas con « · ».
 */
export async function salesConcepts(docs: Array<{ id: number, description: Parameters<typeof richToPlain>[0] }>) {
  const ids = docs.map(d => d.id)
  const lines = ids.length
    ? await useDb().select({ documentId: tables.salesDocumentLines.documentId, description: tables.salesDocumentLines.description })
      .from(tables.salesDocumentLines)
      .where(inArray(tables.salesDocumentLines.documentId, ids))
      .orderBy(tables.salesDocumentLines.position)
    : []
  const linesByDoc = new Map<number, string[]>()
  for (const l of lines) {
    const desc = l.description?.trim()
    if (desc) linesByDoc.set(l.documentId, [...(linesByDoc.get(l.documentId) ?? []), desc])
  }
  return new Map(docs.map((d) => {
    const descriptionText = richToPlain(d.description)?.replace(/\s+/g, ' ').trim() || null
    const docLines = linesByDoc.get(d.id) ?? []
    const linesSummary = docLines.length ? docLines.join(' · ') : null
    return [d.id, { descriptionText, linesSummary, conceptPreview: descriptionText || linesSummary || null }]
  }))
}

export async function loadQuoteInvoices(companyId: number, quoteIds: number[]) {
  const result = new Map<number, SalesInvoiceLink[]>()
  if (!quoteIds.length) return result
  const s = tables.salesDocuments
  const invoices = await useDb().select({ id: s.id, sourceId: s.sourceId, number: s.number, status: s.status }).from(s)
    .where(and(eq(s.companyId, companyId), inArray(s.sourceId, quoteIds), eq(s.kind, 'invoice'), ne(s.status, 'draft')))
    .orderBy(desc(s.issueDate), desc(s.id))
  for (const { sourceId, ...invoice } of invoices) {
    const links = result.get(sourceId!) ?? []
    links.push(invoice)
    result.set(sourceId!, links)
  }
  return result
}

/** Presupuesto o proforma → borrador de factura con las mismas líneas; el presupuesto queda aceptado */
export async function quoteToInvoice(company: typeof tables.companies.$inferSelect, userId: number, id: number) {
  const src = await loadSalesDocument(company.id, id)
  if (src.kind !== 'quote' && src.kind !== 'proforma') throw createError({ statusCode: 400, statusMessage: 'Solo se convierten presupuestos y proformas' })
  const today = madridToday()
  const design = await getCompanyDesign(company)
  const newId = await saveSalesDraft(company.id, userId, {
    kind: 'invoice',
    contactId: src.contactId,
    customerReference: src.customerReference,
    issueDate: today,
    // Como empiezan las facturas nuevas: con vencimiento o sin él
    dueDate: design.showDueDate ? shiftDays(today, src.contact?.paymentTermsDays ?? company.paymentTermsDays) : null,
    irpfRate: src.irpfRate,
    // Un presupuesto sin forma de pago: la de las facturas nuevas
    paymentMethod: src.paymentMethod ?? design.paymentMethod,
    description: src.description,
    notes: src.notes,
    terms: src.terms,
    lines: src.lines.map(l => ({
      itemId: l.itemId, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice,
      discountPct: l.discountPct, vatRate: l.vatRate, surchargeRate: l.surchargeRate, irpfApplies: l.irpfApplies,
    })),
    keptLines: src.keptLines,
    // La memoria, las fotos o las condiciones del presupuesto pasan a la factura (se pueden quitar en ella)
    extraPages: src.extraPages,
  })
  const db = useDb()
  await db.update(tables.salesDocuments).set({ sourceId: id })
    .where(and(eq(tables.salesDocuments.id, newId), eq(tables.salesDocuments.companyId, company.id)))
  if (src.status !== 'invoiced') {
    await db.update(tables.salesDocuments).set({ status: 'accepted' }).where(eq(tables.salesDocuments.id, id))
  }
  return newId
}

/**
 * Documento original (importado o escaneado) que se puede enviar al cliente con la factura: solo si
 * es suyo y de nadie más. Un Excel/CSV o un PDF con varias facturas llevaría datos de otros clientes.
 */
async function ownOriginal(companyId: number, id: number, fileId: number) {
  const db = useDb()
  const f = tables.files
  const [file] = await db.select({ id: f.id, originalName: f.originalName, mime: f.mime, size: f.size, kind: f.kind })
    .from(f).where(and(eq(f.id, fileId), eq(f.companyId, companyId)))
  // Ya adjunto: sale en la lista de adjuntos
  if (!file || file.kind === 'attachment' || /spreadsheet|excel|csv|tab-separated|zip/.test(file.mime)) return null
  const [sales, expenses] = await Promise.all([
    db.select({ id: tables.salesDocuments.id }).from(tables.salesDocuments)
      .where(and(eq(tables.salesDocuments.companyId, companyId), eq(tables.salesDocuments.fileId, fileId), ne(tables.salesDocuments.id, id))).limit(1),
    db.select({ id: tables.expenses.id }).from(tables.expenses)
      .where(and(eq(tables.expenses.companyId, companyId), eq(tables.expenses.fileId, fileId))).limit(1),
  ])
  if (sales.length || expenses.length) return null
  return { id: file.id, originalName: file.originalName, mime: file.mime, size: file.size }
}

export async function loadSalesDocument(companyId: number, id: number) {
  const db = useDb()
  const [doc] = await db.select().from(tables.salesDocuments)
    .where(and(eq(tables.salesDocuments.id, id), eq(tables.salesDocuments.companyId, companyId)))
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'Documento no encontrado' })
  const isQuoteFamily = doc.kind === 'quote' || doc.kind === 'proforma'
  const familyKinds = isQuoteFamily ? (['quote', 'proforma'] as const) : (['invoice', 'rectifying'] as const)

  // Anterior y siguiente en el orden de la lista: por fecha y número, con los borradores al final
  const d = tables.salesDocuments
  const position = sql`(${d.status} = 'draft', ${d.issueDate}, COALESCE(${d.sequence}, 0), ${d.id})`
  const here = sql`(${doc.status === 'draft' ? 1 : 0}, ${doc.issueDate}, ${doc.sequence ?? 0}, ${doc.id})`
  const neighbour = (side: 'prev' | 'next') => {
    const order = side === 'prev' ? desc : asc
    return db.select({ id: d.id, number: d.number }).from(d)
      .where(and(eq(d.companyId, companyId), inArray(d.kind, [...familyKinds]), side === 'prev' ? sql`${position} < ${here}` : sql`${position} > ${here}`))
      .orderBy(order(sql`${d.status} = 'draft'`), order(d.issueDate), order(sql`COALESCE(${d.sequence}, 0)`), order(d.id))
      .limit(1).then(r => r[0] ?? null)
  }

  const [lines, payments, contact, verifactu, emails, attachments, owner, invoiceLinks, prev, next, source, original] = await Promise.all([
    db.select().from(tables.salesDocumentLines).where(eq(tables.salesDocumentLines.documentId, id)).orderBy(tables.salesDocumentLines.position),
    db.select().from(tables.payments).where(eq(tables.payments.salesDocumentId, id)).orderBy(tables.payments.date),
    doc.contactId ? db.select().from(tables.contacts).where(eq(tables.contacts.id, doc.contactId)).then(r => r[0] ?? null) : null,
    db.select().from(tables.verifactuRecords).where(eq(tables.verifactuRecords.salesDocumentId, id)).orderBy(desc(tables.verifactuRecords.id)).limit(1).then(r => r[0] ?? null),
    db.select({
      id: tables.sentEmails.id, kind: tables.sentEmails.kind, to: tables.sentEmails.to, subject: tables.sentEmails.subject,
      status: tables.sentEmails.status, error: tables.sentEmails.error, withPdf: tables.sentEmails.withPdf, createdAt: tables.sentEmails.createdAt,
    }).from(tables.sentEmails).where(eq(tables.sentEmails.salesDocumentId, id)).orderBy(desc(tables.sentEmails.id)).limit(20),
    listAttachments(companyId, 'sales_document', id),
    db.select({ settings: tables.companies.settings, verifactuEnabled: tables.companies.verifactuEnabled }).from(tables.companies).where(eq(tables.companies.id, companyId)).then(r => r[0] ?? null),
    loadQuoteInvoices(companyId, isQuoteFamily ? [id] : []),
    neighbour('prev'),
    neighbour('next'),
    doc.sourceId
      ? db.select({ id: tables.salesDocuments.id, number: tables.salesDocuments.number, kind: tables.salesDocuments.kind, status: tables.salesDocuments.status })
        .from(tables.salesDocuments)
        .where(and(eq(tables.salesDocuments.id, doc.sourceId), eq(tables.salesDocuments.companyId, companyId)))
        .then(r => r[0] ?? null)
      : null,
    doc.fileId ? ownOriginal(companyId, id, doc.fileId) : null,
  ])
  const signing = await documentSignature(companyId, signingSettings({ settings: owner?.settings ?? null }), doc)
  const production = owner ? verifactuSettings(owner).environment === 'production' : false

  return {
    ...doc,
    invoices: invoiceLinks.get(id) ?? [],
    /** Presupuesto del que sale la factura */
    source: source as SalesSourceLink | null,
    lines,
    payments,
    emails,
    attachments,
    /** Archivo importado o escaneado del que sale la factura (si no figura ya entre los adjuntos) */
    original,
    /** Firma que se ve en el documento (null = sin firma) y si Ajustes la pone por defecto en su tipo */
    signature: signing.signature,
    signDefault: signing.byDefault,
    contact: contact ? contactView(contact) : null,
    hasVerifactu: false,
    canEdit: true,
    // VeriFactu desactivado de la vista y del PDF por ahora
    verifactu: null as ({ hash: string, qrUrl: string } & Record<string, any>) | null,
    prev,
    next,
  }
}
