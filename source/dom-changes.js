export function movedElementMatches(record, selector) {
  for (const nodes of [record.addedNodes, record.removedNodes]) {
    for (const node of nodes) {
      if (node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))) return true
    }
  }
  return false
}

// Locale observers may run before the interface has restored its punctuation.
// Share the existing edits for this plugin instance, never guesses based on '-'.
const interfaceEdits = new WeakMap()
export function interfaceTextEdits(ctx) {
  if (!interfaceEdits.has(ctx)) interfaceEdits.set(ctx, new Map())
  return interfaceEdits.get(ctx)
}

// A detached panel can return after a language change. Give Hermes back its
// own text before forgetting a translation, unless the host has replaced it.
export function restoreTextEdits(changes, onlyDetached = false) {
  for (const [node, { original, shown }] of changes) {
    if (onlyDetached && node.isConnected) continue
    if (node.data === shown) node.data = original
    changes.delete(node)
  }
}
