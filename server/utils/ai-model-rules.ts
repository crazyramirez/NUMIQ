/** Lo que cambia de un modelo de OpenAI a otro. Sin dependencias: se prueba en scripts/ai-models.test.mjs */

export type AiEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high'

/** De gpt-5.6 en adelante escribir en la caché se cobra (1,25 × la entrada) y se decide hasta dónde se guarda */
export const paysCacheWrites = (model: string) => /^gpt-(5\.[6-9]|[6-9])/.test(model)

/** Nivel de razonamiento que admite el modelo; undefined si no razona */
export function reasoningFor(model: string, effort: AiEffort = 'low'): { effort: AiEffort } | undefined {
  if (!/^(gpt-[5-9]|o\d)/.test(model)) return undefined
  // La primera generación de gpt-5 no conoce "none"; los grandes de gpt-6 (Sol y Astra) razonan siempre
  if (effort === 'none' && /^gpt-5(-|$)/.test(model)) return { effort: 'minimal' }
  if ((effort === 'none' && /^gpt-6.*-(sol|astra)/.test(model)) || (effort === 'minimal' && /^gpt-[6-9]/.test(model))) return { effort: 'low' }
  return { effort }
}

/**
 * Instrucciones que se repiten en cada petición. En los modelos que cobran la escritura en caché se marca aquí
 * el final de lo reutilizable: el resto (un documento que no se vuelve a enviar) no paga ese recargo.
 */
export function cacheableText(model: string, text: string) {
  return paysCacheWrites(model) ? [{ type: 'input_text', text, prompt_cache_breakpoint: { mode: 'explicit' } }] : text
}
