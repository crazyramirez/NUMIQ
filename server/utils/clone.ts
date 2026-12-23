import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { getTableName, is } from 'drizzle-orm'
import { MySqlTable } from 'drizzle-orm/mysql-core'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import mysql from 'mysql2/promise'
import * as schema from '../db/schema'
import { dbTarget } from './db'
import { dbTransport } from './db-transport'
import { cloneStatementTable, sqlStatements, stripLeadingComments } from './sql-script'

export interface CloneStats {
  tablesCount: number
  rowsCount: number
  filesCount: number
  filesBytes: number
  createdAt: string
}

function escapeSqlValue(val: unknown): string {
  if (val === null || val === undefined) return 'NULL'
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL'
  if (typeof val === 'boolean') return val ? '1' : '0'
  if (val instanceof Date) return `'${val.toISOString().slice(0, 19).replace('T', ' ')}'`
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    return `X'${Buffer.from(val).toString('hex')}'`
  }
  if (typeof val === 'object') {
    return escapeSqlString(JSON.stringify(val))
  }
  return escapeSqlString(String(val))
}

function escapeSqlString(str: string): string {
  return `'${str
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\0/g, '\\0')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\x1a/g, '\\Z')}'`
}

const uploadsRoot = () => resolve(process.cwd(), process.env.NUXT_UPLOADS_DIR || 'storage/uploads')

function connect() {
  const { socketPath, host, port, user, password, database } = dbTarget()
  // Fechas y decimales tal cual están guardados: pasarlos por Date o number podría cambiarlos
  return mysql.createConnection({ socketPath, host, port, user, password, database, ...dbTransport(host), charset: 'utf8mb4', timezone: 'Z', dateStrings: true, supportBigNumbers: true, bigNumberStrings: true })
}

/** Filas por INSERT: pocas o pocos megas, para no superar max_allowed_packet */
const INSERT_ROWS = 150
const INSERT_CHARS = 512 * 1024

/** Genera un volcado SQL completo de todas las tablas y sus datos */
export async function dumpDatabaseSql(): Promise<{ sql: string, tablesCount: number, rowsCount: number }> {
  const conn = await connect()
  try {
    // En UTC, como lo lee la restauración: con la hora de España del servidor, las fechas se moverían una o dos horas
    await conn.query('SET time_zone = \'+00:00\'')
    // Una foto de un único instante: lo que se guarde mientras se genera no la deja a medias
    await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT')
    const parts: string[] = [
      '-- NUMIQ Full Database Clone Dump',
      `-- Generated at: ${new Date().toISOString()}`,
      `-- Database: ${dbTarget().database}`,
      'SET NAMES utf8mb4;',
      'SET FOREIGN_KEY_CHECKS = 0;',
      'SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO";',
      'SET time_zone = "+00:00";',
      '',
    ]

    const tableNames = await listTables(conn)
    let totalRows = 0

    for (const table of tableNames) {
      parts.push(`-- Table structure for \`${table}\``)
      parts.push(`DROP TABLE IF EXISTS \`${table}\`;`)

      const [createResult] = await conn.query<any[]>(`SHOW CREATE TABLE \`${table}\``)
      const createSql: string = createResult[0]?.['Create Table'] ?? ''
      parts.push(`${createSql};`, '')

      const [rows] = await conn.query<any[]>({ sql: `SELECT * FROM \`${table}\``, rowsAsArray: true })
      if (!rows.length) continue
      totalRows += rows.length
      parts.push(`-- Dumping data for table \`${table}\` (${rows.length} rows)`)
      let chunk: string[] = []
      let size = 0
      const flush = () => {
        if (chunk.length) parts.push(`INSERT INTO \`${table}\` VALUES\n${chunk.join(',\n')};`)
        chunk = []
        size = 0
      }
      for (const row of rows as unknown as unknown[][]) {
        const values = `(${row.map(escapeSqlValue).join(', ')})`
        if (chunk.length >= INSERT_ROWS || (size && size + values.length > INSERT_CHARS)) flush()
        chunk.push(values)
        size += values.length
      }
      flush()
      parts.push('')
    }
    await conn.query('COMMIT')

    parts.push('SET FOREIGN_KEY_CHECKS = 1;', '')
    return { sql: parts.join('\n'), tablesCount: tableNames.length, rowsCount: totalRows }
  }
  finally {
    await conn.end().catch(() => {})
  }
}

async function listTables(conn: mysql.Connection) {
  const [rows] = await conn.query<any[]>('SHOW FULL TABLES WHERE Table_type = "BASE TABLE"')
  return rows.map(r => Object.values(r)[0] as string)
}

/** Crea un paquete ZIP de clonación completo: database.sql + todos los uploads */
export async function buildFullClone(): Promise<{ zip: Buffer, filename: string, stats: CloneStats }> {
  const { sql, tablesCount, rowsCount } = await dumpDatabaseSql()
  const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {}

  // 1. Archivo SQL con la base de datos completa
  const sqlBytes = Buffer.from(sql, 'utf8')
  entries['database.sql'] = [sqlBytes, { level: 6 }]

  // 2. Archivos físicos de storage/uploads (recorriendo subcarpetas)
  const uploadsDir = uploadsRoot()
  let filesCount = 0
  let filesBytes = 0

  if (existsSync(uploadsDir)) {
    const collectRecursively = (dir: string, baseDir: string): Array<{ fullPath: string, relPath: string }> => {
      const results: Array<{ fullPath: string, relPath: string }> = []
      try {
        const dirEntries = readdirSync(dir, { withFileTypes: true })
        for (const entry of dirEntries) {
          const fullPath = join(dir, entry.name)
          if (entry.isDirectory()) {
            results.push(...collectRecursively(fullPath, baseDir))
          }
          else if (entry.isFile()) {
            const relPath = relative(baseDir, fullPath).replace(/\\/g, '/')
            results.push({ fullPath, relPath })
          }
        }
      }
      catch (e) {
        console.warn(`[clone] Error leyendo directorio ${dir}:`, e)
      }
      return results
    }

    const allFiles = collectRecursively(uploadsDir, uploadsDir)
    for (const item of allFiles) {
      try {
        const fileData = readFileSync(item.fullPath)
        entries[`uploads/${item.relPath}`] = [fileData, { level: 0 }]
        filesCount++
        filesBytes += fileData.length
      }
      catch (err) {
        console.warn(`[clone] No se pudo leer archivo ${item.relPath}:`, err)
      }
    }
  }

  // 3. Manifiesto
  const manifest = {
    app: 'NUMIQ',
    version: '1.0.0',
    type: 'full_server_clone',
    createdAt: new Date().toISOString(),
    tablesCount,
    rowsCount,
    filesCount,
    filesBytes,
  }
  entries['manifest.json'] = [Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), { level: 6 }]

  // 4. Instrucciones Léeme
  const instructions = [
    '═══════════════════════════════════════════════════════════════',
    ' CLON COMPLETO DE NUMIQ (BASE DE DATOS + ARCHIVOS)',
    '═══════════════════════════════════════════════════════════════',
    `Generado el: ${new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })}`,
    `Tablas en la BD: ${tablesCount} (total ${rowsCount} registros)`,
    `Archivos físicos en uploads: ${filesCount} (${(filesBytes / 1024 / 1024).toFixed(2)} MB)`,
    '',
    'CÓMO RESTAURAR EN UN NUEVO SERVIDOR:',
    '',
    'Opción A (Desde la web):',
    '  1. En el nuevo servidor, entra en Ajustes > Copia de seguridad > Clonar.',
    '  2. Sube este archivo .zip en "Restaurar clon en este servidor".',
    '',
    'Opción B (Por terminal / línea de comandos):',
    '  1. Copia este archivo al nuevo servidor en la raíz del proyecto.',
    '  2. Ejecuta: node scripts/clone-import.mjs <nombre-de-este-archivo.zip>',
    '',
    'Opción C (Manual por MySQL):',
    '  1. Extrae database.sql e impórtalo en tu MySQL: mysql -u usuario -p base_de_datos < database.sql',
    '  2. Extrae la carpeta uploads/ dentro de storage/uploads/',
  ].join('\r\n')
  entries['LEEME-INSTRUCCIONES.txt'] = [Buffer.from(instructions, 'utf8'), { level: 6 }]

  const zip = Buffer.from(zipSync(entries))
  const stamp = new Date().toISOString().slice(0, 10)
  const filename = `numiq-clon-completo-${stamp}.zip`

  return {
    zip,
    filename,
    stats: {
      tablesCount,
      rowsCount,
      filesCount,
      filesBytes,
      createdAt: manifest.createdAt,
    },
  }
}

export interface RestoreResult {
  ok: boolean
  tablesRestored: number
  filesRestored: number
  /** Archivos que no se pudieron escribir (disco lleno, permisos) */
  filesFailed: number
}

/** Última migración aplicada en la base de datos (0 = ninguna) */
async function lastMigration(conn: mysql.Connection) {
  const [rows] = await conn.query<any[]>('SELECT MAX(created_at) AS at FROM `__drizzle_migrations`').catch(() => [[]] as unknown as [any[]])
  return Number(rows[0]?.at) || 0
}

/** Ejecuta un volcado de NUMIQ orden a orden */
async function runDump(conn: mysql.Connection, script: string) {
  await conn.query('SET FOREIGN_KEY_CHECKS = 0')
  for (const raw of sqlStatements(script)) {
    const statement = stripLeadingComments(raw)
    if (statement) await conn.query(statement)
  }
  await conn.query('SET FOREIGN_KEY_CHECKS = 1')
}

/**
 * Restaura un paquete ZIP de clonación completa en el servidor actual. Primero se comprueba entero, se guarda
 * la base actual y solo entonces se sustituye: si algo falla a mitad, vuelve a quedar como estaba. Los archivos
 * se escriben al final, con la base ya en su sitio.
 */
export async function restoreFullClone(zipData: Buffer | Uint8Array, o: { afterDb?: () => Promise<void> } = {}): Promise<RestoreResult> {
  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(zipData instanceof Uint8Array ? zipData : new Uint8Array(zipData))
  }
  catch {
    throw new Error('El archivo no es un .zip válido o está incompleto: vuelve a descargarlo. No se ha tocado nada.')
  }
  const sqlEntry = unzipped['database.sql']
  if (!sqlEntry) {
    throw new Error('El archivo ZIP no contiene "database.sql". Asegúrate de subir un archivo de clonación válido de NUMIQ.')
  }

  // 1. Comprobar la copia entera antes de tocar nada
  const script = strFromU8(sqlEntry)
  const incoming = new Set<string>()
  for (const raw of sqlStatements(script)) {
    const statement = stripLeadingComments(raw)
    const table = statement ? cloneStatementTable(statement) : null
    if (table && /^CREATE/i.test(statement)) incoming.add(table)
  }
  for (const needed of ['users', 'companies', '__drizzle_migrations']) {
    if (!incoming.has(needed)) throw new Error('La copia está incompleta (le faltan tablas). No se ha tocado nada.')
  }

  // 2. Guardar la base actual (en memoria y en disco: si el servidor se apaga a mitad, sigue ahí)
  const before = await dumpDatabaseSql()
  const safety = resolve(uploadsRoot(), '..', 'antes-de-restaurar.sql')
  mkdirSync(dirname(safety), { recursive: true })
  writeFileSync(safety, before.sql, { mode: 0o600 })

  // 3. Sustituir la base de datos
  const conn = await connect()
  let tablesRestored = 0
  try {
    const current = await listTables(conn)
    const version = await lastMigration(conn)
    try {
      await conn.query('SET FOREIGN_KEY_CHECKS = 0')
      // Tablas de NUMIQ que la copia (más antigua) no tenía: las migraciones las vuelven a crear
      const own = new Set(Object.values(schema).filter(t => is(t, MySqlTable)).map(t => getTableName(t as MySqlTable)))
      for (const table of current) if (own.has(table) && !incoming.has(table)) await conn.query(`DROP TABLE IF EXISTS \`${table}\``)
      await runDump(conn, script)
      if (version && await lastMigration(conn) > version) throw new Error('La copia es de una versión más nueva de NUMIQ: actualiza este servidor y repite la restauración.')
      await o.afterDb?.()
      tablesRestored = (await listTables(conn)).length
    }
    catch (err) {
      console.error('[clone] La restauración ha fallado: se recupera la base anterior', err)
      try {
        await conn.query('SET FOREIGN_KEY_CHECKS = 0')
        for (const table of await listTables(conn)) if (incoming.has(table)) await conn.query(`DROP TABLE IF EXISTS \`${table}\``)
        await runDump(conn, before.sql)
      }
      catch (undo) {
        console.error('[clone] No se pudo recuperar sola la base anterior. Copia en', safety, undo)
        throw new Error('La restauración ha fallado y la base anterior no se pudo recuperar sola: hay una copia en el servidor, en antes-de-restaurar.sql (junto a la carpeta de archivos subidos).')
      }
      const e = err as { message?: string, code?: string }
      // Los errores de MySQL llevan trozos de datos: el detalle, en el registro
      throw new Error(`${e.code ? 'La copia no se pudo cargar en la base de datos.' : e.message} Todo sigue como estaba.`)
    }
  }
  finally {
    await conn.end().catch(() => {})
  }

  // 4. Archivos subidos (preservando subcarpetas)
  const uploadsDir = uploadsRoot()
  mkdirSync(uploadsDir, { recursive: true })
  let filesRestored = 0
  let filesFailed = 0
  for (const [pathInZip, u8] of Object.entries(unzipped)) {
    if (!pathInZip.startsWith('uploads/') || pathInZip.endsWith('/')) continue
    const target = resolve(uploadsDir, pathInZip.slice('uploads/'.length))
    // Nada fuera de la carpeta de archivos, venga como venga escrito el nombre
    if (!target.startsWith(uploadsDir + sep)) continue
    try {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, u8)
      filesRestored++
    }
    catch (err) {
      filesFailed++
      console.error('[clone] No se pudo escribir', pathInZip, err)
    }
  }
  return { ok: true, tablesRestored, filesRestored, filesFailed }
}
