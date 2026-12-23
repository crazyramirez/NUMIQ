/** Guarda el enlace de pago y el Bizum que verán los clientes en sus facturas */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event, 'admin')
  const input = await readInput(event, onlinePaymentsSchema)
  const settings = await updateCompanySettings(company.id, () => ({ payments: input }))
  await audit(event, { companyId: company.id, userId: user.id, action: 'payments.settings', data: { link: !!input.link, bizum: !!input.bizum } })
  return onlinePaymentsOf({ settings })
})
