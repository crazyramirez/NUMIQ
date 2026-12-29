/**
 * Compilación que está sirviendo este proceso: la misma que va escrita en la página. El aviso «Nueva versión» se
 * compara con ella y no con _nuxt/builds/latest.json, que es un archivo suelto y puede ser de otra compilación
 * (un despliegue a medias): entonces recargar no cambiaría nada y el aviso volvería siempre.
 */
export default defineEventHandler((event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  return { id: useRuntimeConfig(event).app.buildId }
})
