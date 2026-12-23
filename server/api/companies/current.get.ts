/**
 * Datos de la empresa activa para Ajustes y el editor. Sin los ajustes internos ni las rutas de los archivos,
 * que la pantalla no usa; el IBAN va para todos porque se imprime en las facturas.
 */
export default defineEventHandler(async (event) => {
  const { company, role } = await requireCompany(event, 'advisor')
  const { settings: _settings, logoPath: _logo, emailSignaturePath: _signature, ...visible } = company
  return { ...visible, role }
})
