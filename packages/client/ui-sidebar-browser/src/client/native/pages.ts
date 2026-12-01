/** BrowserPage backed by a desktop-managed top-level browsing context. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { NativeBrowserBridge } from '../../types.ts'
import { emptyBrowserFrame } from '../browser/BrowserFrame.ts'
import type { BrowserPage, BrowserPageOptions } from '../browser/BrowserPage.ts'
import { browserAddressCheckpoint } from '../browser/BrowserPersistence.ts'
import { parseBrowserAddress } from '../browser/url.ts'
import { NativeBrowserPresentation } from './NativeBrowserPresentation.ts'

/** Bind one Browser occurrence to its native surface. */
export function createNativePage(options: BrowserPageOptions, tabId: string, bridge: NativeBrowserBridge): BrowserPage {
  const state = createSnapshotStore(emptyBrowserFrame())
  const presentation = new NativeBrowserPresentation(tabId, bridge)
  let revision = options.initial?.request?.revision ?? 0
  let checkpoint = options.initial?.request?.target
  let disposed = false
  const unsub = bridge.subscribe((event) => {
    if (disposed || event.tabId !== tabId) return
    const current = state.getSnapshot()
    const observed = event.url === '' ? undefined : parseBrowserAddress(event.url)
    const target = observed?.ok ? { ...observed.target, title: event.title.trim() || observed.target.title } : current.target
    if (observed?.ok && target !== undefined && !event.loading && event.error == null
      && (checkpoint?.url !== target.url || checkpoint.title !== target.title)) {
      checkpoint = target
      options.persist(browserAddressCheckpoint(target, ++revision))
    }
    state.set({ ...current, target, address: observed?.ok ? 'observed' : current.address,
      loading: event.loading, canStop: event.loading, canGoBack: event.canGoBack, canGoForward: event.canGoForward,
      error: event.error ?? undefined })
  })
  return {
    frame: {
      getSnapshot: state.getSnapshot,
      subscribe: state.subscribe,
      loadUrl(target) {
        state.set({ ...state.getSnapshot(), target, address: 'requested', loading: true, canStop: true, error: undefined })
        bridge.send({ tabId, action: 'navigate', url: target.url })
      },
      goBack: () => { bridge.send({ tabId, action: 'goBack' }) },
      goForward: () => { bridge.send({ tabId, action: 'goForward' }) },
      reload: () => { bridge.send({ tabId, action: 'reload' }) },
      stop: () => { bridge.send({ tabId, action: 'stop' }) },
      async dispose() {
        if (disposed) return
        disposed = true
        unsub()
        presentation.dispose()
        bridge.send({ tabId, action: 'dispose' })
      },
    },
    presentation,
  }
}
