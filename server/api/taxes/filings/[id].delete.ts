/** Deshace el registro de una presentación (por si se marcó por error). El justificante sigue en el archivo. */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompanyOrAdvisor(event, 'taxes')
  const id = idParam(event)
  if (!await unmarkFiled(company.id, [id])) throw createError({ statusCode: 404, statusMessage: 'Presentación no encontrada' })
  await audit(event, { companyId: company.id, userId: user.id, action: 'tax.unfiled', entity: 'tax_filing', entityId: id })
  return { ok: true }
})
