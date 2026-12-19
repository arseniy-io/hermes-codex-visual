const endTolerance = 3
const settleMs = 1500
const hidden = '[hidden], [data-pane-hidden], [inert], [data-session-switching]'
const escapeKeys = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp'])

function hasSelection(viewport) {
  const selection = viewport.ownerDocument.getSelection()
  if (!selection?.rangeCount) return false
  const range = selection.getRangeAt(0)
  return !range.collapsed && (viewport.contains(range.startContainer) || viewport.contains(range.endContainer))
}

// Hermes follows streaming growth itself. Only fill the short gap after the
// turn ends, when replacing and decorating its saved row can restore a larger
// scrollHeight after Chromium has already clamped scrollTop down.
export function attachChatStreamFollow(viewport, session) {
  if (typeof session?.$busy?.listen !== 'function') return null
  const doc = viewport.ownerDocument
  const view = doc.defaultView
  let busy = session.$busy.get() === true
  let idleAtBottom = false
  let following = false
  let content = null
  let frame = null
  let timer = null
  let selectedInViewport = false

  function available() {
    return viewport.isConnected && !viewport.closest(hidden) && !viewport.hasAttribute('data-editing')
  }

  function stopCorrection() {
    following = false
    if (frame !== null) view.cancelAnimationFrame(frame)
    if (timer !== null) view.clearTimeout(timer)
    frame = timer = null
  }

  function rememberPosition() {
    if (busy || !content || !available()) {
      idleAtBottom = false
      return
    }
    const height = viewport.clientHeight
    idleAtBottom = height > 0 && viewport.scrollHeight - height - viewport.scrollTop <= endTolerance
  }

  function leave() {
    idleAtBottom = false
    stopCorrection()
  }

  function selectionChanged() {
    selectedInViewport = hasSelection(viewport)
    if (selectedInViewport && following) leave()
  }

  function onPointer(event) {
    if (!event.isTrusted) return
    if (event.type === 'wheel' && (event.ctrlKey || event.shiftKey ||
      event.deltaY >= 0 || Math.abs(event.deltaX) >= Math.abs(event.deltaY))) return
    if (event.type === 'pointerdown' && !following && event.button === 0 && event.target !== viewport) return
    leave()
  }

  function onKey(event) {
    if (!event.isTrusted || !(escapeKeys.has(event.key) || event.shiftKey && event.key === ' ')) return
    // Hermes dispatches PageUp and PageDown to the active chat globally.
    // Other navigation keys outside the transcript can be editor input.
    if (!following && event.key !== 'PageUp' && event.key !== 'PageDown' && !viewport.contains(event.target)) return
    leave()
  }

  function check() {
    frame = null
    if (!available() || selectedInViewport) {
      leave()
      return
    }
    if (!content || content.querySelector('[data-message-streaming="true"]')) return
    const height = viewport.clientHeight
    const bottom = viewport.scrollHeight - height
    // Keep the native scroll listener in charge of the follow state. A direct
    // bounded scroll has no focus, history, approval or haptics side effects.
    if (height && bottom - viewport.scrollTop > endTolerance) {
      // The selectionchange notification can still be queued. Check a live
      // range immediately before moving the reader, never inside submission.
      if (hasSelection(viewport)) leave()
      else viewport.scrollTop = bottom
    }
  }

  function scheduleCorrection() {
    if (following && timer !== null && content && frame === null) frame = view.requestAnimationFrame(check)
  }

  const sizes = new view.ResizeObserver(() => {
    rememberPosition()
    // This delivery already verified the physical bottom. A replaced tail
    // still gets its own check through refresh, even at the same final size.
    if (!idleAtBottom) scheduleCorrection()
  })

  function stopObserving() {
    sizes.disconnect()
    content = null
    idleAtBottom = false
  }

  function refresh() {
    if (busy) return
    let next = viewport.firstElementChild
    while (next && next.dataset.slot !== 'aui_thread-content') next = next.nextElementSibling
    if (next !== content) {
      stopObserving()
      if (next) {
        content = next
        sizes.observe(viewport)
        sizes.observe(content)
      }
    }
    scheduleCorrection()
  }

  function cancel() {
    leave()
    stopObserving()
    refresh()
  }

  function onBusy(value) {
    busy = value === true
    if (busy) {
      // The idle resize/scroll callbacks already confirmed the physical end.
      // Reading geometry here would flush layout inside prompt submission.
      const wasAtBottom = idleAtBottom
      stopCorrection()
      stopObserving()
      following = wasAtBottom && Boolean(session.$storedId.get()) && available() &&
        viewport.dataset.following === 'true' && !selectedInViewport
      return
    }
    if (following) timer = view.setTimeout(stopCorrection, settleMs)
    refresh()
  }

  const pointerEvents = ['pointerdown', 'touchmove', 'wheel']
  for (const event of pointerEvents) viewport.addEventListener(event, onPointer, { capture: true, passive: true })
  viewport.addEventListener('scroll', rememberPosition, { passive: true })
  doc.addEventListener('keydown', onKey, true)
  doc.addEventListener('selectionchange', selectionChanged)
  selectionChanged()
  const stopBusy = session.$busy.listen(onBusy)
  const stopSession = session.$storedId.listen(cancel)
  refresh()
  return {
    viewport, cancel, refresh,
    dispose() {
      stopCorrection()
      stopObserving()
      stopBusy()
      stopSession()
      for (const event of pointerEvents) viewport.removeEventListener(event, onPointer, true)
      viewport.removeEventListener('scroll', rememberPosition)
      doc.removeEventListener('keydown', onKey, true)
      doc.removeEventListener('selectionchange', selectionChanged)
    },
  }
}
