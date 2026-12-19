import { host } from '@hermes/plugin-sdk'
import { mountCSS, chatStyles } from './style-scope.js'
import { nativeRenderedMessageRecord } from './native-rendered-message.js'
import { registerTileTurnHistory, tileHistorySurface } from './chat-tile-turn-history.js'
import { nativeSessionView } from './sidebar-session-state.js'
import { createPrimaryHistoryTargetReader, samePrimaryHistoryTarget } from './primary-turn-history-owner.js'
import { savedTurnCardAnchor, placeSavedTurnCard, savedTurnMutation, savedHistoryNotice } from './turn-card-anchor.js'
import { movedElementMatches } from './dom-changes.js'
import { savedTimelineMetadata, timestampSeparatorParts, timestampSeparatorTimes } from './chat-timestamp-data.js'
import { timestampSeparatorStyles } from './chat-timestamp.js'
import { createTurnChangesCard as createTurnChangesDom } from './turn-changes-dom.js'
import { turnChangesCardStyles } from './turn-changes-card.js'
import { applySavedTurnChanges, openSavedTurnDiff, readSavedTurnChanges, readTurnTimeline,
  setTurnHistoryContext, notifySavedTurnOutcome } from './turn-history-client.js'

const primary = '[data-chat-surface][data-composer-target="main"][data-session-anchor="workspace"]'
const historySurfaces = primary + ', ' + tileHistorySurface
const pair = '[data-slot="aui_turn-pair"]'
const user = '[data-slot="aui_user-message-root"]'
const assistant = '[data-slot="aui_assistant-message-root"]'
const generated = '[data-hcv-turn-history-generated]'

// The full saved sequence establishes adjacency even when Hermes has mounted
// only its last window. A cropped first DOM message is never a new first turn.
export function mainTimestampGroups(rows, complete) {
  const groups = []
  let current
  if (!complete) groups.push({ descriptions: null })
  for (const row of rows) {
    if (row.row_kind === 'compaction' || row.history_gap) {
      current = null
      groups.push({ descriptions: null })
      continue
    }
    const meta = savedTimelineMetadata(row)
    if (row.isHumanUser || (!current && meta) || (meta && current?.turnId && meta.turnId !== current.turnId)) {
      current = { turnId: meta?.turnId, userRowId: row.isHumanUser ? row.row_id ?? row.id : null,
        descriptions: [], hasAssistant: false, final: null }
      groups.push(current)
    }
    if (!current) continue
    if (row.isHumanUser) current.descriptions.push({ role: 'user',
      sentAtMs: meta?.turnStartedAtMs ?? (Number.isFinite(row.timestamp) ? row.timestamp * 1000 : null),
      opensExchange: meta?.opensExchange })
    if (row.hasVisibleAssistantText) current.hasAssistant = true
    if (row.hasVisibleAssistantText && meta?.phase === 'final') current.final = meta
  }
  for (const group of groups) if (group.hasAssistant) group.descriptions.push({ role: 'assistant',
    sentAtMs: group.final?.finalAssistantStartedAtMs ?? null, opensExchange: group.final?.opensExchange })
  return groups
}

export function registerChatTurnHistory(ctx, active) {
  setTurnHistoryContext(ctx)
  const listeners = new Set()
  const cards = new Map(), dates = new Map()
  const snapshots = new Map(), dirtyTurns = new Set()
  const contrast = matchMedia('(forced-colors: none)')
  let disposed = false, generation = 0, value = null, requested = null
  let timelineIndex = null, paintAll = false
  let notice = null, unavailable = null
  let loadingEpoch = null, reload = false, timer, frame
  const enabled = () => !disposed && contrast.matches && document.documentElement.matches(active) && !document.hidden
  const readPrimaryTarget = createPrimaryHistoryTargetReader({ state: host.state, readView: nativeSessionView })
  const primarySurface = () => {
    const surfaces = document.querySelectorAll(primary)
    return surfaces.length === 1 ? surfaces[0] : null
  }
  const primaryTarget = () => readPrimaryTarget(primarySurface())
  const targetKey = target => JSON.stringify([target?.scope || null, target?.sessionId || null])
  const owned = (scope, owner = value?.owner) => enabled() && owner?.scope === scope && owner.isCurrent()
  const current = () => value && owned(value.scope, value.owner) ? value : null
  let observedTarget = null, observedView = null, viewStops = []
  function targetChanged() {
    const surface = primarySurface()
    const target = readPrimaryTarget(surface)
    // The SDK can settle before either native id. Keep listening on the
    // sole primary view, but only a verified target can supply history.
    const view = target?.view ?? (surface && nativeSessionView(surface)?.view)
    const next = view?.kind === 'primary' ? view : null
    if (observedView !== next) {
      viewStops.forEach(stop => stop())
      observedView = next
      viewStops = next ? [next.$runtimeId, next.$storedId].map(atom => atom.listen(targetChanged)) : []
    }
    if (!samePrimaryHistoryTarget(target, observedTarget) || targetKey(target) !== requested) scopeChanged(target)
  }
  const notify = () => { for (const listener of listeners) listener() }
  const tiles = registerTileTurnHistory(ctx, active, notify)
  const schedulePaint = () => {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; paint() })
  }
  const announce = turn => {
    if (turn) dirtyTurns.add(turn)
    else paintAll = true
    schedulePaint()
  }
  function removeCard(turn) {
    // A cached surface may already be detached from the document.
    turn.querySelectorAll('[data-hcv-saved-change-native]').forEach(node => node.removeAttribute('data-hcv-saved-change-native'))
    cards.get(turn).dispose()
    cards.delete(turn)
  }
  const clear = () => {
    notice?.remove()
    notice = null
    for (const turn of cards.keys()) removeCard(turn)
    for (const date of dates.values()) date.remove()
    dates.clear()
  }
  async function read() {
    const target = primaryTarget()
    if (!enabled() || !target) return
    const epoch = generation, scope = target.scope
    if (loadingEpoch === epoch) { reload = true; return }
    loadingEpoch = epoch
    const owner = { ...target, isCurrent: () =>
      epoch === generation && enabled() && samePrimaryHistoryTarget(target, primaryTarget()) }
    const valid = () => owned(scope, owner)
    const invalidate = reason => {
      if (!valid()) return
      snapshots.clear()
      unavailable = reason
      announce()
    }
    try {
      const result = await readTurnTimeline(owner, value)
      if (!valid()) return
      const rowsChanged = value?.rows !== result.rows || value.sessionId !== result.sessionId ||
        value.requestedSessionId !== result.requestedSessionId || value.complete !== result.complete
      const receiptsChanged = value?.receipts?.length !== result.receipts?.length
      value = { ...result, scope, owner }
      // An empty incremental page reuses the saved rows. Receipts can still
      // arrive on their own and must reach the roster and stop-history readers.
      if (rowsChanged || receiptsChanged) notify()
      if (rowsChanged) announce()
      else schedulePaint()
      if (!result.complete) { invalidate(result.reason || 'incomplete'); return }
      try {
        const saved = await readSavedTurnChanges(scope, result.sessionId, result.sessionId, owner)
        if (!valid()) return
        if (result.historyScope && saved.scope !== result.historyScope) { invalidate('owner'); return }
        const hadSnapshots = snapshots.size > 0 || unavailable
        unavailable = null
        snapshots.clear()
        for (const turn of saved?.turns || []) snapshots.set(turn.userRowId, turn)
        if (hadSnapshots || snapshots.size) announce()
      } catch (error) { invalidate(error?.status === 413 ? 'limit' : 'changes') }
    } catch (error) {
      if (valid()) {
        invalidate(error?.status === 413 ? 'limit' : 'history')
        if (value) value = { ...value, complete: false, checkpoint: null }
        notify()
      }
    } finally {
      if (loadingEpoch === epoch) {
        loadingEpoch = null
        if (epoch === generation && reload && !disposed) { reload = false; scheduleRead() }
      }
    }
  }
  function scheduleRead() {
    clearTimeout(timer)
    timer = setTimeout(read, 120)
  }
  function scopeChanged(target) {
    generation++
    reload = false
    requested = targetKey(target)
    observedTarget = target
    value = timelineIndex = null
    unavailable = null
    snapshots.clear()
    dirtyTurns.clear()
    clear()
    notify()
    scheduleRead()
  }
  function paint() {
    const data = current()
    const lang = document.documentElement.lang.startsWith('ru') ? 'ru' : 'en'
    if (!data) {
      dirtyTurns.clear()
      paintAll = false
      // The first failed read has no timeline. Keep its notice on the
      // verified surface only, without publishing an empty history.
      if (!value && unavailable && enabled() && observedTarget && samePrimaryHistoryTarget(observedTarget, primaryTarget())) {
        notice = savedHistoryNotice(observedTarget.surface, notice, unavailable, lang)
      } else clear()
      return
    }
    notice = savedHistoryNotice(data.owner.surface, notice, unavailable, lang)
    const now = Date.now(), day = new Date(now).toDateString()
    if (timelineIndex?.rows !== data.rows || timelineIndex.complete !== data.complete ||
        timelineIndex.lang !== lang || timelineIndex.day !== day ||
        now < timelineIndex.createdAt || now >= timelineIndex.expiresAt) {
      const groups = mainTimestampGroups(data.rows, data.complete)
      const separators = timestampSeparatorTimes(groups.map(group => group.descriptions), now)
      const byPrompt = new Map()
      for (const [index, group] of groups.entries()) {
        if (group.userRowId != null && separators[index] != null) byPrompt.set(group.userRowId, separators[index])
      }
      // Only the first human turn can acquire a separator as the open chat ages.
      const firstUser = groups.find(group => group.descriptions?.[0]?.role === 'user')
      const firstTime = firstUser?.descriptions[0].sentAtMs
      const boundary = Number.isFinite(firstTime) ? firstTime + 3_600_001 : 0
      timelineIndex = { rows: data.rows, complete: data.complete, lang, day, byPrompt, labels: new Map(),
        createdAt: now, expiresAt: boundary > now ? boundary : Infinity }
      paintAll = true
    }
    const turns = paintAll ? null : dirtyTurns
    paintAll = false
    const presentDates = new Set(), presentCards = new Set()
    for (const turn of turns || data.owner.surface.querySelectorAll(pair)) {
      if (turns && !data.owner.surface.contains(turn)) continue
      const prompt = turn.querySelector(':scope > ' + user)
      const record = prompt && nativeRenderedMessageRecord(prompt)
      if (!record || (record.storedId !== data.sessionId && record.storedId !== data.requestedSessionId && record.runtimeId !== data.owner.runtimeId)) continue
      const at = timelineIndex.byPrompt.get(record.rowId)
      if (at != null) {
        if (!timelineIndex.labels.has(at)) timelineIndex.labels.set(at, timestampSeparatorParts(at, lang, now))
        const parts = timelineIndex.labels.get(at)
        if (!parts) continue
        let date = dates.get(turn)
        if (!date) {
          date = document.createElement('div')
          date.setAttribute('data-hcv-timestamp-separator', '')
          date.setAttribute('data-hcv-turn-history-generated', '')
          date.setAttribute('data-markdown-copy', 'exclude')
          date.setAttribute('role', 'separator')
          const time = document.createElement('time'), day = document.createElement('span')
          day.setAttribute('data-hcv-timestamp-day', '')
          time.append(day, document.createTextNode(''))
          date.append(time)
          dates.set(turn, date)
        }
        if (date.getAttribute('aria-label') !== parts.label) {
          date.setAttribute('aria-label', parts.label)
          date.firstChild.dateTime = parts.iso
          date.firstChild.firstChild.textContent = parts.date
          date.firstChild.lastChild.data = parts.join + parts.time
        }
        if (turn.firstElementChild !== date) turn.prepend(date)
        presentDates.add(turn)
      }
      const snapshot = snapshots.get(record.rowId)
      if (!snapshot) continue
      const final = savedTurnCardAnchor(turn)
      if (!final) continue
      presentCards.add(turn)
      let card = cards.get(turn)
      if (!card || card.snapshotId !== snapshot.snapshotId) {
        card?.dispose()
        const sameOwner = () => owned(data.scope) && current()?.sessionId === data.sessionId &&
          snapshots.get(record.rowId)?.snapshotId === snapshot.snapshotId
        const options = { snapshot, lang, sameOwner,
          onReview: (selected, path) => openSavedTurnDiff(data.scope, selected, path, data.owner),
          onApply: (selected, action) => applySavedTurnChanges(data.scope, data.sessionId, data.sessionId, selected, action, data.owner),
          onResult: (outcome, action) => { notifySavedTurnOutcome(outcome, action); scheduleRead() },
          onError: (error, action) => { notifySavedTurnOutcome(null, action); scheduleRead() } }
        card = createTurnChangesDom(options)
        card.options = options
        card.snapshotId = snapshot.snapshotId
        card.element.setAttribute('data-hcv-turn-history-generated', '')
        cards.set(turn, card)
      } else if (card.options.snapshot !== snapshot || card.options.lang !== lang) {
        card.options = { ...card.options, snapshot, lang }
        card.update(card.options)
      }
      for (const native of turn.querySelectorAll('[data-slot="aui_changed-files"]:not([data-hcv-saved-change-native])')) native.setAttribute('data-hcv-saved-change-native', '')
      placeSavedTurnCard(card.element, final)
    }
    for (const turn of turns || dates.keys()) if (dates.has(turn) && !presentDates.has(turn)) {
      dates.get(turn).remove(); dates.delete(turn)
    }
    for (const turn of turns || cards.keys()) if (cards.has(turn) && !presentCards.has(turn)) removeCard(turn)
    dirtyTurns.clear()
  }
  const subscriptions = [host.state.activeSessionId, host.state.focusedSessionId,
    host.state.focusedStoredSessionId, host.state.focusedSessionOwner].filter(Boolean)
    .map(atom => atom.subscribe(targetChanged))
  const observer = new MutationObserver(records => {
    const observePrimary = enabled(), observeTiles = tiles.observing()
    if (!observePrimary && !observeTiles) return
    let reread = false
    let rescanTiles = false
    const tileReads = new Set()
    for (const record of records) {
      const target = record.target
      if (!(target instanceof Element) || target.closest(generated)) continue
      const inPrimary = observePrimary && target.closest(primary)
      const tile = observeTiles && target.closest(tileHistorySurface)
      if (inPrimary || tile) {
        const change = savedTurnMutation(record)
        if (inPrimary && change) {
          let found = false
          // A virtualized transcript may move several pairs in one wrapper.
          // Removed pairs must also release their cards and native markers.
          if (record.type === 'childList' && change === 'read') {
            for (const nodes of [record.addedNodes, record.removedNodes]) for (const node of nodes) {
              if (!(node instanceof Element)) continue
              if (node.matches(pair)) { announce(node); found = true }
              for (const item of node.querySelectorAll(pair)) { announce(item); found = true }
            }
          }
          // Nested replies can also change the outer turn's final anchor.
          for (let item = target.closest(pair); item && inPrimary.contains(item); item = item.parentElement?.closest(pair)) {
            announce(item); found = true
          }
          if (!found) announce()
          reread ||= change === 'read'
        }
        if (tile) {
          rescanTiles ||= Boolean(change)
          if (change === 'read') tileReads.add(tile)
        }
      }
      if (record.type === 'childList') {
        const findPrimary = observePrimary && !inPrimary
        const findTile = observeTiles && !tile
        if (findPrimary && findTile && !movedElementMatches(record, historySurfaces)) continue
        if (findPrimary && movedElementMatches(record, primary)) targetChanged()
        if (findTile && movedElementMatches(record, tileHistorySurface)) rescanTiles = true
      }
    }
    if (observeTiles) tiles.processMutations(tileReads, rescanTiles)
    // A terminal tool-only turn may arrive without a message.complete event.
    if (reread) scheduleRead()
  })
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-message-streaming', 'data-state'] })
  const themeChanged = () => {
    if (!enabled()) clear()
    else { targetChanged(); announce(); scheduleRead() }
  }
  const theme = new MutationObserver(themeChanged)
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-hermes-theme', 'data-hermes-mode', 'lang'] })
  contrast.addEventListener('change', themeChanged)
  for (const type of ['message.complete', 'subagent.complete']) ctx.onEvent(type, event => {
    if (event.session_id === primaryTarget()?.runtimeId) scheduleRead()
  })
  ctx.addEventListener(document, 'visibilitychange', () => { if (enabled()) { targetChanged(); scheduleRead() } })
  mountCSS(ctx, 'data-hcv-turn-history-style', `${timestampSeparatorStyles(active + ' ' + primary)}
    ${turnChangesCardStyles(active + ' [data-chat-surface]:is([data-composer-target="main"], [data-composer-target^="tile:"])')}
    ${active} [data-hcv-saved-change-native] { display: none !important; }
  `, { surface: '[data-hcv-saved-turn-card], [data-hcv-timestamp-separator]', retainAfterFirstUse: true })
  targetChanged()
  ctx.onDispose(() => {
    disposed = true; generation++
    clearTimeout(timer); cancelAnimationFrame(frame)
    observer.disconnect(); theme.disconnect(); contrast.removeEventListener('change', themeChanged)
    subscriptions.forEach(stop => stop()); viewStops.forEach(stop => stop()); clear(); listeners.clear()
  })
  return { current, forSurface(surface) { return surface?.matches(primary) ? current() : tiles.current(surface) },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }, refresh: scheduleRead }
}
