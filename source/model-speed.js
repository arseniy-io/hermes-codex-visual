import { kimiCodeEffort, kimiCodeEfforts, kimiCodeName, kimiCodeReasoning } from './model-speed-data.js'
import { host, queryClient } from '@hermes/plugin-sdk'
import { codexMask } from './codex-reference.js'
import { flashEffort, pinnedAntigravityEffort } from './antigravity-catalog.js'
import { committedFiber } from './sidebar-recents.js'
import { mountCSS } from './style-scope.js'
import { tooltipCopy } from './tooltip-copy.js'
import { codexModelName, compactEffort, effortMenuLabel, modelLabel, codexChoices, availableEffort, providerName, isAntigravityProvider } from './model-speed-data.js'

// Tour markers only exist in the primary pane. Tiles have the same pair of buttons.
const modelButton = 'button:is([data-tour="model-pill"], [aria-haspopup="menu"]:has(+ [data-testid="reasoning-pill"]))'
const pill = `[data-slot="composer-surface"] ${modelButton}`
const regularPill = `${pill}:has(> span.truncate)`
const effort = '[data-slot="composer-surface"] [data-testid="reasoning-pill"]'
const effortButton = '[data-testid="reasoning-pill"]'
const familyRow = '[data-slot="dropdown-menu-sub-trigger"][class~="group/model"]'
const pairedModel = `${regularPill}:not(:disabled):has(+ ${effortButton}:not(:disabled))`
const pairedEffort = `${regularPill}:not(:disabled) + ${effortButton}:not(:disabled)`
const highlightedControl = ':is(:hover, [aria-expanded="true"]):not(:disabled)'
const search = '[data-slot="dropdown-menu-search"]'
const catalog = `[data-slot="dropdown-menu-content"]:has(> ${search})`
const menus = '[data-slot="dropdown-menu-sub-content"], [data-slot="dropdown-menu-content"]'
const providerHeader = '[class~="group/label"] > span.truncate'
const header = `${catalog} ${providerHeader}`
const tip = '[data-slot="tooltip-content"]'
const popupSurface = `${menus}, ${tip}`
const modelOptions = '[data-hcv-model-options]'
const speedOption = '[data-hcv-speed-option]'
const standardSpeed = '[data-hcv-standard-speed]'
const speedHeading = '[data-hcv-speed-heading]'
const hiddenOption = '[data-hcv-option-hidden]'
const kimiThinking = '[data-hcv-kimi-thinking]'
const fixedKimiEffort = '[data-hcv-kimi-fixed-effort]'
const kimiName = '[data-hcv-kimi-name]'
const effortChecked = 'data-hcv-effective-effort'
const effortRow = '[data-slot="dropdown-menu-radio-item"]'
const marked = `[data-hcv-model-label], [data-hcv-model-speed], [data-hcv-provider-label], [data-hcv-effort-ultra], ${modelOptions}, ${speedOption}`
const menuLabel = '[data-slot="dropdown-menu-label"]'
const optionsLabel = `:scope > ${menuLabel}`
const mountCandidates = `[data-tour="model-pill"], ${effortButton}, ${menus}, ${tip}, ${search}, ${menuLabel}`
const transcript = '[data-slot="aui_thread-content"]'
const acceleratedTier = tier => tier === 'fast' || tier === 'priority' || tier === 'ultrafast'

// Read the native menu's owning row; never guess a model from a displayed name.
function menuModel(node) {
  for (let fiber = committedFiber(node); fiber; fiber = fiber.return) {
    const props = fiber.memoizedProps
    if (typeof props?.model === 'string' && typeof props?.provider === 'string' &&
        typeof props?.onSetOptions === 'function') return props
  }
  return null
}

function effortValue(row) {
  for (let fiber = committedFiber(row); fiber; fiber = fiber.return) {
    if (typeof fiber.memoizedProps?.value === 'string') return fiber.memoizedProps.value
    if (fiber.memoizedProps?.onSetOptions) break
  }
  return ''
}

// The unsuffixed Orchestrator id has no planner name in it. Use the same
// catalog as this pane's options, never another profile's or a stale effort.
const plannerLabels = new WeakMap()
export function updatePlannerLabel(node, catalog) {
  const view = sessionView(node)
  const entry = plannerLabels.get(view)
  const group = catalog?.byModel.get('gemini-pro-orchestrator')
  if (!entry || entry.group === group) return
  entry.group = group
  if (isPlanner(view.$model.get())) entry.update()
}
const isPlanner = id => /^gemini-pro-orchestrator(?:-|$)/.test(id)

function selectedEffort(view, original) {
  const provider = view?.$provider?.get?.()
  const model = view?.$model.get()
  const current = view?.$reasoningEffort?.get() || compactEffort(original).toLowerCase().replace(/^extra high$/, 'xhigh')
  if (current === 'none' && !isAntigravityProvider(provider)) return 'Off'
  if (kimiCodeReasoning(provider, model)) return compactEffort(kimiCodeEffort(current))
  if (isAntigravityProvider(provider)) {
    if (isPlanner(model)) {
      const currentPlanner = plannerLabels.get(view)?.group?.choices.find(choice => choice.id === model)
      return currentPlanner?.planner || (document.documentElement.lang.startsWith('ru') ? 'Вариант' : 'Planner')
    }
    if (/^gemini-(?:3\.1-pro(?:-|$)|.*flash)/.test(model)) return compactEffort(flashEffort(model, current))
    const pinned = pinnedAntigravityEffort(model)
    if (pinned) return pinned
  }
  return compactEffort(original)
}

function restoreEffortCheck(row) {
  if (!row.hasAttribute(effortChecked)) return
  row.removeAttribute(effortChecked)
  setAttribute(row, 'aria-checked', String(row.dataset.state === 'checked'))
}

// ModelPill calls useSessionView(). React retains that exact context value in
// its committed dependencies, including each pane's own tier atoms.
export function sessionView(node) {
  for (let fiber = committedFiber(node); fiber; fiber = fiber.return) {
    for (let dependency = fiber.dependencies?.firstContext; dependency; dependency = dependency.next) {
      const view = dependency.memoizedValue
      if (typeof view?.$model?.get === 'function' && typeof view?.$fast?.get === 'function') return view
    }
    const view = fiber.memoizedProps?.value
    if (typeof view?.$model?.get === 'function' && typeof view?.$fast?.get === 'function') return view
  }
  return null
}

function catalogQuery(node) {
  const view = sessionView(node)
  if (typeof view?.$runtimeId?.get !== 'function') return null
  for (let fiber = committedFiber(node); fiber; fiber = fiber.return) {
    const current = fiber.memoizedProps
    const props = current?.model?.reasoningMenuContent?.props ?? current
    if (typeof props?.requestGateway !== 'function' || typeof props.profile !== 'string') continue
    const key = ['model-options', props.profile.trim() || 'default', view.$runtimeId.get() || 'global']
    if (props.ownerConnectionId) key.push('owner', props.ownerConnectionId)
    return queryClient?.getQueryCache().find({ queryKey: key, exact: true })
  }
  return null
}

function codexProvider(query) {
  return query?.state.data?.providers?.find(row => row.slug === 'openai-codex')
}

function choicesFor(node, model) {
  const query = catalogQuery(node)
  return codexChoices(codexProvider(query), model, query?.state.status === 'error')
}

function setAttribute(node, name, value) {
  if (value == null || value === '') {
    if (node.hasAttribute(name)) node.removeAttribute(name)
  } else if (node.getAttribute(name) !== value) node.setAttribute(name, value)
}

export function registerModelSpeed(ctx, active) {
  const root = document.documentElement
  let disposed = false, enabled = false, frame = 0
  let controlsDirty = false
  const surfaces = new Map()
  const dirtyMenus = new Set()
  const views = new Map()
  const pendingPresets = new Map()
  const writtenText = new Map()
  const controlLabels = new Map()
  const added = new Set()
  const catalogRetries = new Map()

  function stopCatalogRetry(menu) {
    const retry = catalogRetries.get(menu)
    if (!retry) return
    retry.stopped = true
    clearTimeout(retry.timer)
    catalogRetries.delete(menu)
  }

  function recoverColdCatalog(label, native) {
    const menu = label.closest(menus)
    const query = catalogQuery(label)
    if (!menu || !query) return
    const existing = catalogRetries.get(menu)
    if (existing && existing.query === query && existing.model === native?.model) return
    stopCatalogRetry(menu)
    const retry = { query, model: native?.model, attempts: 0, timer: 0, stopped: false }
    catalogRetries.set(menu, retry)
    function poll() {
      if (retry.stopped || catalogRetries.get(menu) !== retry) return
      if (disposed || !menu.isConnected || !root.matches(active) ||
          catalogQuery(label) !== query) { stopCatalogRetry(menu); return }
      const current = native && menuModel(label)
      const provider = codexProvider(query)
      const pending = provider?.hcv_catalog === 'pending'
      const caps = provider?.capabilities?.[retry.model]
      if ((native && (!current || current.model !== retry.model || current.provider !== 'openai-codex')) ||
          (!pending && (!native || provider?.hcv_catalog || caps?.fast !== false || caps.ultrafast !== false)) ||
          menu.querySelector(speedOption)) { stopCatalogRetry(menu); return }
      // A failed refresh keeps the last catalog in data with status 'error'.
      // Wait for an in-flight request, then use the same bounded retries.
      if (query.state.fetchStatus !== 'idle') {
        retry.timer = setTimeout(poll, 1000)
        return
      }
      retry.attempts++
      void queryClient.refetchQueries({ queryKey: query.queryKey, exact: true, type: 'active' }, { cancelRefetch: false })
        .catch(() => {}).finally(() => {
          if (retry.stopped) return
          if (retry.attempts >= 5) return
          retry.timer = setTimeout(poll, 1000)
        })
    }
    poll()
  }

  function editText(element, format) {
    const node = element && [...element.childNodes].find(child => child.nodeType === 3)
    if (!node) return
    const previous = writtenText.get(node)
    const original = node.data === previous?.value ? previous.original : node.data
    const value = format(original)
    if (value !== original) writtenText.set(node, { original, value })
    else writtenText.delete(node)
    if (node.data !== value) node.data = value
    return value
  }

  function suppressTooltip(trigger) {
    const described = trigger.getAttribute('aria-describedby')
    if (!described) return
    const accessible = document.getElementById(described)
    const tooltip = accessible?.closest(tip)
    // Keyboard focus can mount a Tip without any pointer event. Hide the
    // portal including its arrow, leaving the button's accessible name intact.
    if (tooltip) tooltip.setAttribute('data-hcv-picker-tip', '')
  }

  function editControlLabel(button, format) {
    if (button.matches(effortButton)) {
      const view = sessionView(button)
      const fixed = kimiCodeReasoning(view?.$provider?.get?.(), view?.$model?.get()) === 'fixed'
      const choices = view?.$provider?.get() === 'openai-codex' && choicesFor(button, view.$model.get())
      const empty = choices && !choices.levels.length && !choices.fast && !choices.ultrafast &&
        !view.$fast.get() && !acceleratedTier(view.$serviceTier?.get())
      setAttribute(button, 'data-hcv-option-hidden', fixed || empty ? 'true' : '')
    }
    const title = button.getAttribute('aria-label')
    const previous = controlLabels.get(button)
    const original = previous?.value === title ? previous.original : title
    const value = original && format(original)
    if (value && value !== original) controlLabels.set(button, { original, value })
    else controlLabels.delete(button)
    setAttribute(button, 'aria-label', value)
  }

  function writeElement(parent, marker, tag, text, before = null) {
    let node = parent.querySelector(`:scope > ${marker}`)
    if (!node) {
      node = document.createElement(tag)
      node.setAttribute(marker.slice(1, -1), '')
      added.add(node)
    }
    if (node.parentElement !== parent || node.nextElementSibling !== before) parent.insertBefore(node, before)
    if (node.textContent !== text) node.textContent = text
    return node
  }

  function removeElement(node) {
    node.remove()
    added.delete(node)
  }

  function resetPresentation() {
    pendingPresets.clear()
    for (const node of document.querySelectorAll('[data-hcv-picker-tip]')) node.removeAttribute('data-hcv-picker-tip')
    for (const menu of catalogRetries.keys()) stopCatalogRetry(menu)
    for (const node of added) node.remove()
    added.clear()
    for (const [node, { original, value }] of writtenText) if (node.data === value) node.data = original
    writtenText.clear()
    for (const [button, { original, value }] of controlLabels) {
      if (button.getAttribute('aria-label') === value) button.setAttribute('aria-label', original)
    }
    controlLabels.clear()
    for (const node of document.querySelectorAll(marked)) {
      for (const key of ['model-label', 'model-speed', 'provider-label', 'model-options', 'speed-option', 'effort-ultra']) node.removeAttribute(`data-hcv-${key}`)
    }
    for (const node of document.querySelectorAll(`${hiddenOption}, ${kimiThinking}`)) {
      node.removeAttribute('data-hcv-option-hidden')
      node.removeAttribute('data-hcv-kimi-thinking')
    }
    for (const row of document.querySelectorAll(`[${effortChecked}]`)) restoreEffortCheck(row)
    for (const dispose of views.values()) for (const off of dispose) off()
    views.clear()
  }

  // On a live chat the host can restore the preset while the old model
  // still owns SessionView. Its write is skipped, then session.info echoes
  // the old level. Match the native picker for this exact selection.
  // Tiles optimistically paint before approval and apply their own preset.
  function rememberPick(trigger, row) {
    const view = sessionView(trigger)
    pendingPresets.delete(view)
    const session = view?.$runtimeId?.get()
    if (!view || view.kind === 'tile' || !row || row.querySelector(':scope > .codicon-check')) return
    for (let fiber = committedFiber(row); fiber; fiber = fiber.return) {
      const { family, provider, controller, defaultEffort } = fiber.memoizedProps ?? {}
      if (!family?.id || !provider?.slug || !controller?.presetFor || !controller.applyPreset) continue
      const model = family.id, slug = provider.slug
      const kimi = kimiCodeReasoning(slug, model)
      if (slug !== 'openai-codex' && (!kimi || kimi === 'fixed')) return
      const preset = controller.presetFor(slug, model)
      const caps = provider.capabilities?.[model]
      const codex = slug === 'openai-codex'
      const choices = codex ? codexChoices(provider, model, catalogQuery(trigger)?.state.status === 'error') : null
      if (!session && !choices) return
      const requested = preset.effort ?? (codex ? defaultEffort : undefined)
      const effort = requested && caps?.reasoning !== false ? availableEffort(choices, requested) : undefined
      const speed = choices ?? caps
      const preferred = preset.serviceTier ?? (preset.fast ? 'priority' : 'normal')
      const tier = preferred === 'ultrafast' && speed?.ultrafast ? 'ultrafast'
        : preferred === 'priority' && speed?.fast ? 'priority' : 'normal'
      const restoreTier = codex && controller.allowSpeed !== false
      if (effort || restoreTier) pendingPresets.set(view, { session, controller, model, provider: slug, effort,
        tier: restoreTier ? tier : undefined, previous: view.$model.get(), previousProvider: view.$provider.get(),
        until: Date.now() + 10000 })
      return
    }
  }

  function restorePick(view, button) {
    const pick = pendingPresets.get(view)
    if (!pick) return
    const model = view.$model.get()
    if (model === pick.previous && view.$provider.get() === pick.previousProvider &&
        Date.now() < pick.until && view.$runtimeId.get() === pick.session) return
    if (Date.now() >= pick.until || view.$runtimeId.get() !== pick.session ||
        model !== pick.model || view.$provider.get() !== pick.provider) {
      pendingPresets.delete(view)
      return
    }
    const choices = pick.provider === 'openai-codex' && choicesFor(button, model)
    const effort = pick.effort && availableEffort(choices, pick.effort)
    const patch = {}
    if (effort && view.$reasoningEffort.get() !== effort) patch.effort = effort

    // A reasoning write publishes session.info with the tier that was
    // current when it started. Sending both writes together can therefore
    // undo the new tier in the UI after the owner has already accepted it.
    // Wait for this view's wire echo, then restore speed alone if needed.
    if (pick.session && pick.tier && effort && !pick.expired) {
      if (!pick.awaitingEffort && (patch.effort || !view.$reasoningEffortWire?.get())) {
        pick.awaitingEffort = true
        if (patch.effort) pick.controller.applyPreset({ effort }, { model, provider: pick.provider })
        setTimeout(() => {
          if (pendingPresets.get(view) !== pick) return
          pick.expired = true
          controlsDirty = true
          schedule()
        }, 1500)
        return
      }
      if (pick.awaitingEffort && !view.$reasoningEffortWire?.get()) return
    }
    pendingPresets.delete(view)
    if (pick.awaitingEffort) delete patch.effort
    const tier = view.$serviceTier?.get() || (view.$fast.get() ? 'priority' : 'normal')
    const supported = !choices || pick.tier === 'normal' || choices[pick.tier === 'priority' ? 'fast' : pick.tier]
    if (supported && pick.tier && pick.tier !== (tier === 'fast' ? 'priority' : tier)) patch.serviceTier = pick.tier
    if (Object.keys(patch).length) pick.controller.applyPreset(patch, { model, provider: pick.provider })
  }

  function labelControls() {
    const seen = new Set()
    for (const [button, { type }] of surfaces) {
      if (type === 'effort') {
        const view = sessionView(button)
        const choices = view?.$provider?.get() === 'openai-codex' && choicesFor(button, view.$model.get())
        const label = editText(button.querySelector(':scope > span'), original => {
          if (!choices) return selectedEffort(view, original)
          const requested = view.$reasoningEffort?.get() || compactEffort(original).toLowerCase().replace(/^extra high$/, 'xhigh')
          const value = availableEffort(choices, requested, view.$reasoningEffortWire?.get())
          return !value ? (/^ru/i.test(root.lang) ? 'Усилия' : 'Effort') : value === 'none' ? 'Off' : compactEffort(value)
        })
        const describe = original => label ? original.replace(/(:\s*).+$/u, '$1' + label) : effortMenuLabel(original)
        setAttribute(button, 'data-hcv-effort-ultra', label === 'Ultra' ? 'true' : '')
        suppressTooltip(button)
        editControlLabel(button, describe)
        continue
      }
      if (type !== 'model') continue
      suppressTooltip(button)
      const node = button.querySelector(':scope > span.truncate')
      if (!node) {
        editControlLabel(button, tooltipCopy)
        setAttribute(button, 'data-hcv-model-speed', '')
        continue
      }
      const view = sessionView(node)
      if (!view) {
        setAttribute(node, 'data-hcv-model-label', '')
        setAttribute(button, 'data-hcv-model-speed', '')
        continue
      }
      seen.add(view)
      if (!views.has(view)) {
        const update = () => {
          controlsDirty = true
          queueOptions()
        }
        const atoms = [view.$model, view.$provider, view.$reasoningEffort, view.$reasoningEffortWire, view.$fast, view.$serviceTier, view.$runtimeId]
        plannerLabels.set(view, { update })
        const subscriptions = atoms.filter(atom => typeof atom?.listen === 'function').map(atom => atom.listen(update))
        views.set(view, [...subscriptions, () => plannerLabels.delete(view), () => pendingPresets.delete(view)])
      }
      restorePick(view, button)
      const tier = view.$serviceTier?.get(), fast = view.$fast.get()
      const speed = tier === 'ultrafast' ? 'ultrafast' : fast || tier === 'priority' || tier === 'fast' ? 'fast' : ''
      // With a standard tier, a model ID ending in -fast is part of the model name.
      const provider = view.$provider?.get?.(), model = view.$model.get()
      const pinned = isAntigravityProvider(provider) && pinnedAntigravityEffort(model)
      const name = editText(node, original => {
        const kimi = kimiCodeName(provider, model)
        if (kimi) return kimi
        if (isAntigravityProvider(provider) && isPlanner(model)) return 'Orchestrator'
        const base = speed ? modelLabel(original).name : original
        const label = pinned ? base.replace(/ (?:Minimal|Low|Medium|Extra High|High|Xhigh|Max|Ultra)$/i, '') : base
        if (pinned && model.startsWith('claude-') && !/^Claude /i.test(label)) return 'Claude ' + label
        return codexModelName(label)
      })
      setAttribute(node, 'data-hcv-model-label', name)
      const choices = speed && provider === 'openai-codex' && choicesFor(button, model)
      setAttribute(button, 'data-hcv-model-speed', choices && !choices[speed] ? '' : speed)
      editControlLabel(button, original => name
        ? tooltipCopy(original).replace(/^(Модель|Model)(?: ·)? .+$/iu, (_, label) => `${label} ${name}`)
        : tooltipCopy(original))
    }
    for (const [view, dispose] of views) if (!seen.has(view)) { for (const off of dispose) off(); views.delete(view) }
    // Consume only the labels written above. The native DOM updates are queued
    // by the observer before this animation frame.
    for (const { type, observer } of surfaces.values()) {
      if (type === 'model' || type === 'effort') observer.takeRecords()
    }
  }

  // Some controls exist only in the native submenu. Desktop omits the
  // reasoning button entirely on models that offer speed alone.
  function needsSubmenu(row) {
    for (let fiber = committedFiber(row); fiber; fiber = fiber.return) {
      const { family, provider, controller } = fiber.memoizedProps ?? {}
      if (!family?.id || !provider?.slug || !controller) continue
      const caps = provider.capabilities?.[family.id]
      if (caps?.daybreak && controller.daybreak) return true
      return caps?.reasoning === false && controller.allowSpeed !== false &&
        (caps.fast || caps.ultrafast || (controller.current?.model === family.id &&
          (controller.current.fast || acceleratedTier(controller.current.serviceTier))))
    }
    return false
  }

  function labelCatalog(menu) {
    const input = menu.querySelector(search)
    if (input && codexProvider(catalogQuery(input))?.hcv_catalog === 'pending') recoverColdCatalog(input)
    else stopCatalogRetry(menu)
    if (menu.hasAttribute('data-hcv-model-list')) {
      for (const row of menu.querySelectorAll(familyRow)) {
        const keep = needsSubmenu(row)
        setAttribute(row, 'aria-haspopup', keep ? 'menu' : '')
        setAttribute(row, 'aria-expanded', keep ? String(row.dataset.state === 'open') : '')
      }
    }
    for (const node of menu.querySelectorAll(providerHeader)) {
      const value = node.textContent.trim(), short = providerName(value)
      setAttribute(node, 'data-hcv-provider-label', short !== value || short === 'GPT' || short === 'Gemini' ? short : '')
    }
    // Keep the host's highlighted text intact for search and theme changes.
    for (const node of menu.querySelectorAll('[class~="group/model"] > span > span.min-w-0.truncate:not([data-hcv-kimi-name])')) {
      if (!/^(Kimi |K3\b)/i.test(node.textContent)) continue
      for (let fiber = committedFiber(node); fiber; fiber = fiber.return) {
        const { family, provider } = fiber.memoizedProps ?? {}
        if (!family?.id || !provider?.slug) continue
        const name = kimiCodeName(provider.slug, family.id)
        if (name && name !== node.textContent) {
          const title = writeElement(node.parentElement, kimiName, 'span', name, node)
          if (title.className !== node.className) title.className = node.className
        }
        break
      }
    }
  }

  function options(menu) {
    const isRu = /^ru(?:-|$)/i.test(root.lang)
    const speedLanguage = isRu || !root.lang || /^en(?:-|$)/i.test(root.lang)
    const label = menu.querySelector(optionsLabel)
    const native = menuModel(label)
    if (!native) {
      if (menu.hasAttribute('data-hcv-model-options')) {
        menu.removeAttribute('data-hcv-model-options')
        for (const node of menu.querySelectorAll(`${standardSpeed}, ${speedHeading}`)) removeElement(node)
      }
      stopCatalogRetry(menu)
      return
    }
    if (!menu.hasAttribute('data-hcv-model-options')) menu.setAttribute('data-hcv-model-options', '')
    const kimi = kimiCodeReasoning(native.provider, native.model)
    const codex = native.provider === 'openai-codex'
    const choices = codex && choicesFor(label, native.model)
    const raw = native.effort || native.defaultEffort
    const effective = kimi ? kimiCodeEffort(raw) : choices && availableEffort(choices, raw, native.effortWire)
    const radioRows = [...menu.querySelectorAll(effortRow)]
    for (const row of radioRows) {
      const value = (kimi || choices) && effortValue(row)
      const hidden = choices ? !choices.levels.includes(value) : value && !kimiCodeEfforts.has(value)
      setAttribute(row, 'data-hcv-option-hidden', hidden ? 'true' : '')
      if (value && value === effective && effective !== raw) {
        setAttribute(row, effortChecked, 'true')
        setAttribute(row, 'aria-checked', 'true')
      } else restoreEffortCheck(row)
      editText(row, original => value ? compactEffort(value) : effortMenuLabel(original))
    }
    const thinking = menu.querySelector(':scope > [data-slot="dropdown-menu-item"]:has(> [role="switch"]:not([aria-label]))')
    if (thinking) {
      setAttribute(thinking, 'data-hcv-kimi-thinking', kimi === 'toggle' ? 'true' : '')
      setAttribute(thinking, 'data-hcv-option-hidden', (choices ? !choices.off : kimi && kimi !== 'toggle') ? 'true' : '')
    }
    const fixed = kimi === 'fixed'
    const hideEfforts = fixed || (choices && !choices.levels.length)
    const group = radioRows[0]?.closest('[role="group"]')
    if (group) {
      setAttribute(group, 'data-hcv-option-hidden', hideEfforts ? 'true' : '')
      const heading = group.previousElementSibling
      if (heading?.matches(menuLabel)) setAttribute(heading, 'data-hcv-option-hidden', hideEfforts ? 'true' : '')
    }
    const separator = menu.querySelector(':scope > [data-slot="dropdown-menu-separator"]')
    if (fixed) writeElement(menu, fixedKimiEffort, 'div', isRu ? 'Размышления всегда включены' : 'Thinking is always on')
    else {
      const note = menu.querySelector(fixedKimiEffort)
      if (note) removeElement(note)
    }
    if (!speedLanguage) return
    const rows = []
    const items = [...menu.querySelectorAll(':scope > [data-slot="dropdown-menu-item"]')]
    for (const row of items) {
      const control = row.querySelector(':scope > [data-slot="switch"][role="switch"]')
      const name = (control?.getAttribute('aria-label') || '').trim().toLowerCase()
      const kind = /^(?:быстрая|быстрый|fast)$/.test(name) ? 'fast' :
        /^(?:ультрабыстрая|ультрабыстрый|ultrafast)$/.test(name) ? 'ultrafast' : ''
      if (kind) setAttribute(row, 'data-hcv-option-hidden', choices && !choices[kind] ? 'true' : '')
      const visible = kind && (!choices || choices[kind])
      setAttribute(row, 'data-hcv-speed-option', visible ? kind : '')
      if (visible) rows.push(row)
      editText(row, original => visible && isRu ? (kind === 'fast' ? 'Быстрый' : 'Ультрабыстрый') : original)
    }
    const reset = items.find(row => /^(?:Использовать стандартную скорость|Use standard speed)$/iu.test(row.textContent.trim()))
    const activeTier = codex && acceleratedTier(native.serviceTier)
    const onlyEffort = (kimi || codex) && !activeTier && items.every(row => row.matches(hiddenOption))
    const speedFirst = codex && items.every(row => row === reset || row.matches(hiddenOption) || row.matches(speedOption))
    setAttribute(label, 'data-hcv-option-hidden', onlyEffort || speedFirst ? 'true' : '')
    if (separator) setAttribute(separator, 'data-hcv-option-hidden', hideEfforts || onlyEffort ? 'true' : '')
    if (!rows.length && codex && (!choices || codexProvider(catalogQuery(label))?.hcv_catalog === 'pending')) recoverColdCatalog(label, native)
    else stopCatalogRetry(menu)
    if (!rows.length && !reset && !activeTier) {
      for (const node of menu.querySelectorAll(`${standardSpeed}, ${speedHeading}`)) removeElement(node)
      return
    }
    const before = rows[0] || reset || menu.querySelector(':scope > [data-slot="dropdown-menu-separator"]')
    let standard = menu.querySelector(standardSpeed)
    if (reset) {
      if (standard) removeElement(standard)
      standard = null
    } else {
      standard = writeElement(menu, standardSpeed, 'div', isRu ? 'Стандартный' : 'Standard', before)
      setAttribute(standard, 'role', 'menuitemradio')
      setAttribute(standard, 'tabindex', '-1')
      const accelerated = activeTier || rows.some(row => row.querySelector('[role="switch"]').getAttribute('aria-checked') === 'true')
      setAttribute(standard, 'aria-checked', String(!accelerated))
    }
    const title = writeElement(menu, speedHeading, 'div', isRu ? 'Скорость' : 'Speed', standard || before)
    setAttribute(title, 'data-hcv-first-section', speedFirst ? 'true' : '')
  }

  function sync() {
    frame = 0
    if (!enabled) return
    for (const [node, { type, observer }] of surfaces) {
      if (node.isConnected) continue
      surfaces.get(node).detach?.()
      observer.disconnect()
      surfaces.delete(node)
      dirtyMenus.delete(node)
      if (type === 'options' || type === 'catalog') stopCatalogRetry(node)
      if (type === 'model' || type === 'effort') controlsDirty = true
    }
    if (controlsDirty) {
      controlsDirty = false
      labelControls()
    }
    for (const menu of dirtyMenus) {
      const surface = surfaces.get(menu)
      if (surface.type === 'catalog') labelCatalog(menu)
      else options(menu)
      surface.observer.takeRecords()
    }
    dirtyMenus.clear()
    for (const node of added) if (!node.isConnected) added.delete(node)
    for (const node of writtenText.keys()) if (!node.isConnected) writtenText.delete(node)
    for (const node of controlLabels.keys()) if (!node.isConnected) controlLabels.delete(node)
  }

  function schedule() { if (!frame && enabled) frame = requestAnimationFrame(sync) }
  function invalidate(node, type) {
    if (type === 'catalog' || type === 'options') dirtyMenus.add(node)
    else controlsDirty = true
    schedule()
  }
  function queueOptions() {
    for (const [node, { type }] of surfaces) if (type === 'options') dirtyMenus.add(node)
    if (dirtyMenus.size || controlsDirty) schedule()
  }
  function queueAll() {
    for (const [node, { type }] of surfaces) invalidate(node, type)
  }

  function preventTip(event) {
    // Radix delays the Tip from pointermove. Don't start that timer.
    if (event.pointerType === 'mouse') event.preventDefault()
  }

  function listOnly(menu) {
    const trigger = document.getElementById(menu.getAttribute('aria-labelledby'))
    // The full composer keeps its model-only list even if a fixed model
    // temporarily removes ReasoningPill. The compact trigger is icon-only.
    if (!trigger?.matches(pill) || !trigger.querySelector(':scope > span.truncate')) return
    menu.setAttribute('data-hcv-model-list', '')
    function move(event) {
      const row = event.target.closest(familyRow)
      if (row && !row.hasAttribute('aria-haspopup')) event.stopPropagation()
    }
    function key(event) {
      if (event.key === 'ArrowRight' && event.target.closest(`${search}, ${familyRow}`)) {
        const row = event.target.closest(familyRow) || menu.querySelector(familyRow + '[data-kb-active]')
        if (!row?.hasAttribute('aria-haspopup')) event.stopPropagation() // keep native text caret movement
      }
    }
    function select(event) {
      if (event.shiftKey || event.defaultPrevented || event.target.closest('button[aria-pressed]')) return
      const row = event.target.closest(familyRow)
      if (event.type === 'click' || event.key === 'Enter' || (row && event.key === ' ')) {
        rememberPick(trigger, row || (event.key === 'Enter' && event.target.closest(search)
          ? menu.querySelector(familyRow + '[data-kb-active]') : null))
      }
    }
    menu.addEventListener('pointermove', move, true)
    menu.addEventListener('keydown', key, true)
    menu.addEventListener('keydown', select, true)
    menu.addEventListener('click', select, true)
    return () => {
      menu.removeEventListener('pointermove', move, true)
      menu.removeEventListener('keydown', key, true)
      menu.removeEventListener('keydown', select, true)
      menu.removeEventListener('click', select, true)
      menu.removeAttribute('data-hcv-model-list')
      if (menu.isConnected) for (const row of menu.querySelectorAll(familyRow)) {
        row.setAttribute('aria-haspopup', 'menu')
        row.setAttribute('aria-expanded', String(row.dataset.state === 'open'))
      }
    }
  }

  function watch(node, type) {
    if (surfaces.has(node)) return
    const observer = new MutationObserver(() => invalidate(node, type))
    const attributes = type === 'options' ? ['aria-checked', 'aria-label'] :
      type === 'model' || type === 'effort' ? ['aria-describedby', 'aria-label'] : null
    observer.observe(node, { subtree: true, childList: true, characterData: true,
      ...(attributes ? { attributeFilter: attributes } : {}) })
    let detach
    if (type === 'catalog') detach = listOnly(node)
    if (type === 'model' || type === 'effort') {
      node.addEventListener('pointermove', preventTip, true)
      detach = () => node.removeEventListener('pointermove', preventTip, true)
    }
    surfaces.set(node, { type, observer, detach })
  }

  function discover(node) {
    // A portal can mount its container before the search or options label.
    if (node.matches(`${search}, ${menuLabel}`)) node = node.parentElement
    if (!node?.isConnected || surfaces.has(node)) return
    const type = node.matches(pill) ? 'model' :
      node.matches(effort) ? 'effort' :
        node.matches(catalog) ? 'catalog' :
          node.matches(menus) && menuModel(node.querySelector(optionsLabel)) ? 'options' : ''
    if (type) {
      if (type === 'effort' && node.previousElementSibling?.matches(pill)) discover(node.previousElementSibling)
      watch(node, type)
      invalidate(node, type)
    } else if (node.matches(tip)) {
      for (const [button, surface] of surfaces) {
        if (surface.type !== 'model' && surface.type !== 'effort') continue
        const described = button.getAttribute('aria-describedby')
        if (described && node.contains(document.getElementById(described))) {
          controlsDirty = true
          schedule()
          break
        }
      }
    }
  }

  function activate(event) {
    if (!enabled || !(event.target instanceof Element) || !event.target.closest(modelOptions) || !root.matches(active)) return
    if (pendingPresets.size && (event.type === 'click' || ['Enter', ' '].includes(event.key))) {
      pendingPresets.delete(sessionView(event.target))
    }
    if (!event.target.closest('[role="switch"]') && (event.type === 'click' || ['Enter', ' '].includes(event.key))) {
      const item = event.target.closest('[data-slot="dropdown-menu-item"]')
      const toggle = item?.querySelector(':scope > [role="switch"]:not([aria-label])')
      if (toggle && !item.hasAttribute('data-disabled')) {
        event.preventDefault()
        event.stopPropagation()
        toggle.click()
        return
      }
    }
    const resumeThinking = event.type === 'click' && event.target.closest(`${kimiThinking} [role="switch"][aria-checked="false"]`)
    if (resumeThinking) {
      const native = menuModel(resumeThinking.closest(menus)?.querySelector(optionsLabel))
      if (kimiCodeReasoning(native?.provider, native?.model) === 'toggle') {
        event.preventDefault(); event.stopPropagation()
        native.onSetOptions({ effort: 'max' })
        return
      }
    }
    const standard = event.target.closest(`${standardSpeed}:not([aria-disabled="true"])`)
    const option = event.target.closest(speedOption)
    if (!standard && !option && event.type === 'keydown' && event.key === 'ArrowDown') {
      const item = event.target.closest('[role^="menuitem"]')
      const nextStandard = item?.parentElement?.querySelector(`:scope > ${standardSpeed}:not([aria-disabled="true"])`)
      let previous = nextStandard?.previousElementSibling
      while (previous && !previous.matches('[role^="menuitem"]')) previous = previous.previousElementSibling
      if (previous === item) {
        event.preventDefault(); event.stopPropagation(); nextStandard.focus()
      }
      return
    }
    if (!standard && !option) return
    if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) {
      if (event.key === 'ArrowDown' && standard) {
        const next = standard.parentElement.querySelector('[data-hcv-speed-option]')
        if (next) { event.preventDefault(); event.stopPropagation(); next.focus() }
      } else if (event.key === 'ArrowUp' && standard) {
        let previous = standard.previousElementSibling
        while (previous && !previous.matches('[role^="menuitem"]')) previous = previous.previousElementSibling
        if (previous) { event.preventDefault(); event.stopPropagation(); previous.focus() }
      } else if (event.key === 'ArrowUp' && option) {
        const previous = option.previousElementSibling
        if (previous?.hasAttribute('data-hcv-standard-speed')) {
          event.preventDefault(); event.stopPropagation(); previous.focus()
        }
      }
      return
    }
    if (option && event.target.closest('[role="switch"]')) return
    const control = standard ? standard.parentElement.querySelector('[data-hcv-speed-option] [role="switch"][aria-checked="true"]') :
      option.querySelector('[role="switch"]')
    event.preventDefault(); event.stopPropagation()
    if (control) control.click()
    else if (standard) {
      const native = menuModel(standard.parentElement.querySelector(optionsLabel))
      if (native?.provider === 'openai-codex' && acceleratedTier(native.serviceTier)) native.onSetOptions({ serviceTier: 'normal' })
    }
  }
  document.addEventListener('click', activate, true)
  document.addEventListener('keydown', activate, true)
  const mounts = new MutationObserver(records => {
    let removed = false
    for (const { target, addedNodes, removedNodes } of records) {
      // The composer is outside the message list. Its menus and tooltips
      // mount in portals, even when an action originates inside a message.
      if (target.closest?.(transcript)) continue
      removed ||= removedNodes.length > 0
      for (const node of addedNodes) {
        if (!(node instanceof Element) || !node.isConnected || node.matches(transcript)) continue
        // Radix portals put the surface directly inside the popper. The menu
        // itself owns its rows; submenus mount through a separate portal.
        const surface = node.hasAttribute('data-radix-popper-content-wrapper') ? node.firstElementChild : node
        if (surface?.matches(popupSurface)) {
          discover(surface)
          continue
        }
        if (node.matches(mountCandidates)) discover(node)
        if (node.firstElementChild) for (const child of node.querySelectorAll(mountCandidates)) discover(child)
      }
    }
    if (removed) {
      for (const node of surfaces.keys()) if (!node.isConnected) { schedule(); break }
    }
  })
  function stop() {
    enabled = false
    mounts.disconnect()
    cancelAnimationFrame(frame)
    frame = 0
    controlsDirty = false
    dirtyMenus.clear()
    for (const { observer, detach } of surfaces.values()) {
      observer.disconnect()
      detach?.()
    }
    surfaces.clear()
    resetPresentation()
  }
  function refreshTheme(localeChanged = false) {
    if (disposed) return
    if (!root.matches(active)) {
      if (enabled) stop()
      return
    }
    if (!enabled) {
      enabled = true
      mounts.observe(document.body, { subtree: true, childList: true })
      for (const node of document.querySelectorAll(mountCandidates)) discover(node)
    } else if (localeChanged) {
      resetPresentation()
      queueAll()
    }
  }
  const theme = new MutationObserver(records => refreshTheme(records.some(record => record.attributeName === 'lang')))
  theme.observe(root, { attributes: true, attributeFilter: ['data-hermes-theme', 'lang'] })
  const subscriptions = [host.state.profile, host.state.connectionId].map(atom => atom.listen(() => {
    pendingPresets.clear()
    queueAll()
  }))
  const unsubscribeCatalog = queryClient?.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.query.queryKey[0] !== 'model-options') return
    if (event.action.type === 'success' || event.action.type === 'error') {
      controlsDirty = true
      if (codexProvider(event.query)?.hcv_catalog === 'pending') {
        for (const [menu, surface] of surfaces) if (surface.type === 'catalog') dirtyMenus.add(menu)
      }
      queueOptions()
    }
  })

  mountCSS(ctx, 'data-hcv-model-speed-style', `
    ${active} ${hiddenOption}, ${active} ${kimiName} + span { display: none !important; }
    ${active} [${effortChecked}]::after {
      content: ""; margin-inline-start: auto; width: 12px; height: 12px; flex: none;
      background: currentColor; mask: ${codexMask('check')} center / contain no-repeat;
    }
    ${active} ${modelOptions} ${fixedKimiEffort} {
      color: var(--hcv-dropdown-muted);
      font: 400 13px/18px var(--hcv-ui-font);
      padding: 8px 10px;
    }
    ${active} [data-hcv-picker-tip] { display: none !important; }
    ${active} ${header}[data-hcv-provider-label] { font-size: 0; text-transform: none; }
    ${active} ${header}[data-hcv-provider-label]::after { content: attr(data-hcv-provider-label); font: 400 13px/18px var(--hcv-ui-font); }
    ${active} ${pill} > [data-testid="model-pinned-dot"] { display: none; }
    ${active} ${modelOptions} {
      box-sizing: border-box;
      inline-size: min(248px, calc(100vw - 24px));
      max-inline-size: calc(100vw - 24px);
      max-block-size: calc(100dvh - 16px);
      overflow-y: auto;
    }
    ${active} ${modelOptions} :is(${speedHeading}, ${standardSpeed}, ${speedOption}) {
      margin-inline: 3px;
    }
    ${active} ${modelOptions} ${speedHeading} {
      border-block-start: 1px solid var(--hcv-hairline);
      color: var(--hcv-dropdown-muted);
      font: 600 11px/16px var(--hcv-ui-font);
      margin-block-start: 3px;
      padding: 5px 7px 2px;
    }
    ${active} ${modelOptions} [data-hcv-first-section] {
      border-block-start: 0;
      margin-block-start: 0;
    }
    ${active} ${modelOptions} :is(${standardSpeed}, ${speedOption}) {
      padding: 4px 7px;
      border-radius: 5px;
      color: var(--hcv-dropdown-text);
      font: 400 13px/18px var(--hcv-ui-font);
    }
    ${active} ${modelOptions} ${speedOption} {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 16px;
      column-gap: 8px;
      align-items: center;
    }
    ${active} ${modelOptions} ${standardSpeed} {
      display: flex;
      align-items: center;
      min-block-size: 28px;
      cursor: default;
    }
    ${active} ${modelOptions} [data-slot="dropdown-menu-radio-item"] {
      min-block-size: 28px;
      font: 400 13px/18px var(--hcv-ui-font);
    }
    ${active} ${pill}[data-hcv-model-speed]::before {
      content: ''; inline-size: 14px; block-size: 14px; flex: none; background: currentColor;
    }
    ${active} ${pill}[data-hcv-model-speed="fast"]::before { mask: ${codexMask('speedFast')} center / contain no-repeat; }
    ${active} ${pill}[data-hcv-model-speed="ultrafast"]::before { mask: ${codexMask('speedUltrafast')} center / contain no-repeat; }
    @media (forced-colors: none) {
      ${active} ${regularPill}, ${active} ${effort} {
        align-items: center;
        border-radius: calc(var(--composer-control-size, 28px) / 2) !important;
        block-size: var(--composer-control-size, 28px);
        font: 400 14px/18px var(--hcv-ui-font);
        padding-inline: 8px;
        --chrome-action-hover: var(--hcv-composer-hover, var(--hcv-dropdown-hover));
      }
      ${active} ${regularPill} { color: var(--hcv-text); gap: 4px; }
      ${active} ${pairedModel} {
        border-start-start-radius: calc(var(--composer-control-size, 28px) / 2) !important;
        border-end-start-radius: calc(var(--composer-control-size, 28px) / 2) !important;
        border-start-end-radius: 0 !important;
        border-end-end-radius: 0 !important;
        margin-inline-end: calc(-1 * var(--composer-control-gap, 4px));
        padding-inline-end: 3px;
      }
      ${active} ${effort} { color: var(--hcv-text); }
      /* Square inner corners only when both buttons can paint the shared fill. */
      ${active} ${pairedEffort} {
        border-start-start-radius: 0 !important;
        border-end-start-radius: 0 !important;
        border-start-end-radius: calc(var(--composer-control-size, 28px) / 2) !important;
        border-end-end-radius: calc(var(--composer-control-size, 28px) / 2) !important;
        padding-inline: 3px 6px;
      }
      ${active} ${regularPill} > span.truncate,
      ${active} ${effort} > span {
        font: 400 14px/18px var(--hcv-ui-font);
      }
      ${active} ${effort} > span {
        color: var(--hcv-muted);
      }
      ${active} ${effort}[data-hcv-effort-ultra] > span { color: #924ff7; }
      ${active} :is(${regularPill}, ${effort})${highlightedControl},
      ${active} ${regularPill}:not(:disabled):has(+ ${effortButton}${highlightedControl}),
      ${active} ${regularPill}${highlightedControl} + ${effortButton}:not(:disabled) {
        background-color: var(--chrome-action-hover) !important;
      }
      ${active} :is(${regularPill}, ${effort}):focus-visible {
        outline: 2px solid var(--hcv-focus);
        outline-offset: -2px;
      }
      ${active} ${regularPill} > svg, ${active} ${effort} > svg { display: none; }
      ${active} ${speedOption} > [role="switch"] { position: relative; width: 16px; height: 16px; border: 0; box-shadow: none; background: transparent !important; }
      ${active} ${speedOption} > [role="switch"] > * { display: none; }
      ${active} ${speedOption} > [role="switch"][aria-checked="true"]::after { content: ''; position: absolute; inset: 0; background: currentColor; mask: ${codexMask('check')} center / contain no-repeat; }
      ${active} ${modelOptions} ${standardSpeed}:not([aria-disabled="true"]):is(:hover, :focus-visible) { background: var(--hcv-dropdown-hover); }
      ${active} ${standardSpeed}[aria-checked="true"]::after { content: ''; margin-inline-start: auto; inline-size: 16px; block-size: 16px; background: currentColor; mask: ${codexMask('check')} center / contain no-repeat; }
    }
    @media (forced-colors: active) {
      ${active} ${modelOptions} ${speedOption} { grid-template-columns: minmax(0, 1fr) auto; }
      ${active} ${pill}[data-hcv-model-speed]::before { background: ButtonText; forced-color-adjust: none; }
      ${active} ${standardSpeed}:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
      ${active} ${standardSpeed}[aria-checked="true"]::after { content: '✓'; margin-inline-start: auto; }
    }
  `)
  ctx.onDispose(() => {
    disposed = true
    theme.disconnect()
    document.removeEventListener('click', activate, true)
    document.removeEventListener('keydown', activate, true)
    for (const off of subscriptions) off()
    unsubscribeCatalog?.()
    stop()
  })
  refreshTheme()
  if (frame) {
    cancelAnimationFrame(frame)
    sync()
  }
}
