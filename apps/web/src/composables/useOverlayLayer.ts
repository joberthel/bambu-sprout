import type { Ref } from 'vue'
import { nextTick, onBeforeUnmount, watch } from 'vue'

export interface UseOverlayLayerOptions {
  open: () => boolean
  containerRef: Ref<HTMLElement | null>
  onEscape: () => void
  canEscape?: () => boolean
}

interface ActiveOverlayEntry {
  containerRef: Ref<HTMLElement | null>
  onEscape: () => void
  canEscape: () => boolean
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'object',
  'embed',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

const overlayStack: ActiveOverlayEntry[] = []
let scrollLockCount = 0
let savedBodyOverflow: string | null = null

function acquireScrollLock(): void {
  if (typeof document === 'undefined')
    return
  if (scrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  scrollLockCount += 1
}

function releaseScrollLock(): void {
  if (typeof document === 'undefined' || scrollLockCount === 0)
    return
  scrollLockCount -= 1
  if (scrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow ?? ''
    savedBodyOverflow = null
  }
}

function isElementVisible(element: HTMLElement, boundary: HTMLElement): boolean {
  let current: HTMLElement | null = element
  while (current && current !== boundary) {
    if (current.hasAttribute('hidden') || current.hasAttribute('inert'))
      return false
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(current)
      if (style.display === 'none' || style.visibility === 'hidden')
        return false
    }
    current = current.parentElement
  }
  return true
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  const focusable: HTMLElement[] = []
  for (const el of candidates) {
    if (el.tabIndex < 0)
      continue
    if (el.getAttribute('aria-hidden') === 'true')
      continue
    if (!isElementVisible(el, container))
      continue
    focusable.push(el)
  }
  return focusable
}

function trapFocus(event: KeyboardEvent, container: HTMLElement | null): void {
  if (!container || typeof document === 'undefined')
    return

  const focusable = getFocusableElements(container)
  const first = focusable[0]
  const last = focusable[focusable.length - 1]

  if (!first || !last) {
    event.preventDefault()
    container.focus()
    return
  }

  const activeElement = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null
  const isInsideContainer = activeElement !== null && container.contains(activeElement)

  if (event.shiftKey) {
    if (!isInsideContainer || activeElement === first || activeElement === container) {
      event.preventDefault()
      last.focus()
    }
  }
  else {
    if (!isInsideContainer || activeElement === last || activeElement === container) {
      event.preventDefault()
      first.focus()
    }
  }
}

function handleGlobalKeydown(event: KeyboardEvent): void {
  const topOverlay = overlayStack.at(-1)
  if (!topOverlay)
    return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (topOverlay.canEscape())
      topOverlay.onEscape()
    return
  }

  if (event.key === 'Tab')
    trapFocus(event, topOverlay.containerRef.value)
}

export function useOverlayLayer(options: UseOverlayLayerOptions): void {
  let isActive = false
  let previousActiveElement: HTMLElement | null = null

  const entry: ActiveOverlayEntry = {
    containerRef: options.containerRef,
    onEscape: options.onEscape,
    canEscape: options.canEscape ?? (() => true),
  }

  function activate(): void {
    if (isActive)
      return
    isActive = true

    if (typeof document !== 'undefined') {
      previousActiveElement = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    }

    acquireScrollLock()
    overlayStack.push(entry)
    if (overlayStack.length === 1 && typeof document !== 'undefined')
      document.addEventListener('keydown', handleGlobalKeydown)
  }

  function deactivate(restoreFocus: boolean): void {
    if (!isActive)
      return
    isActive = false

    const idx = overlayStack.indexOf(entry)
    if (idx !== -1)
      overlayStack.splice(idx, 1)
    if (overlayStack.length === 0 && typeof document !== 'undefined')
      document.removeEventListener('keydown', handleGlobalKeydown)

    releaseScrollLock()

    const elementToRestore = previousActiveElement
    previousActiveElement = null

    if (restoreFocus && elementToRestore && elementToRestore.isConnected)
      elementToRestore.focus()
  }

  watch(options.open, async (isOpen, wasOpen) => {
    if (isOpen) {
      activate()
      await nextTick()
      if (!options.open() || !isActive)
        return
      options.containerRef.value?.focus()
    }
    else if (wasOpen) {
      deactivate(true)
    }
  }, { immediate: true })

  onBeforeUnmount(() => {
    deactivate(false)
  })
}
