/** Borra una plantilla de página (los documentos que ya la usan no cambian) */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event)
  const id = getRouterParam(event, 'id') ?? ''
  const next = await changePageTemplates(company.id, (list) => {
    if (!list.some(t => t.id === id)) throw createError({ statusCode: 404, statusMessage: 'Plantilla no encontrada' })
    return list.filter(t => t.id !== id)
  })
  await audit(event, { companyId: company.id, userId: user.id, action: 'sales.page_template_delete', data: { id } })
  return next
})
