import { movedElementMatches } from './dom-changes.js'

const assistant = '[data-slot="aui_assistant-message-root"]'
const response = '[data-slot="aui_response-group"]'
const live = '[data-message-streaming="true"], [data-slot="aui_response-loading"], [data-slot="aui_turn-activity"][data-state="active"]'

const rows = '[data-slot="aui_turn-pair"], [data-slot="aui_user-message-root"], ' + assistant + ', ' + response
const loading = '[data-slot="aui_response-loading"]'
const activity = '[data-slot="aui_turn-activity"]'
const footer = '[data-slot="aui_msg-actions"], [data-slot="aui_changed-files"]'

export function savedTurnMutation(record) {
  if (record.type === 'attributes') {
    if (record.attributeName === 'data-message-streaming') return record.target.dataset.messageStreaming !== 'true' ? 'read' : 'paint'
    if (record.target.matches(activity)) return record.target.dataset.state !== 'active' ? 'read' : 'paint'
    return null
  }
  if (movedElementMatches(record, [rows, loading, activity].join(', '))) return 'read'
  return movedElementMatches(record, footer) ? 'paint' : null
}

// Codex TurnDiffContent is a turn resource after any terminal outcome, not
// an assistant action. Interrupted tool-only turns often have no msg-actions.
export function savedTurnCardAnchor(turn) {
  if (turn.querySelector(live)) return null
  return [...turn.querySelectorAll(assistant)].at(-1) || turn.querySelector(response) || turn
}

export function placeSavedTurnCard(card, anchor) {
  let footer = anchor.querySelector('[data-slot="aui_msg-actions"]')
  while (footer?.parentElement && footer.parentElement !== anchor) footer = footer.parentElement
  if (footer?.parentElement === anchor) {
    if (card.nextSibling !== footer) anchor.insertBefore(card, footer)
  } else if (card.parentElement !== anchor) anchor.append(card)
}

// Keep one notice in the mounted transcript, outside message text and copy.
export function savedHistoryNotice(surface, previous, reason, lang) {
  const turn = reason && [...surface.querySelectorAll('[data-slot="aui_turn-pair"]')].at(-1)
  if (!turn) { previous?.remove(); return null }
  const node = previous || surface.ownerDocument.createElement('p')
  if (!previous) {
    node.setAttribute('role', 'status')
    node.setAttribute('data-hcv-turn-history-generated', '')
    node.setAttribute('data-hcv-saved-history-notice', '')
    node.setAttribute('data-markdown-copy', 'exclude')
    // Hermes restores the distance from the bottom. Keep a late notice in
    // the existing 32px clearance below the last positioned turn. Adding a
    // flex row here would shift the first visible frame on every return.
    Object.assign(node.style, {
      position: 'absolute', insetBlockStart: '100%', insetInline: '0',
      margin: '4px 0 0', fontSize: '12px', lineHeight: '20px',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
    })
  }
  const ru = lang === 'ru'
  const label = reason === 'limit'
    ? ru ? 'История слишком большая. Сохранённые правки недоступны.' : 'History is too large. Saved changes are unavailable.'
    : ru ? 'Не удалось загрузить все сведения о правках.' : 'Some saved changes could not be loaded.'
  if (node.textContent !== label) {
    node.textContent = label
    node.title = label
  }
  if (node.parentElement !== turn) turn.append(node)
  return node
}
