import { z } from 'zod'

/** «No son el mismo»: esas fichas no se vuelven a proponer como duplicadas entre sí */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event)
  const { ids } = await readInput(event, z.object({ ids: z.array(z.number().int().positive()).min(2).max(50) }))
  await updateCompanySettings(company.id, (current) => {
    const pairs = new Set(notDuplicatePairs(current))
    for (const a of ids) for (const b of ids) if (a < b) pairs.add(pairKey(a, b))
    // Los últimos 5000 pares: de sobra para cualquier empresa
    return { contactsNotDuplicate: [...pairs].slice(-5000) }
  })
  await audit(event, { companyId: company.id, userId: user.id, action: 'contact.not_duplicate', entity: 'contact', data: { ids } })
  return { ok: true }
})
