import { z } from 'zod'

const schema = z.object({
  year: z.number().int().min(2000).max(2100),
  period: z.string().regex(FILING_PERIOD, 'Periodo no válido'),
  models: z.array(z.enum(FILING_MODELS)).min(1).max(6),
})

/** «Ya lo presenté»: marca de una vez los modelos que faltaban en un plazo, con el resultado que calcula NUMIQ */
export default defineEventHandler(async (event) => {
  const { company, user } = await requireCompanyOrAdvisor(event, 'taxes')
  const input = await readInput(event, schema)
  const done = await markFiled(company, input)
  for (const model of done.models) await audit(event, { companyId: company.id, userId: user.id, action: 'tax.filed', data: { model, period: `${input.period} ${input.year}`, quick: true } })
  return done
})
