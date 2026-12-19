const switching = 'data-session-switching'
const clearance = '--thread-last-message-clearance'
const prompt = '[data-slot="aui_user-message-root"]'
const row = ':is([data-sessions-project], [data-hcv-recents-list]) button[data-slot="row-button"]'

// Only an identified, idle main chat is eligible. A cached view can still
// contain the preceding chat while the store has already switched.
function readChat(session, state) {
  if (!session?.storedId || session.empty !== false || location.hash !== '#/' + encodeURIComponent(session.storedId)) return
  const { surface, view, owner } = session
  if (view.kind !== 'primary' || view.$busy?.get() !== false || view.$awaitingResponse?.get() ||
      !owner?.connectionId || !owner.profile || owner.connectionId !== state.connectionId.get() ||
      owner.profile !== state.profile.get() || !surface.isConnected || surface.closest('[hidden], [inert], [data-pane-hidden]') ||
      surface.dataset.sessionAnchor !== 'workspace' || surface.dataset.composerTarget !== 'main') return

  const viewport = surface.querySelector('[data-slot="aui_thread-viewport"]')
  const content = viewport?.firstElementChild
  const spacer = content?.lastElementChild
  if (content?.dataset.slot !== 'aui_thread-content' || viewport.hasAttribute('data-editing') ||
      spacer?.dataset.slot !== 'aui_composer-clearance' || spacer.style.minBlockSize ||
      spacer.style.height !== 'var(' + clearance + ')' ||
      !surface.querySelector('[data-slot="composer-dock"]:not([data-popped-out])')) return

  const messages = view.$messages?.get()
  const answer = Array.isArray(messages) && messages.at(-1)
  if (!answer?.id || answer.role !== 'assistant' || answer.pending || answer.interim || answer.error || answer.recovered) return
  const question = messages.findLast(item => item.role === 'user')
  let last = spacer.previousElementSibling
  if (last?.dataset.slot === 'tool-approval-stack') last = last.previousElementSibling
  if (!question?.id || !last?.matches('[data-slot="aui_message-group"], [data-slot="aui_turn-pair"]')) return
  const replies = last.querySelectorAll('[data-slot="aui_assistant-message-root"]')
  const reply = replies[replies.length - 1]
  const pair = reply?.closest('[data-slot="aui_turn-pair"]')
  if (pair?.querySelector(prompt)?.dataset.messageId !== question.id || reply?.dataset.messageId !== answer.id ||
      pair.querySelector('img, video, audio, [data-message-streaming="true"]')) return
  return { surface, viewport, spacer, question: question.id, answer: answer.id }
}

function remember(chat, selected) {
  if (!chat || chat.viewport !== selected || chat.surface.hasAttribute(switching)) return
  const { viewport, spacer, question, answer } = chat
  if (spacer.style.getPropertyValue(clearance)) return
  const height = viewport.clientHeight
  const total = viewport.scrollHeight
  const gap = total - height - viewport.scrollTop
  if (!height || viewport.scrollTop <= 1 || gap < height || !spacer.clientHeight) return
  const first = viewport.querySelector(prompt)?.dataset.messageId
  if (first) return { question, answer, first, total, gap, height, width: viewport.clientWidth,
    zoom: viewport.currentCSSZoom, space: spacer.clientHeight }
}

// Hermes restores a distance from the bottom. During backfill, compensate
// only for a change in the spacer below the last message (e.g. Git status).
// Keep the composer, native backfill and reveal policy intact.
function hold(chat, saved) {
  const { surface, viewport, spacer } = chat
  if (!surface.hasAttribute(switching) || spacer.style.getPropertyValue(clearance) ||
      Math.abs(viewport.scrollHeight - viewport.scrollTop - saved.height - saved.gap) > 1) return
  const delta = spacer.clientHeight - saved.space
  if (!delta || !spacer.clientHeight || Math.abs(delta) >= saved.gap) return
  // Keep the new fractional part. Hermes detects transcript changes using
  // integer scrollHeight minus the clientHeight of the clearance.
  const natural = parseFloat(window.getComputedStyle(spacer).height)
  if (!Number.isFinite(natural) || Math.round(natural) !== spacer.clientHeight) return
  const value = (natural - delta) + 'px'
  spacer.style.setProperty(clearance, value)
  return { spacer, value, delta }
}

export function createChatReadingOffset({ state, focus, layoutKey, enabled }) {
  const saved = new Map()
  let armedUntil = 0
  let frame = 0
  let held = null
  let stopLateRestore = null
  function ownsSpacer() {
    return held.spacer.style.getPropertyValue(clearance) === held.value && !held.spacer.style.getPropertyPriority(clearance)
  }
  function cancel() {
    armedUntil = 0
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    if (held && ownsSpacer()) held.spacer.style.removeProperty(clearance)
    held = null
    stopLateRestore?.()
    stopLateRestore = null
  }
  function input(event, viewport) {
    cancel()
    if (event.type !== 'pointerdown' || !event.isTrusted || event.button !== 0 ||
        event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
        !event.target?.closest?.(row) || !enabled()) return
    const key = layoutKey()
    saved.delete(key)
    // Bottom-following chats do not need a store lookup or a layout read.
    if (viewport?.dataset.following === 'false') {
      const position = remember(readChat(focus(), state), viewport)
      if (position) {
        saved.set(key, position)
        if (saved.size > 3) saved.delete(saved.keys().next().value)
      }
    }
    if (saved.size) armedUntil = performance.now() + 1500
  }
  function navigate(hash) {
    const fromList = performance.now() < armedUntil
    cancel()
    if (!saved.size) return
    const key = layoutKey(hash)
    const expected = saved.get(key)
    saved.delete(key)
    if (!fromList || !expected || hash === location.hash) return
    let attempts = 0
    let previousReady = false
    function matchingChat() {
      const chat = readChat(focus(), state)
      if (chat && chat.question === expected.question && chat.answer === expected.answer &&
          chat.viewport.clientHeight === expected.height && chat.viewport.clientWidth === expected.width &&
          chat.viewport.currentCSSZoom === expected.zoom) return chat
    }

    // Desktop commits further render-budget steps even after all rows are
    // present. That commit can write its frozen distance again without a
    // resize. Correct only this exact first displacement, before the native
    // scroll listener records the position. Any input or other movement wins.
    function release({ viewport, spacer }) {
      const { delta } = held
      const top = expected.total - expected.height - expected.gap
      const aligned = Math.abs(viewport.scrollTop - top) <= 1
      cancel()
      if (!aligned || Math.abs(delta) <= 1) return
      function onScroll() {
        if (Math.abs(viewport.scrollTop - top) <= 1) return
        cancel()
        if (!enabled() || key !== layoutKey() || viewport.dataset.following !== 'false' ||
            viewport.ownerDocument.getSelection()?.isCollapsed === false) return
        const current = matchingChat()
        if (!current || current.viewport !== viewport || current.spacer !== spacer ||
            current.surface.hasAttribute(switching) || spacer.style.getPropertyValue(clearance) ||
            viewport.querySelector(prompt)?.dataset.messageId !== expected.first ||
            spacer.clientHeight !== expected.space + delta ||
            viewport.scrollHeight !== expected.total + delta ||
            Math.abs(viewport.scrollTop - top - delta) > 0.5) return
        viewport.scrollTop = top
      }
      viewport.addEventListener('scroll', onScroll, { capture: true, passive: true })
      stopLateRestore = () => viewport.removeEventListener('scroll', onScroll, true)
    }

    function confirm() {
      frame = 0
      if (++attempts > 18 || !enabled() || key !== layoutKey()) return cancel()
      const chat = matchingChat()
      if (held) {
        if (!chat || held.spacer !== chat.spacer || !ownsSpacer()) return cancel()
        // The switching marker can clear before the oldest messages arrive.
        const ready = !chat.surface.hasAttribute(switching) &&
          Math.abs(chat.viewport.scrollHeight - expected.total) <= 1 &&
          chat.viewport.querySelector(prompt)?.dataset.messageId === expected.first
        if (ready && previousReady) return release(chat)
        previousReady = ready
      } else {
        if (chat) held = hold(chat, expected)
        if (!held && attempts >= 6) return cancel()
      }
      frame = requestAnimationFrame(confirm)
    }
    frame = requestAnimationFrame(confirm)
  }
  return { input, navigate, reset() { cancel(); saved.clear() } }
}
