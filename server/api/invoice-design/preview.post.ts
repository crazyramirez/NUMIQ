/** PDF de muestra con un diseño aún sin guardar (vista previa en vivo de Ajustes) */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event, 'advisor')
  // Se pide mientras se edita el diseño: el tope solo frena un bucle
  limitUse('design-preview', { userId: user.id, companyId: company.id }, 300, 10 * 60_000, 'Demasiadas vistas previas seguidas: espera un momento')
  const q = getQuery(event)
  const docKind = q.kind === 'quote' ? 'quote' : 'invoice'
  const design = await readInput(event, designInputSchema)
  const buffer = await designPreviewPdf(company, design, docKind)
  setResponseHeaders(event, { 'content-type': 'application/pdf', 'cache-control': 'no-store' })
  return buffer
})
