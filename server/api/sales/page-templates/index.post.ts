/** Guarda una página como plantilla (nueva, o sobrescribe la del mismo id o nombre) */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompany(event)
  const input = await readInput(event, pageTemplateInput)
  const page = cleanPages([input.page as DocPage])?.[0]
  if (!page) throw createError({ statusCode: 400, statusMessage: 'La página está vacía: escribe algo o añade una imagen' })
  const tpl: PageTemplate = { id: pageId(), name: input.name, page: { ...page, id: 'tpl' + pageId().slice(0, 5) }, updatedAt: new Date().toISOString() }
  let replaced = false
  const list = await changePageTemplates(company.id, (current) => {
    const at = current.findIndex(t => (input.id && t.id === input.id) || t.name.toLowerCase() === input.name.toLowerCase())
    replaced = at >= 0
    if (!replaced && current.length >= 30) throw createError({ statusCode: 400, statusMessage: 'Máximo 30 plantillas: borra alguna que ya no uses' })
    if (replaced) tpl.id = current[at]!.id
    return replaced ? current.map((t, i) => (i === at ? tpl : t)) : [...current, tpl]
  })
  await audit(event, { companyId: company.id, userId: user.id, action: 'sales.page_template', data: { name: input.name, replaced } })
  return { template: tpl, list, replaced }
})
