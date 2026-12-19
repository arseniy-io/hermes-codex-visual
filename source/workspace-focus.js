import { useEffect, useState } from 'react'
import { host, useValue } from '@hermes/plugin-sdk'
import { readFocusedSession, watchFocusedSession } from './sidebar-session-state.js'

// A runtime confirmation may update the existing primary chat, but it
// cannot transfer ownership to another pane, view, profile or connection.
function readConfirmation(previous, runtime) {
  const live = readFocusedSession({ state: host.state })
  if (!live || live.view !== previous.view || live.view.kind !== 'primary' ||
      live.surface !== previous.surface || live.storedId !== previous.storedId ||
      live.runtimeId !== runtime || live.owner.connectionId !== previous.owner.connectionId ||
      live.owner.profile !== previous.owner.profile ||
      (live.surface.closest('[data-pane-host], [data-tree-group]') || live.surface) !== previous.pane) return null
  return { ...live, pane: previous.pane }
}

// Only a single visible native SessionView with an established owner may drive
// the card. A stale snapshot disappears as soon as the host changes focus.
export function useFocusedWorkspace(markSurface = false) {
  const selected = useValue(host.state.focusedStoredSessionId)
  const runtime = useValue(host.state.focusedSessionId)
  const sdkOwner = useValue(host.state.focusedSessionOwner)
  const [snapshot, setSnapshot] = useState(null)
  useEffect(() => {
    let frame = 0, alive = true
    const schedule = () => { if (alive && !frame) frame = requestAnimationFrame(sync) }
    const focus = watchFocusedSession({ state: host.state, schedule })
    function sync() {
      frame = 0
      const next = focus.read()
      const safe = next?.surface.closest('[inert]') ? null : next
      const pane = safe?.surface.closest('[data-pane-host], [data-tree-group]') || safe?.surface
      setSnapshot(previous => previous?.view === safe?.view && previous?.surface === safe?.surface && previous?.pane === pane &&
        previous?.storedId === safe?.storedId && previous?.runtimeId === safe?.runtimeId &&
        previous?.cwd === safe?.cwd && previous?.empty === safe?.empty &&
        previous?.owner?.connectionId === safe?.owner?.connectionId && previous?.owner?.profile === safe?.owner?.profile
        ? previous : safe && { ...safe, pane })
    }
    const observer = new MutationObserver(records => {
      if (records.some(record => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement
        // The text of a message cannot mount or reparent the native chat that owns it.
        if (target?.closest('[data-slot="aui_thread-content"]')) return false
        if (record.type === 'attributes') return target && (target.matches('[data-chat-surface]') || target.querySelector('[data-chat-surface]'))
        return [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element &&
          (node.matches('[data-chat-surface]') || node.querySelector('[data-chat-surface]')))
      })) schedule()
    })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['hidden', 'inert', 'data-pane-hidden'] })
    schedule()
    return () => { alive = false; if (frame) cancelAnimationFrame(frame); observer.disconnect(); focus.dispose() }
  }, [])
  const sameSession = snapshot && snapshot.storedId === selected &&
    (!sdkOwner || sdkOwner.connectionId === snapshot.owner.connectionId && sdkOwner.profile === snapshot.owner.profile)
  const confirming = markSurface && sameSession && sdkOwner && selected && runtime === selected &&
    snapshot.runtimeId === null && snapshot.view.kind === 'primary'
  const current = confirming ? readConfirmation(snapshot, runtime)
    : sameSession && snapshot.runtimeId === runtime ? snapshot : null

  // The titlebar and chat may commit in separate React roots. Request a
  // normal render for this handoff only, so readConfirmation also checks
  // the host's pending view update. A microtask can run before that update.
  const provisional = confirming && Boolean(current)
  const [, recheck] = useState(0)
  useEffect(() => {
    if (provisional) recheck(value => value + 1)
  }, [provisional, snapshot, runtime])
  useEffect(() => {
    if (!markSurface || !current?.surface) return
    const surface = current.surface
    surface.setAttribute('data-hcv-summary-focused', '')
    return () => surface.removeAttribute('data-hcv-summary-focused')
  }, [markSurface, current?.surface])
  return current
}

export function focusedWorkspaceSurface() {
  const focused = readFocusedSession({ state: host.state })
  return focused && !focused.surface.closest('[inert]') ? focused.surface : null
}
