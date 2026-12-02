/** Track the DOM seat for a windowed native browser that sits above the Web UI. */
import type { NativeBrowserBounds, NativeBrowserBridge } from '../../types.ts'
import type { BrowserPresentation } from '../view/BrowserPresentation.ts'

const overlays = [
  'dialog[open]', '[role="dialog"]', '[role="alertdialog"]', '[role="menu"]', '[role="listbox"]', '[role="tooltip"]',
  '[popover]:popover-open', '[data-dsh-native-browser-occluder]',
].join(', ')

function occluded(host: HTMLElement, rect: DOMRect): boolean {
  for (const overlay of document.querySelectorAll(overlays)) {
    if (overlay.contains(host) || host.contains(overlay) || !overlay.checkVisibility({ visibilityProperty: true })) continue
    if (overlay.getAttribute('aria-modal') === 'true') return true
    const box = overlay.getBoundingClientRect()
    const left = Math.max(rect.left, box.left)
    const right = Math.min(rect.right, box.right)
    const top = Math.max(rect.top, box.top)
    const bottom = Math.min(rect.bottom, box.bottom)
    if (right <= left || bottom <= top) continue
    for (const element of document.elementsFromPoint((left + right) / 2, (top + bottom) / 2)) {
      if (overlay.contains(element)) return true
      if (host.contains(element)) break
    }
    // Tooltips can be visually opaque and still opt out of hit testing.
    if (getComputedStyle(overlay).pointerEvents === 'none') return true
  }
  return false
}

/** A DOM-only seat. Unmounting hides the surface while the tab keeps its history. */
export class NativeBrowserPresentation implements BrowserPresentation {
  private detach: (() => void) | undefined

  constructor(private readonly tabId: string, private readonly bridge: NativeBrowserBridge) {}

  mount(viewportId: string): () => void {
    const host = document.getElementById(viewportId)
    if (host === null) throw new Error('native browser presentation: viewport is not mounted')
    this.detach?.()
    host.dataset.sidebarBrowserNative = ''
    let last: { visible: boolean; bounds: NativeBrowserBounds } | undefined
    const report = (visible: boolean, bounds: NativeBrowserBounds): void => {
      if (last?.visible === visible && (!visible || (Object.keys(bounds) as (keyof NativeBrowserBounds)[])
        .every(key => bounds[key] === last?.bounds[key]))) return
      last = { visible, bounds }
      this.bridge.send({ tabId: this.tabId, action: 'layout', visible, bounds })
    }
    const readBounds = (): DOMRect => host.getBoundingClientRect()
    const publish = (rect: DOMRect, visible: boolean): void => {
      report(visible, { x: rect.x, y: rect.y, width: rect.width, height: rect.height, dpr: window.devicePixelRatio })
    }
    let frame: number | undefined
    let inView = true
    let dragging = false
    const measure = (): void => {
      frame = undefined
      const rect = readBounds()
      publish(rect, inView && !dragging && !document.hidden && !host.hasAttribute('data-browser-hidden')
        && host.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
        && rect.width > 0 && rect.height > 0 && !occluded(host, rect))
    }
    const schedule = (): void => { frame ??= window.requestAnimationFrame(measure) }
    const resize = new ResizeObserver(schedule)
    resize.observe(host)
    const intersection = new IntersectionObserver(([entry]) => {
      inView = (entry?.intersectionRatio ?? 0) >= 0.995
      schedule()
    }, { threshold: [0, 0.995, 1] })
    intersection.observe(host)
    const mutation = new MutationObserver(schedule)
    mutation.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['aria-hidden', 'aria-modal', 'class', 'data-browser-hidden', 'data-dsh-native-browser-occluder', 'hidden', 'open', 'role', 'style'] })
    const events = ['resize', 'scroll', 'toggle', 'transitionend', 'animationend'] as const
    for (const event of events) window.addEventListener(event, schedule, true)
    const visibility = (): void => {
      if (document.hidden) publish(readBounds(), false)
      else schedule()
    }
    document.addEventListener('visibilitychange', visibility)
    // A windowed browser would receive the OS drag instead of the dock's drop target.
    const dragStart = (event: Event): void => {
      if (event.defaultPrevented) return
      dragging = true
      publish(readBounds(), false)
    }
    const dragEnd = (): void => {
      if (!dragging) return
      dragging = false
      schedule()
    }
    window.addEventListener('dragstart', dragStart)
    window.addEventListener('dragend', dragEnd, true)
    window.addEventListener('drop', dragEnd, true)
    window.addEventListener('blur', dragEnd)
    let dpr: MediaQueryList
    const watchDpr = (): void => {
      dpr = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
      dpr.addEventListener('change', dprChanged, { once: true })
    }
    const dprChanged = (): void => { watchDpr(); schedule() }
    watchDpr()
    schedule()
    const detach = (): void => {
      if (this.detach !== detach) return
      this.detach = undefined
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      resize.disconnect()
      intersection.disconnect()
      mutation.disconnect()
      dpr.removeEventListener('change', dprChanged)
      for (const event of events) window.removeEventListener(event, schedule, true)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('dragstart', dragStart)
      window.removeEventListener('dragend', dragEnd, true)
      window.removeEventListener('drop', dragEnd, true)
      window.removeEventListener('blur', dragEnd)
      delete host.dataset.sidebarBrowserNative
      publish(readBounds(), false)
    }
    this.detach = detach
    return detach
  }

  dispose(): void { this.detach?.() }
}
