const TABBABLE = 'button:not([disabled]), a[href], input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [contenteditable="true"], [tabindex]'

/** El tabulador da la vuelta dentro de una ventana: del último control al primero y al revés */
export function trapFocus(e: KeyboardEvent, root: HTMLElement | null | undefined) {
  if (!root) return
  const nodes = [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(n => n.tabIndex >= 0 && n.offsetParent !== null)
  const now = document.activeElement
  if (!nodes.length) {
    e.preventDefault()
    root.focus()
    return
  }
  const first = nodes[0]!
  const last = nodes.at(-1)!
  const outside = !root.contains(now)
  if (e.shiftKey && (outside || now === first || now === root)) {
    e.preventDefault()
    last.focus()
  }
  else if (!e.shiftKey && (outside || now === last)) {
    e.preventDefault()
    first.focus()
  }
}
