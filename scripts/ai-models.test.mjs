import test from 'node:test'
import assert from 'node:assert/strict'
import { AI_MODE_INFO, AI_MODES, DEFAULT_AI_MODE, aiModelLabel, isAiMode } from '../shared/utils/ai-models.ts'
import { cacheableText, paysCacheWrites, reasoningFor } from '../server/utils/ai-model-rules.ts'
import { asksForAll, compactJson, historyWindow, isWideFilter, reachesAll } from '../server/utils/assistant-input.ts'
import { aiCostUsd, knownModel } from '../server/utils/ai-pricing.ts'

globalThis.useRuntimeConfig = () => ({ openaiPrices: '' })
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`)

test('Modos de IA: todos sus modelos tienen tarifa y el recomendado existe', () => {
  assert.ok(isAiMode(DEFAULT_AI_MODE))
  assert.equal(isAiMode('gratis'), false)
  assert.equal(isAiMode(null), false)
  for (const mode of AI_MODES) for (const k of ['chat', 'docs', 'review']) assert.ok(knownModel(AI_MODE_INFO[mode][k]), `${mode}.${k}`)
})

test('Modos de IA: cada uno cuesta más que el anterior', () => {
  const cost = mode => aiCostUsd(AI_MODE_INFO[mode].chat, { input: 10_000, cached: 8000, cacheWrite: 2000, output: 200 })
  for (let i = 1; i < AI_MODES.length; i++) assert.ok(cost(AI_MODES[i]) > cost(AI_MODES[i - 1]), AI_MODES[i])
})

test('Nombres de los modelos', () => {
  assert.equal(aiModelLabel('gpt-6.1-terra'), 'GPT-6.1 Terra')
  assert.equal(aiModelLabel('gpt-6-luna-2026-09-01'), 'GPT-6 Luna')
  assert.equal(aiModelLabel('gpt-5.4-mini'), 'GPT-5.4 mini')
  assert.equal(aiModelLabel('gpt-5.5'), 'GPT-5.5')
  assert.equal(aiModelLabel('otro'), 'otro')
})

test('Coste: caché, escritura en caché y contexto largo por petición', () => {
  near(aiCostUsd('gpt-6.1-terra', { input: 1_000_000, cached: 0, output: 0 }), 1 * 2)
  near(aiCostUsd('gpt-6.1-terra', { input: 1_000_000, cached: 0, output: 0 }, null, 10), 1)
  near(aiCostUsd('gpt-6.1-terra', { input: 10_000, cached: 9000, cacheWrite: 1000, output: 100 }), (9000 * 0.05 + 1000 * 1.25 + 100 * 5) / 1e6)
  // La tarifa de una versión con fecha es la de su modelo
  near(aiCostUsd('gpt-6-luna-2026-09-01', { input: 1000, cached: 0, output: 1000 }), 0.6 / 1000)
})

test('Razonamiento: nunca se pide un nivel que el modelo rechaza', () => {
  assert.deepEqual(reasoningFor('gpt-6-luna', 'none'), { effort: 'none' })
  assert.deepEqual(reasoningFor('gpt-6.1-terra', 'none'), { effort: 'none' })
  assert.deepEqual(reasoningFor('gpt-6.2-sol', 'none'), { effort: 'low' })
  assert.deepEqual(reasoningFor('gpt-6.3-astra', 'none'), { effort: 'low' })
  assert.deepEqual(reasoningFor('gpt-6-luna', 'minimal'), { effort: 'low' })
  assert.deepEqual(reasoningFor('gpt-5-mini', 'none'), { effort: 'minimal' })
  assert.deepEqual(reasoningFor('gpt-5.4-mini', 'none'), { effort: 'none' })
  assert.deepEqual(reasoningFor('gpt-6.2-sol', 'medium'), { effort: 'medium' })
  assert.equal(reasoningFor('gpt-4o', 'low'), undefined)
})

test('Caché: solo se marca en los modelos que cobran la escritura', () => {
  for (const m of ['gpt-5.6-luna', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.3-astra']) assert.equal(paysCacheWrites(m), true, m)
  for (const m of ['gpt-5.5', 'gpt-5.4-mini', 'gpt-5', 'gpt-4o']) assert.equal(paysCacheWrites(m), false, m)
  assert.equal(cacheableText('gpt-5.5', 'hola'), 'hola')
  assert.deepEqual(cacheableText('gpt-6-luna', 'hola'), [{ type: 'input_text', text: 'hola', prompt_cache_breakpoint: { mode: 'explicit' } }])
})

test('Historial: conserva los 20 últimos y no cambia de principio en cada pregunta', () => {
  const list = n => Array.from({ length: n }, (_, i) => i)
  for (let n = 0; n <= 95; n++) {
    const w = historyWindow(list(n))
    assert.ok(w.length <= 30 && w.length >= Math.min(n, 20), `${n} → ${w.length}`)
    assert.equal(w.at(-1), n ? n - 1 : undefined)
  }
  const starts = new Set(list(20).map(i => historyWindow(list(31 + i))[0]))
  assert.equal(starts.size, 2)
})

test('Resultados: se quitan los campos vacíos, no los ceros ni los falsos', () => {
  assert.equal(compactJson({ a: null, b: 0, c: false, d: '', e: [{ x: null, y: 1 }] }), '{"b":0,"c":false,"d":"","e":[{"y":1}]}')
})

test('Borrar todo: solo si el usuario lo ha dicho', () => {
  for (const t of ['Borra todas las facturas', 'sí, todas', 'Elimina TODO', 'vacía el catálogo', 'borra el banco entero']) assert.equal(asksForAll([{ role: 'user', content: t }]), true, t)
  for (const t of ['Borra las facturas', 'elimina los gastos', 'sí', 'quita los clientes', '']) assert.equal(asksForAll([{ role: 'user', content: t }]), false, t)
  const reply = (q, a) => asksForAll([{ role: 'user', content: 'Borra las facturas' }, { role: 'assistant', content: q }, { role: 'user', content: a }])
  assert.equal(reply('¿Quieres borrarlas todas?', 'Sí, adelante'), true)
  assert.equal(reply('¿Quieres borrarlas todas?', 'no'), false)
  assert.equal(reply('¿Borro las de Paloma?', 'sí'), false)
  assert.equal(asksForAll([]), false)
})

test('Borrar todo: se detecta aunque el modelo lo pida con ids o por tipo', () => {
  const f = o => ({ ids: null, todos: false, nombres: null, texto: null, estado: null, tipo: null, categoria: null, desde: null, importe_min: null, ...o })
  for (const o of [{ todos: true }, {}, { todos: true, tipo: 'cliente' }, { tipo: 'servicio' }]) assert.equal(isWideFilter(f(o)), true, JSON.stringify(o))
  for (const o of [{ ids: [1] }, { nombres: ['Paloma'] }, { todos: true, estado: 'borrador' }, { tipo: 'ticket' }, { importe_min: 0 }]) assert.equal(isWideFilter(f(o)), false, JSON.stringify(o))
  assert.equal(reachesAll(f({ ids: [3, 1, 2] }), [[1, 2, 3]]), true)
  assert.equal(reachesAll(f({ ids: [1, 2] }), [[1, 2, 3]]), false)
  assert.equal(reachesAll(f({ ids: [1, 2] }), [[1, 2]]), false)
  assert.equal(reachesAll(f({ ids: [1, 2, 3] }), []), false)
})
