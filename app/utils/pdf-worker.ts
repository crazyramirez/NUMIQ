import { GlobalWorkerOptions } from 'pdfjs-dist'
// Del mismo paquete que la librería: si las versiones no coinciden, el visor no abre ningún PDF
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/** Prepara el visor de PDF. Se llama antes de abrir el primer documento */
export function usePdfWorker() {
  if (import.meta.client) GlobalWorkerOptions.workerSrc ||= workerUrl
}
