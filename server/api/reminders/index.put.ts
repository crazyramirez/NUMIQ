/** Activa o ajusta los recordatorios automáticos de cobro */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event, 'admin')
  const input = await readInput(event, reminderSettingsSchema)
  if (input.enabled && !mailEnabled()) throw createError({ statusCode: 503, statusMessage: mailMissingMessage() })
  await updateCompanySettings(company.id, () => ({ reminders: input }))
  await audit(event, { companyId: company.id, userId: user.id, action: 'reminders.settings', data: { enabled: input.enabled, days: input.days } })
  return { settings: input }
})
