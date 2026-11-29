/**
 * Read-only diagnostic for the isolated Hermes fixture. Never prints project
 * names, session IDs, chat text, filesystem paths, URLs, or pane IDs. The
 * function reports only structural facts and booleans from the native UI.
 *
 * Usage inside the existing Playwright helper:
 *   const { probeNativeRight } = await import('./right-sidebar-probe.mjs')
 *   console.log('HCV_RIGHT_PROBE', JSON.stringify(await probeNativeRight(page)))
 * Call at a stable state. A caller may click the test profile's native right
 * button and take a second probe; this probe never clicks or mutates the UI.
 */
export async function probeNativeRight(page) {
  return page.evaluate(() => {
    function committedFiber(element) {
      if (!element) return null
      const keys = Object.keys(element)
      let fiber = element[keys.find(key => key.startsWith('__reactFiber$'))]
      const props = element[keys.find(key => key.startsWith('__reactProps$'))]
      if (!props) return null
      if (fiber?.memoizedProps !== props) fiber = fiber?.alternate
      return fiber?.memoizedProps === props ? fiber : null
    }
    function callbacks(fiber) {
      const rows = []
      for (let hook = fiber?.memoizedState; hook; hook = hook.next) {
        const state = hook.memoizedState
        if (Array.isArray(state) && state.length === 2 && typeof state[0] === 'function' && Array.isArray(state[1])) {
          rows.push({ fn: state[0], deps: state[1] })
        }
      }
      return rows
    }
    function storeCandidates(fiber) {
      return callbacks(fiber).flatMap(({ deps }) => {
        const store = deps.length === 2 && deps[1] === undefined ? deps[0] : null
        return store && typeof store.get === 'function' && typeof store.listen === 'function' ? [store] : []
      })
    }
    function validNode(node, depth = 0) {
      if (!node || depth > 30 || typeof node.id !== 'string') return false
      if (node.type === 'group') return Array.isArray(node.panes) && node.panes.every(id => typeof id === 'string')
      return node.type === 'split' && ['row', 'column'].includes(node.orientation) &&
        Array.isArray(node.children) && node.children.length < 100 && node.children.every(n => validNode(n, depth + 1))
    }
    const safeGet = (store) => { try { return store.get() } catch { return undefined } }
    const ids = node => node.type === 'group' ? node.panes : node.children.flatMap(ids)
    const main = id => id === 'workspace' || id.startsWith('session-tile:') || id.startsWith('route-tile:')
    function kind(value) {
      if (value instanceof Set) return 'set'
      if (typeof value === 'boolean') return 'boolean'
      if (validNode(value)) return 'layout-tree'
      if (Array.isArray(value)) return 'array'
      return typeof value
    }
    function buttonData() {
      const buttons = [...document.querySelectorAll('[data-titlebar-cluster="right"] [data-tour="right-pane-toggle"]')]
        .filter(node => !node.closest('[data-hcv-right-mirror]'))
      const button = buttons.find(node => node.getClientRects().length) || buttons[0]
      const result = { candidates: buttons.length, present: !!button, visible: !!button?.getClientRects().length,
        committedFiber: false, componentMatches: 0, nativeAction: false, navigate: false, labelMatchesDom: false,
        nativeTooltipAction: false, nativeTooltipTrigger: false, nativeTooltipFiber: false, nativeLabel: 'other' }
      if (!button) return result
      const elementFiber = committedFiber(button)
      result.committedFiber = !!elementFiber
      result.nativeTooltipTrigger = button.getAttribute('data-slot') === 'tooltip-trigger'
      for (let f = elementFiber; f; f = f.return) {
        const p = f.memoizedProps
        if (p?.placement === 'toolbar' && p.label?.props?.actionId === 'view.toggleRightSidebar' &&
            p.label?.props?.text === button.getAttribute('aria-label')) result.nativeTooltipFiber = true
        if (typeof f.type !== 'function' || p?.tool?.id !== 'right-sidebar') continue
        result.componentMatches++
        result.nativeAction = typeof p.tool.onSelect === 'function'
        result.navigate = typeof p.navigate === 'function'
        result.labelMatchesDom = p.tool.label === button.getAttribute('aria-label')
        result.nativeTooltipAction = p.tool.actionId === 'view.toggleRightSidebar'
        const label = p.tool.label || ''
        result.nativeLabel = /^(?:Скрыть правую панель|Hide right sidebar)(?:$| · )/.test(label) ? 'hide' :
          /^(?:Показать правую панель|Show right sidebar)(?:$| · )/.test(label) ? 'show' : 'other'
      }
      return result
    }
    const result = { button: buttonData(), splitElements: 0, rootRowMatches: 0, rootRows: [],
      validBridgeInstances: 0, uniqueBridgeContracts: 0, duplicateSameContract: false, selected: null,
      exactBridge: false, error: null }
    const bridges = []
    try {
      const splits = [...document.querySelectorAll('[data-tree-split]')]
      result.splitElements = splits.length
      for (const node of splits) {
        for (let f = committedFiber(node); f; f = f.return) {
          const props = f.memoizedProps
          if (typeof f.type !== 'function' || props?.node?.type !== 'split' ||
              props.node.id !== node.dataset.treeSplit || props.node.orientation !== 'row' || !props.rootRow) continue
          result.rootRowMatches++
          const stores = storeCandidates(f)
          const values = stores.map(safeGet)
          const cbs = callbacks(f)
          const legacyCbs = cbs.filter(({ deps }) => deps.length === 1 && deps[0] === 'panes')
          const legacyListeners = legacyCbs.filter(({ fn }) => fn.length === 1).map(x => x.fn)
          const legacyReaders = legacyCbs.filter(({ fn }) => fn.length === 0).map(x => x.fn)
          // React Compiler replaces the source's two useCallbacks with
          // useMemoCache(4): [area, subscribe, area, getSnapshot].
          const memoRows = f.updateQueue?.memoCache?.data
          const compilerPairs = []
          if (Array.isArray(memoRows)) for (const row of memoRows) {
            if (!Array.isArray(row)) continue
            for (let i = 0; i + 3 < row.length; i++) if (row[i] === 'panes' &&
                typeof row[i + 1] === 'function' && row[i + 2] === 'panes' &&
                typeof row[i + 3] === 'function' && row[i + 1].length === 1 && row[i + 3].length === 0)
              compilerPairs.push({ subscribe: row[i + 1], read: row[i + 3] })
          }
          const listeners = compilerPairs.length === 1 ? [compilerPairs[0].subscribe] : legacyListeners
          const readers = compilerPairs.length === 1 ? [compilerPairs[0].read] : legacyReaders
          let panes = null
          try { if (readers.length === 1) panes = readers[0]() } catch { /* report failed check below */ }
          // useSyncExternalStore retains a getter on hook.queue; require its
          // snapshot to agree by identity with the compiler memo-cache getter.
          const queueSnapshots = []
          for (let hook = f.memoizedState; hook; hook = hook.next) {
            try {
              const value = hook.queue?.getSnapshot?.()
              if (Array.isArray(value) && value.length && value.every(item => item && item.area === 'panes'))
                queueSnapshots.push(value)
            } catch {}
          }
          const descriptor = {
            committedFiber: true,
            hookKinds: values.map(kind),
            hookSignature: values.length === 5 && values[0] instanceof Set && typeof values[1] === 'boolean' &&
              typeof values[2] === 'boolean' && typeof values[3] === 'boolean' && values[4] instanceof Set &&
              [...values[4]].every(side => side === 'left' || side === 'right'),
            compilerMemoRows: Array.isArray(memoRows) ? memoRows.length : 0,
            compilerRegistryPairs: compilerPairs.length,
            registryQueueSnapshots: queueSnapshots.length,
            registryQueueAgrees: !!panes && queueSnapshots.some(value => value === panes),
            registrySubscribeMatches: listeners.length,
            registryReadMatches: readers.length,
            registryReadable: Array.isArray(panes) && panes.every(p => p && typeof p.id === 'string'),
            rootStoreMatches: 0,
            narrow: typeof values[1] === 'boolean' ? values[1] : null,
            side: null,
            groupMinimized: null,
            groupPanes: null,
            shownPanes: null,
            groupShown: null,
            mode: 'fallback',
            rootRowIsTreeRow: false,
          }
          let root = null
          for (let parent = f.return; parent; parent = parent.return) {
            const roots = storeCandidates(parent).filter(store => validNode(safeGet(store)))
            if (roots.length === 1) { descriptor.rootStoreMatches++; root = roots[0] }
            else if (roots.length > 1) descriptor.rootStoreMatches += roots.length
          }
          if (descriptor.hookSignature && descriptor.registrySubscribeMatches === 1 &&
              descriptor.registryReadMatches === 1 && descriptor.registryReadable && descriptor.rootStoreMatches === 1) {
            const tree = safeGet(root), registry = new Map(panes.map(p => [p.id, p]))
            const noDuplicates = registry.size === panes.length
            descriptor.registryUnique = noDuplicates
            if (noDuplicates) {
              const placementMain = id => registry.get(id)?.data?.placement === 'main'
              const row = tree.type !== 'split' ? null : tree.orientation === 'row' ? tree :
                tree.children.find(child => child.type === 'split' && child.orientation === 'row' && ids(child).some(placementMain))
              descriptor.rootRowIsTreeRow = !!row && row === props.node
              const edge = row?.children.at(-1)
              if (row && edge?.type === 'group' && !edge.panes.some(main) &&
                  row.children.some(child => ids(child).some(main))) {
                const first = edge.panes[0]
                const index = row.children.findIndex(child => ids(child).includes(first))
                const mainIndices = row.children.flatMap((child, i) =>
                  ids(child).some(id => id === 'workspace' || placementMain(id)) ? [i] : [])
                const side = index < 0 || !mainIndices.length ? null : index < mainIndices[0] ? 'left' :
                  index > mainIndices.at(-1) ? 'right' : null
                const shown = edge.panes.filter(id => {
                  const pane = registry.get(id)
                  return !!pane && !values[0].has(id) && !(values[1] && !!pane.data?.collapsible)
                }).length
                descriptor.side = side
                descriptor.groupMinimized = !!edge.minimized
                descriptor.groupPanes = edge.panes.length
                descriptor.shownPanes = shown
                descriptor.groupShown = !edge.minimized && !(side && values[4].has(side)) && shown > 0
                descriptor.mode = values[1] ? 'narrow-native-fallback' : 'positional-group'
              }
              if (descriptor.rootRowIsTreeRow && descriptor.registryQueueAgrees)
                bridges.push({ descriptor, root, hidden: stores[0], narrow: stores[1], collapsed: stores[4], panes })
            }
          }
          result.rootRows.push(descriptor)
          break
        }
      }
      const distinct = []
      for (const bridge of bridges) {
        if (!distinct.some(value => value.root === bridge.root && value.hidden === bridge.hidden &&
            value.narrow === bridge.narrow && value.collapsed === bridge.collapsed && value.panes === bridge.panes))
          distinct.push(bridge)
      }
      result.validBridgeInstances = bridges.length
      result.uniqueBridgeContracts = distinct.length
      result.duplicateSameContract = bridges.length > 1 && distinct.length === 1
      result.exactBridge = distinct.length === 1
      if (result.exactBridge) result.selected = distinct[0].descriptor
    } catch (error) {
      // Avoid serializing exception messages which can include user data.
      result.error = error?.name || 'Error'
    }
    return result
  })
}
