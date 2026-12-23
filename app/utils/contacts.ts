/**
 * Lista de un selector con el contacto que ya usa el documento, aunque no venga en ella (dejó de ser cliente o
 * proveedor, o la lista está llena). Si está archivado ya no tiene ficha: vale lo que guardó el documento (`saved`).
 */
export async function withContact<T extends { id: number }>(list: T[], id: number | null | undefined, saved?: { name?: string } | null): Promise<T[]> {
  if (!id || list.some(c => c.id === id)) return list
  const found = await $fetch<unknown>(`/api/contacts/${id}` as string).catch(() => null) as T | null
  const contact = found ?? (saved?.name ? { ...saved, id } as unknown as T : null)
  return contact ? [...list, contact] : list
}
