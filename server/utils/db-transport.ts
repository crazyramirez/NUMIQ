/**
 * Cómo se protege la contraseña de MySQL al conectar. MySQL 8 pide la clave pública del servidor la primera vez
 * que entra un usuario. Sin cifrar solo se acepta dentro del propio equipo: por la red, alguien en medio podría
 * dar la suya y quedarse con la contraseña. Con la base de datos en otro servidor:
 *  - NUXT_DATABASE_SSL=true: conexión cifrada y con el certificado comprobado
 *  - NUXT_DATABASE_TRUSTED_NETWORK=true: red privada de confianza (Docker, red interna del hosting)
 */
export function dbTransport(host: string, env: Record<string, string | undefined> = process.env) {
  if (env.NUXT_DATABASE_SSL === 'true') return { ssl: {} }
  const local = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(host)
  return { allowPublicKeyRetrieval: local || env.NUXT_DATABASE_TRUSTED_NETWORK === 'true' }
}
