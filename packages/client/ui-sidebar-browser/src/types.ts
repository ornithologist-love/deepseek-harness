/** Type-only Electron bridge declarations shared by the desktop shell and browser provider. */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Main-issued identity of one guest reservation. */
export type DesktopBrowserLeaseId = Branded<'DesktopBrowserLeaseId'>

/** A guest's approved, process-local storage partition. */
export interface DesktopBrowserReservation {
  readonly lease: DesktopBrowserLeaseId
  readonly partition: string
}

/** Main-approved request to open an HTTP(S) page from an existing guest. */
export interface DesktopBrowserOpenRequest {
  readonly lease: DesktopBrowserLeaseId
  readonly url: string
}

/** Origin-scoped operations; no Electron objects or arbitrary IPC cross this interface. */
export interface DesktopBrowserBridge {
  /** @param workspace - resolved storage account. @returns one approved guest reservation. */
  acquire(workspace: string): Promise<DesktopBrowserReservation>
  /** @param lease - the caller's reservation. @returns after its guest has been destroyed. */
  release(lease: DesktopBrowserLeaseId): Promise<void>
  /** @param lease - originating guest. @param listener - approved URL consumer. @returns unsubscribe callback. */
  onOpenRequested(lease: DesktopBrowserLeaseId, listener: (url: string) => void): () => void
}

/** A CSS viewport rectangle and its active CSS-to-device-pixel scale. */
export interface NativeBrowserBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly dpr: number
}

/** Commands for a host-owned top-level browser surface. */
export type NativeBrowserCommand = { readonly tabId: string } & (
  | { readonly action: 'layout'; readonly visible: boolean; readonly bounds: NativeBrowserBounds }
  | { readonly action: 'navigate'; readonly url: string }
  | { readonly action: 'goBack' | 'goForward' | 'reload' | 'stop' | 'dispose' }
)

/** Navigation state observed by the native browser. */
export interface NativeBrowserState {
  readonly tabId: string
  readonly url: string
  readonly title: string
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly error?: { readonly code: number; readonly description: string } | null
}

/** Browser surface transport supplied by a desktop shell. */
export interface NativeBrowserBridge {
  send(command: NativeBrowserCommand): void
  subscribe(listener: (state: NativeBrowserState) => void): () => void
}
