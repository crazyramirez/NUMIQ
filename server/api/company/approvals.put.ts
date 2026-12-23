/** Activa o desactiva la aprobación de gastos del equipo */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event, 'admin')
  const input = await readInput(event, approvalSettingsSchema)
  const settings = await updateCompanySettings(company.id, () => ({ approvals: input }))
  await audit(event, { companyId: company.id, userId: user.id, action: 'approvals.settings', data: input })
  return approvalSettings({ settings })
})
