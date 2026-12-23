import { z } from 'zod'

type Company = typeof tables.companies.$inferSelect

/** Plantillas de página de la empresa (condiciones generales, garantías…), en companies.settings.pageTemplates */
export function pageTemplatesOf(company: Pick<Company, 'settings'>): PageTemplate[] {
  const list = (company.settings as { pageTemplates?: unknown } | null)?.pageTemplates
  return Array.isArray(list) ? list as PageTemplate[] : []
}

export const pageTemplateInput = z.object({
  /** Con id: se sobrescribe esa plantilla */
  id: z.string().regex(/^[a-z0-9]{4,16}$/).optional(),
  name: z.string().trim().min(1, 'Ponle un nombre a la plantilla').max(80, 'Máximo 80 caracteres'),
  page: docPageSchema,
})

/** Cambia la lista partiendo de la que hay guardada en ese momento, no de la que se leyó al empezar */
export async function changePageTemplates(companyId: number, change: (list: PageTemplate[]) => PageTemplate[]) {
  const settings = await updateCompanySettings(companyId, current => ({ pageTemplates: change(pageTemplatesOf({ settings: current })) }))
  return pageTemplatesOf({ settings })
}
