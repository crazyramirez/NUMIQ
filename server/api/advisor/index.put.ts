/** Guarda los datos del gestor o asesoría de la empresa */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event, 'admin')
  const advisor = await readInput(event, advisorSchema)
  const settings = await updateCompanySettings(company.id, () => ({ advisor }))
  await audit(event, { companyId: company.id, userId: user.id, action: 'advisor.update' })
  return { advisor: advisorOf({ settings }) }
})
