import { host } from '@hermes/plugin-sdk'
import { sessionAncestors } from './sidebar-session-state.js'
import { mountCSS } from './style-scope.js'

const square = '[data-slot="profile-rail"] button[aria-pressed]'
const item = '[role="menuitemradio"]'
const sidebar = '[data-tour="sessions-sidebar"] > [data-slot="sidebar-content"]'
const skeleton = '[data-slot="skeleton"]'
const blank = '.grid:has(.codicon-root-folder)'
const pending = 'data-hcv-profile-loading'

// ProfileSquare and the two compact pickers carry the canonical name. A
// translated label, initials, or a duplicate display name is not an identity.
function localProfile(control) {
  if (host.state.connectionId.get() !== 'local' || control.matches(':disabled, [aria-disabled="true"]')) return
  const radio = control.matches(item)
  for (const { memoizedProps: props } of sessionAncestors(control)) {
    if (!props || typeof props.name !== 'string') continue
    const profileItem = radio ? typeof props.unserved === 'boolean' && props.isDefault === false
      : typeof props.active === 'boolean' && typeof props.onSelect === 'function' && typeof props.onRecolor === 'function'
    if (!profileItem || props.remoteHost || props.connectionId && props.connectionId !== 'local') continue
    if (props.name !== 'default' && /^[\w-]+$/.test(props.name)) return props.name
  }
}

// A stopped local profile is still listed in Desktop. Selecting it clears
// the draft BEFORE the gateway rejects the ticket. A completed check with
// no stop marker keeps the native pick. On I/O failure or timeout, keep
// the current chat. Hermes returns ENOENT/ENOTDIR for an absent marker.
async function isParked(desktop, profile) {
  const absent = code => code === 'ENOENT' || code === 'ENOTDIR'
  try {
    const [info, connection] = await Promise.all([desktop.getVersion(), desktop.getConnectionConfig(profile)])
    if (!connection?.mode) return null
    if (connection.mode !== 'local') return false
    if (!info?.hermesHome) return null
    const path = info.hermesHome.replace(/[\\/]+$/, '') + '/profiles/' + profile + '/gateway.parked'
    const file = await desktop.readFileText(path)
    if (file?.ok === false) return absent(file.error) ? false : null
    if (typeof file?.text !== 'string' || typeof file.path !== 'string') return null
    const key = value => info.platform === 'win32' ? value.replaceAll('\\', '/').toLowerCase() : value
    return key(file.path) === key(path)
  } catch (error) {
    return absent(error?.code) ? false : null
  }
}

function guardParkedProfiles(ctx, active) {
  let generation = 0, replay = null, pressed = null
  const cancel = () => { generation++; pressed = null }
  const selection = event => {
    const control = event.target.closest?.(square + ', ' + item)
    if (!control || !document.documentElement.matches(active)) return
    const profile = localProfile(control)
    const desktop = window.hermesDesktop
    if (profile && desktop?.readFileText && desktop.getConnectionConfig && desktop.getVersion) {
      return { control, profile, desktop }
    }
  }
  // Start the local check under the press. In the common case the original
  // click reaches Hermes unchanged, with no round trip after pointer-up.
  ctx.addEventListener(document, 'pointerdown', event => {
    cancel()
    if (event.button !== 0) return
    const pick = selection(event)
    if (!pick) return
    pressed = pick
    pick.read = isParked(pick.desktop, pick.profile).then(value => (pick.parked = value))
  }, true)
  ctx.addEventListener(document, 'click', event => {
    if (event.target === replay || event.defaultPrevented) return
    const pick = selection(event)
    const probe = pressed
    cancel()
    if (!pick) return
    const { control, profile, desktop } = pick
    const ticket = generation
    const match = probe?.control === control && probe.profile === profile
    if (match && probe.parked === false) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const previous = host.state.profile.get()
    const read = match ? probe.read : isParked(desktop, profile)
    let timeout
    const fallback = new Promise(resolve => { timeout = setTimeout(() => resolve(null), 500) })
    void Promise.race([read, fallback]).then(parked => {
      clearTimeout(timeout)
      if (ticket !== generation || !control.isConnected || previous !== host.state.profile.get() ||
          !document.documentElement.matches(active) || localProfile(control) !== profile) return
      const ru = document.documentElement.lang.startsWith('ru')
      if (parked === null) {
        host.notify({ id: 'hcv-profile-check', kind: 'info',
          title: ru ? 'Не удалось проверить агента «' + profile + '»' : 'Could not check agent “' + profile + '”',
          message: ru ? 'Текущий чат остался открыт. Выберите агента ещё раз.'
            : 'Your current chat is still open. Select the agent again to retry.' })
        return
      }
      if (parked) {
        host.notify({ id: 'hcv-profile-check', kind: 'info',
          title: ru ? 'Агент «' + profile + '» остановлен' : 'Agent “' + profile + '” is stopped',
          message: ru ? 'Сначала запустите шлюз этого профиля. Текущий чат остался открыт.'
            : 'Start the gateway for this profile first. Your current chat is still open.' })
        return
      }
      // Preserve Hermes's native selection, long-press suppression and focus.
      replay = control
      try { control.click() } finally { replay = null }
    })
  }, true)
  ctx.addEventListener(document, 'pointercancel', cancel, true)
  ctx.addEventListener(document, 'keydown', cancel, true)
  ctx.onDispose(cancel)
  return cancel
}

// On a fresh profile Hermes re-reads both the project tree and the session
// list. The intermediate blank state is not a second empty workspace. Paint
// one row stack until those reads settle. Never delay actual data or retry.
function stabilizeList() {
  const panel = document.querySelector(sidebar)
  if (!panel) return
  // Hermes publishes the new profile before React replaces the outgoing
  // projects. An existing row is not evidence that the new list is ready.
  const title = '[data-sessions-mode] [data-slot="row-button"] .hover-marquee'
  // Two profiles can share a project directory. React keeps that folder
  // mounted when it has already replaced all of the session buttons.
  const previous = [...panel.querySelectorAll(title)]
  const folder = panel.querySelector('[data-sessions-mode] [data-sessions-project]')
  let quiet, frame, waitingForRefresh = false, refreshed = false, stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    observer.disconnect()
    clearTimeout(quiet)
    clearTimeout(limit)
    cancelAnimationFrame(frame)
    panel.removeAttribute(pending)
  }
  const check = () => {
    frame = 0
    clearTimeout(quiet)
    if (!panel.isConnected) return stop()
    if (panel.querySelector('[data-sessions-mode] .codicon-error')) return stop()
    // Skeletons also carry [data-row-actions], but have no chat title.
    if (panel.querySelector(title)) {
      if (previous.some(row => panel.contains(row))) return
      return stop()
    }
    if (folder && panel.contains(folder)) return
    if (panel.querySelector('[data-sessions-mode] ' + skeleton)) {
      if (waitingForRefresh) refreshed = true
    } else if (panel.querySelector(':scope > ' + blank)) {
      // Only an empty list triggers Hermes's second loading pass. Drop
      // the placeholder on that pass's completion or after one grace period.
      waitingForRefresh = true
      if (refreshed) return stop()
      quiet = setTimeout(stop, 800)
    } else {
      stop()
    }
  }
  const observer = new MutationObserver(() => {
    clearTimeout(quiet)
    if (!frame) frame = requestAnimationFrame(check)
  })
  const limit = setTimeout(stop, 1800)
  panel.setAttribute(pending, '')
  observer.observe(panel, { childList: true, subtree: true })
  frame = requestAnimationFrame(check)
  return stop
}

export function registerProfileSwitch(ctx, active) {
  const root = document.documentElement
  const markProfile = () => {
    const profile = host.state.profile.get()
    root.toggleAttribute('data-hcv-agent-profile', Boolean(profile && profile !== 'default'))
  }
  markProfile()
  const cancelPick = guardParkedProfiles(ctx, active)
  let stop
  const change = () => {
    cancelPick()
    markProfile()
    stop?.()
    if (root.matches(active)) stop = stabilizeList()
  }
  const unbind = [host.state.profile, host.state.connectionId].map(value => value.listen(change))
  ctx.onDispose(() => {
    unbind.forEach(fn => fn())
    stop?.()
    root.removeAttribute('data-hcv-agent-profile')
  })
  const waiting = `${active} ${sidebar}[${pending}]`
  mountCSS(ctx, 'data-hcv-profile-styles', `
    ${active} :is([data-slot="skeleton"], [data-slot="count-skeleton"]) { border-radius: 9999px; }
    /* A visibility transition on any child can outlive the old list.
       Preserve layout for the virtual list but hide every row at once. */
    ${waiting} > :is([data-sessions-mode], ${blank}, [data-hcv-cron-sidebar]),
    ${waiting} > :is([data-sessions-mode], [data-hcv-cron-sidebar], ${blank}) * {
      visibility: hidden !important;
      transition: none !important;
    }
    ${waiting} > [data-slot="sidebar-group"]:has([data-slot="sidebar-menu"])::after {
      content: '';
      position: absolute;
      inset-inline-start: 8px;
      inset-block-start: calc(100% + 15px);
      inline-size: min(66%, 140px);
      block-size: 11px;
      border-radius: 9999px;
      color: var(--hcv-hover);
      background: currentColor;
      box-shadow: 0 29px, 0 58px, 0 87px, 0 116px;
      pointer-events: none;
    }
  `)
}
