import { eq } from 'drizzle-orm'

export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event)
  const input = await readInput(event, expenseInputSchema)
  const id = await saveExpense(company.id, user.id, input)
  // Con la aprobación activada, lo que registra un miembro espera el visto bueno: se avisa a quien aprueba
  const e = tables.expenses
  const [row] = await useDb().select({ approval: e.approval, total: e.total, supplier: e.supplier, description: e.description }).from(e).where(eq(e.id, id))
  if (row?.approval === 'pending') {
    void notifyCompany(company.id, {
      title: `${user.name.split(' ')[0]} ha registrado un gasto`,
      body: `${row.supplier?.name ?? row.description ?? 'Gasto'} · ${eurText(row.total)}: apruébalo o recházalo`,
      url: '/gastos?aprobacion=pending&anio=todos',
      tag: 'approvals',
    })
  }
  await audit(event, { companyId: company.id, userId: user.id, action: 'expense.create', entity: 'expense', entityId: id })
  return { id }
})
