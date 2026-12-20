import { mountCSS, mountStyle } from './style-scope.js'
import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
  atom, host, TITLEBAR_AREAS, useI18n, useTheme, useValue,
} from '@hermes/plugin-sdk'
import { codexIconStyle, codexIconRules, codexMask, codexReference as codex } from './codex-reference.js'
import { attachProjects, projectSidebarStyles } from './sidebar-projects.js'
import { createProjectRows, NativeProjectRows } from './sidebar-more.js'
import { attachChatPreview, chatPreviewStyles, registerChatPreviewMarker } from './sidebar-chat-preview.js'
import { createRecentRows, NativeRecentRows, projectGroupingAction } from './sidebar-recents.js'
import { attachSidebarCron, sidebarCronNativeStyles, sidebarCronStyles } from './sidebar-cron.js'
import { movedElementMatches } from './dom-changes.js'
import { readFocusedSession } from './sidebar-session-state.js'
import { composerForSurface, composerRichInput } from './composer-native.js'
import { sidebarHeaderEvent } from './activity-center.js'

function icon(name) {
  return h('span', { 'aria-hidden': true, 'data-hcv-icon': name, style: codexIconStyle(name) })
}

const sideSelector = '[data-tour="sessions-sidebar"]'
const filterButton = 'button:has(> .codicon-list-filter)'
const filterSelector = `${sideSelector} ${filterButton}`
const flatSelector = '[data-sessions-mode="flat"]:has(button > .codicon-list-filter)'
const newChatSelector = `${sideSelector} button:has(> [data-tour="sidebar-nav-new-session"])`
const selectedTerminal = '[data-tree-tab="terminal"][aria-selected="true"]'
export const toolbarOffsetEvent = 'hcv:toolbar-offset'
export const viewProjectActions = atom([])

// These are Hermes's own titlebar buttons. Use the same selectors for the
// menu and the compact toolbar so a changed host control stays reachable.
const viewTools = [
  ['layout'],
  ['comment-discussion', 'view.toggleHud', 'mod+shift+h'],
  ['arrow-swap', 'view.flipPanes', 'mod+\\'],
].map(([glyph, action, shortcut]) => ({
  layout: glyph === 'layout',
  selector: `[data-titlebar-cluster] > button[data-size="icon-titlebar"]:has(.codicon-${glyph})[aria-label]`,
  shortcut: action && windowMenuShortcut(action, shortcut),
}))

const russianPlurals = new Intl.PluralRules('ru')
const sidebarCopy = {
  en: {
    searchChats: 'Search chats', notifications: 'Notifications',
    projects: 'Projects', showMore: 'Show more', showMoreError: 'Could not load project chats',
    recent: 'Recent', recentActions: 'Recent chats actions', newChat: 'New chat',
    refreshRecent: 'Refresh recent chats', findSession: 'Find a session',
    recentEmpty: 'No chats', recentLoading: 'Loading…', recentProfile: 'Open a Hermes profile',
    recentUnavailable: 'Recent chats unavailable. Reopen this list.', recentRefreshError: 'Could not refresh recent chats',
    recentOpenError: 'Could not open the chat. Reopen this list.', untitledChat: 'Untitled chat',
    projectDetails: 'Project details', renameProject: 'Rename project', working: 'Working', unread: 'Unread chats',
    projectChats: count => `${count} ${count === 1 ? 'chat' : 'chats'}`,
    noTerminals: 'No open terminals', terminalShortcut: 'Use the New terminal shortcut to start a shell.',
    terminalUnbound: 'Set a shortcut for New terminal in Keyboard shortcuts.',
  },
  ru: {
    searchChats: 'Поиск чатов', notifications: 'Уведомления',
    projects: 'Проекты', showMore: 'Показать больше', showMoreError: 'Не удалось загрузить чаты проекта',
    recent: 'Недавние', recentActions: 'Действия с недавними', newChat: 'Новый чат',
    refreshRecent: 'Обновить недавние', findSession: 'Найти сеанс',
    recentEmpty: 'Нет чатов', recentLoading: 'Загрузка…', recentProfile: 'Откройте нужный профиль Hermes',
    recentUnavailable: 'Список недоступен. Откройте его повторно.', recentRefreshError: 'Не удалось обновить недавние чаты',
    recentOpenError: 'Чат не открылся. Обновите список.', untitledChat: 'Чат без названия',
    projectDetails: 'О проекте', renameProject: 'Переименовать проект', working: 'В работе', unread: 'Есть непрочитанные чаты',
    projectChats: count => `${count} ${({ one: 'чат', few: 'чата' })[russianPlurals.select(count)] || 'чатов'}`,
    noTerminals: 'Нет открытых терминалов', terminalShortcut: 'Запустите оболочку сочетанием «Новый терминал».',
    terminalUnbound: 'Задайте сочетание «Новый терминал» в настройках клавиатуры.',
  },
}

function visibleControl(selector, root = document) {
  return [...root.querySelectorAll(selector)].find((control) =>
    !control.disabled && !control.closest('[inert], [hidden]') &&
    control.getClientRects().length && getComputedStyle(control).visibility === 'visible',
  )
}

function newChat() {
  const native = visibleControl(newChatSelector)
  if (native) native.click()
  else host.newChat()
}

function openGrouping() {
  const trigger = visibleControl(filterSelector)
  if (!trigger) return
  trigger.focus({ preventScroll: true })
  // Radix handles Enter/pointerdown on its trigger, rather than click.
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

function edit(command) {
  const focused = readFocusedSession({ state: host.state })
  const form = focused && composerForSurface(focused.surface)
  const input = form && visibleControl(composerRichInput, form)
  if (!input) return
  input.focus()
  if (command === 'selectAll') document.execCommand(command)
  else input.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: command === 'redo', bubbles: true, cancelable: true,
  }))
}

function WindowMenus({ menus, label }) {
  const [current, setCurrent] = useState(null)
  const openMenu = useRef(null)
  const triggers = useRef(new Map())
  const menuOpen = current !== null

  useLayoutEffect(() => {
    const root = document.documentElement
    root.setAttribute('data-hcv-view-menu', '')
    return () => root.removeAttribute('data-hcv-view-menu')
  }, [])

  useLayoutEffect(() => {
    if (!menuOpen) return
    const root = document.documentElement
    root.setAttribute('data-hcv-window-menu-open', '')
    return () => root.removeAttribute('data-hcv-window-menu-open')
  }, [menuOpen])

  function show(id) {
    openMenu.current = id
    setCurrent(id)
  }

  useEffect(() => {
    const wide = window.matchMedia('(forced-colors: none) and (min-width: 800px) and (min-height: 480px)')
    const dismiss = () => show(null)
    wide.addEventListener('change', dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      wide.removeEventListener('change', dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [])

  function move(event, index) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const offset = event.key === 'ArrowLeft' ? -1 : 1
    const [id] = menus[(index + offset + menus.length) % menus.length]
    if (openMenu.current) show(id)
    else triggers.current.get(id)?.focus()
  }

  return h('nav', { 'aria-label': label, 'data-hcv-window-menu': '' }, menus.map(([id, label, items], index) => {
    const open = current === id
    const change = (next) => {
      if (next || openMenu.current === id) show(next ? id : null)
    }
    return h(DropdownMenu, { key: id, modal: false, open, onOpenChange: change },
      h(DropdownMenuTrigger, { asChild: true }, h('button', {
        type: 'button',
        ref: node => { if (node) triggers.current.set(id, node); else triggers.current.delete(id) },
        'data-hcv-menu-button': id,
        onPointerEnter: (event) => {
          if (event.pointerType === 'mouse' && !event.buttons && openMenu.current && openMenu.current !== id) show(id)
        },
        onKeyDown: (event) => move(event, index),
        onClick: (event) => {
          if (event.detail === 0) change(!open)
        },
      }, label)),
      open && h(DropdownMenuContent, {
        align: 'start',
        sideOffset: 0,
        collisionPadding: 6,
        'data-hcv-window-menu-content': id,
        onKeyDown: (event) => move(event, index),
        onCloseAutoFocus: (event) => {
          if (openMenu.current) event.preventDefault()
        },
        onInteractOutside: (event) => {
          if (event.target.closest?.('[data-hcv-menu-button]')) event.preventDefault()
        },
      }, id === 'view' ? h(ViewMenuItems, { items }) : menuRows(items)),
    )
  }))
}

function menuRows(items) {
  return items.map(([title, run, disabled, shortcut, options], position) => title === null
    ? h(DropdownMenuSeparator, { key: position })
    : h(DropdownMenuItem, {
      key: title,
      textValue: title,
      ...options,
      disabled: typeof disabled === 'function' ? disabled() : disabled,
      onSelect: () => setTimeout(run, 0),
    },
    options?.['aria-checked'] && icon('check'),
    h('span', { 'data-hcv-window-menu-label': '' }, title),
    shortcut && h('span', { 'data-hcv-window-menu-shortcut': '', 'aria-hidden': true }, shortcut()),
    ))
}

const rightToolbar = '[data-titlebar-cluster="right"]'
const paneButton = '[data-tour="right-pane-toggle"]'
const summaryButton = '[data-hcv-context-toggle]'

// Only the open popup needs project commands. Subscribing WindowChrome would
// also rerender its recent chats and project rows on every command refresh.
function ViewMenuItems({ items }) {
  const actions = useValue(viewProjectActions)
  const [, refresh] = useState(0)
  useLayoutEffect(() => {
    const toolbar = document.querySelector(rightToolbar)
    if (!toolbar) return
    // Resizing or using a shortcut can replace these buttons while View is
    // open. Observe only the toolbar's direct children and the two switches.
    const observer = new MutationObserver(() => refresh(value => value + 1))
    observer.observe(toolbar, { childList: true })
    for (const control of toolbar.querySelectorAll(`${paneButton}, ${summaryButton}, [data-hcv-right-mirror]`)) {
      observer.observe(control, { attributeFilter: ['aria-expanded', 'aria-label', 'data-hcv-right-open'] })
    }
    return () => observer.disconnect()
  })
  return menuRows(items(actions))
}

function windowMenuShortcut(action, fallback) {
  return () => keybindLabel(action, fallback, '+')
}

// The menu releases focus before the deferred command runs. Hermes can
// replace a native control in that interval.
function viewCommands(text, titlebar, actions) {
  const rows = []
  for (const { selector, shortcut, layout } of viewTools) {
    const button = document.querySelector(selector)
    if (!button) continue
    // Hermes also exposes reset via Ctrl/Command-click on the layout editor.
    // Radix's later select event no longer carries the pointer modifiers.
    let reset
    const options = layout ? {
      title: titlebar?.layoutEditorTitle?.(/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'),
      onClickCapture: ({ ctrlKey, metaKey }) => {
        if (ctrlKey || metaKey) reset = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey, metaKey })
      },
    } : undefined
    const select = () => {
      const current = button.isConnected && button.matches(selector) ? button : document.querySelector(selector)
      if (!current || current.disabled) return
      if (reset) current.dispatchEvent(reset)
      else current.click()
    }
    rows.push([button.getAttribute('aria-label'), select, button.disabled, shortcut, options])
  }
  const findRight = () => visibleControl(paneButton, document.querySelector(rightToolbar) || document)
  const right = findRight()
  const mirror = right?.closest('[data-hcv-right-mirror]')
  const rightOpen = mirror ? mirror.hasAttribute('data-hcv-right-open') :
    Boolean(titlebar?.hideRightSidebar && right?.getAttribute('aria-label')?.startsWith(titlebar.hideRightSidebar))
  const summary = document.querySelector(summaryButton)
  if (rows.length) rows.push([null])
  const check = value => ({ role: 'menuitemcheckbox', 'aria-checked': value })
  rows.push([text.right, () => findRight()?.click(), !right, windowMenuShortcut('view.toggleRightSidebar', 'mod+j'), check(rightOpen)],
    [text.summary, () => document.querySelector(summaryButton)?.click(), !summary, null, check(summary?.getAttribute('aria-expanded') === 'true')])
  if (actions.length) {
    rows.push([null])
    for (const action of actions) rows.push([action.label, action.run, false, null, { key: 'project:' + action.id, title: action.label }])
  }
  return rows
}

function WindowChrome({ themeName, recentRows, projectRows, sessionTabs }) {
  const selected = useTheme().themeName === themeName
  const { locale, t } = useI18n()
  const [historyState, setHistoryState] = useState({ back: false, forward: false })
  const [singleTab, setSingleTab] = useState(null)
  useEffect(() => sessionTabs?.single.subscribe(setSingleTab), [sessionTabs])

  useEffect(() => {
    if (!selected || !window.navigation) return
    const update = () => {
      const { canGoBack: back, canGoForward: forward } = window.navigation
      setHistoryState(previous => previous.back === back && previous.forward === forward ? previous : { back, forward })
    }
    update()
    window.navigation.addEventListener('currententrychange', update)
    return () => window.navigation.removeEventListener('currententrychange', update)
  }, [selected])

  if (!selected) return null
  const ru = locale?.toLowerCase().startsWith('ru')
  const text = ru ? {
    menu: 'Меню окна', file: 'Файл', newChat: 'Новый чат', projectFiles: 'Файлы проекта', settings: 'Настройки',
    edit: 'Правка', undo: 'Отменить ввод', redo: 'Повторить ввод', selectAll: 'Выделить текст ввода',
    view: 'Вид', sessions: 'Сеансы', bots: 'Боты', grouping: 'Группировка проектов и чатов', right: 'Правая панель',
    summary: 'Сводка', singleTab: singleTab ? 'Скрыть одну вкладку' : 'Показать одну вкладку',
    help: 'Справка', about: 'О программе', back: 'Назад', forward: 'Вперёд',
  } : {
    menu: 'Window menu', file: 'File', newChat: 'New chat', projectFiles: 'Project files', settings: 'Settings',
    edit: 'Edit', undo: 'Undo typing', redo: 'Redo typing', selectAll: 'Select input text',
    view: 'View', sessions: 'Sessions', bots: 'Bots', grouping: 'Group projects and chats', right: 'Right sidebar',
    summary: 'Summary', singleTab: singleTab ? 'Hide single tab' : 'Show single tab',
    help: 'Help', about: 'About', back: 'Back', forward: 'Forward',
  }
  const menus = [
    ['file', text.file, [
      [text.newChat, newChat, false, windowMenuShortcut('session.new', 'mod+n')],
      [text.projectFiles, () => host.revealPane('files')],
      [null],
      [text.settings, () => host.navigate('/settings'), false, windowMenuShortcut('nav.settings', 'mod+,')],
    ]],
    ['edit', text.edit, [
      [text.undo, () => edit('undo')],
      [text.redo, () => edit('redo')],
      [null],
      [text.selectAll, () => edit('selectAll')],
    ]],
    ['view', text.view, projectActions => [[text.sessions, () => host.revealPane('sessions')], [text.bots, () => host.revealPane('hermes-bots:pane')], [null],
      [text.grouping, openGrouping, () => !visibleControl(filterSelector)],
      ...(singleTab === null ? [] : [[text.singleTab, sessionTabs.toggleSingle]]),
      [null], ...viewCommands(text, t?.titlebar, projectActions)]],
    ['help', text.help, [[text.about, () => host.navigate('/settings?tab=about')]]],
  ]
  return h(Fragment, null,
    h('div', { 'data-hcv-history': '' },
      h('button', { type: 'button', 'aria-label': text.back, title: text.back, disabled: !historyState.back, onClick: () => history.back() }, icon('back')),
      h('button', { type: 'button', 'aria-label': text.forward, title: text.forward, disabled: !historyState.forward, onClick: () => history.forward() }, icon('forward')),
    ),
    h(WindowMenus, { menus, label: text.menu }),
    h(NativeRecentRows, { rows: recentRows }),
    h(NativeProjectRows, { rows: projectRows }),
  )
}

function element(tag, attrs = {}, text) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  if (text) node.textContent = text
  return node
}

function appendIcon(node, name) {
  const glyph = element('span', { 'aria-hidden': 'true', 'data-hcv-icon': name })
  Object.assign(glyph.style, codexIconStyle(name))
  node.append(glyph)
}

function sidebarButton(label, symbol, onClick) {
  const button = element('button', { type: 'button', 'aria-label': label, title: label })
  appendIcon(button, symbol)
  if (onClick) button.addEventListener('click', onClick)
  return button
}

function recentsControl(groupId, rows, t) {
  const area = element('div', { 'data-hcv-recents': '' })
  const id = `hcv-recents-${groupId}`
  const body = element('div', { id, 'data-hcv-recents-body': '' })
  const list = element('div', { 'data-hcv-recents-list': '' })
  const fallback = element('div', { 'data-hcv-recents-fallback': '', hidden: '' })
  body.append(list, fallback)
  body.inert = true
  const button = element('button', { type: 'button', 'aria-expanded': 'false', 'aria-controls': id })
  const label = document.createTextNode('')
  button.dataset.hcvRecentsToggle = ''
  button.append(label)
  appendIcon(button, 'sidebarDisclosure')
  const header = element('div', { 'data-hcv-recents-header': '' })
  const actions = element('div', { 'data-hcv-recents-actions': '' })
  const popup = element('div', { popover: 'auto', 'data-hcv-recents-menu': '' })
  const more = sidebarButton(t('recentActions'), 'more', () => {
    const rect = more.getBoundingClientRect()
    popup.style.left = `${Math.max(8, Math.min(window.innerWidth - 218, rect.left))}px`
    popup.style.top = `${Math.max(8, rect.bottom + 84 < window.innerHeight ? rect.bottom + 4 : rect.top - 84)}px`
  })
  more.popoverTargetElement = popup
  more.setAttribute('aria-expanded', 'false')
  popup.addEventListener('toggle', (event) => more.setAttribute('aria-expanded', String(event.newState === 'open')))
  const add = sidebarButton(t('newChat'), 'newChat', newChat)
  const refresh = element('button', { type: 'button', autofocus: '' })
  const all = element('button', { type: 'button' })
  function localize() {
    label.data = t('recent')
    more.title = t('recentActions')
    more.setAttribute('aria-label', more.title)
    add.title = t('newChat')
    add.setAttribute('aria-label', add.title)
    refresh.textContent = t('refreshRecent')
    all.textContent = t('findSession')
  }
  const dismiss = () => { if (popup.matches(':popover-open')) popup.hidePopover() }
  refresh.addEventListener('click', () => {
    dismiss()
    const source = rows.get()
    if (source?.container === list && source.refresh) {
      void Promise.resolve().then(source.refresh).catch(error =>
        host.notifyError(error, t('recentRefreshError')))
    } else void show()
  })
  all.addEventListener('click', () => { dismiss(); host.navigate('/command-center?section=sessions') })
  popup.append(refresh, all)
  actions.append(more, add)
  header.append(button, actions)
  let generation = 0
  let nativeUpdates
  let nativeCommitTree
  let nativeHidden = null, visibilityPaused, visibilityObserver, unsubscribeWindowState
  const nativeCommitEvent = 'hermes:sidebar-sessions-commit'
  const pauseAttribute = 'data-renderer-animations-paused'
  const windowHidden = () => document.hidden || (nativeHidden === null
    ? document.documentElement.hasAttribute(pauseAttribute) : nativeHidden)
  const update = () => rows.update(area.parentElement, list, t('recentEmpty'))
  const stopNativeUpdates = () => {
    if (nativeUpdates !== undefined) clearTimeout(nativeUpdates)
    nativeUpdates = undefined
  }
  function onNativeCommit(event) {
    if (event.target === nativeCommitTree && event.currentTarget === area.parentElement &&
        nativeCommitTree.dataset.sessionsMode === 'projects') syncNativeRows()
  }
  function unwatchNativeCommits() {
    nativeCommitTree?.removeEventListener(nativeCommitEvent, onNativeCommit)
    nativeCommitTree = undefined
  }
  function watchNativeCommits() {
    const tree = area.parentElement
    if (tree === nativeCommitTree) return
    unwatchNativeCommits()
    if (!tree?.matches('[data-sessions-mode="projects"][data-sessions-list-commit="1"]')) return
    nativeCommitTree = tree
    tree.addEventListener(nativeCommitEvent, onNativeCommit)
  }
  function syncWindowVisibility() {
    if (!visibilityObserver) return
    const paused = windowHidden()
    if (paused === visibilityPaused) return
    visibilityPaused = paused
    if (paused) stopNativeUpdates()
    else if (area.hasAttribute('data-hcv-recents-open')) syncNativeRows()
  }
  function watchWindowVisibility() {
    if (visibilityObserver) return
    visibilityPaused = windowHidden()
    document.addEventListener('visibilitychange', syncWindowVisibility)
    visibilityObserver = new MutationObserver(syncWindowVisibility)
    visibilityObserver.observe(document.documentElement, { attributes: true, attributeFilter: [pauseAttribute] })
    unsubscribeWindowState = window.hermesDesktop?.onWindowStateChanged?.(state => {
      if (typeof state?.isMinimized !== 'boolean' && typeof state?.isVisible !== 'boolean') return
      nativeHidden = state.isMinimized === true || state.isVisible === false
      syncWindowVisibility()
    })
  }
  function unwatchWindowVisibility() {
    document.removeEventListener('visibilitychange', syncWindowVisibility)
    visibilityObserver?.disconnect()
    visibilityObserver = undefined
    unsubscribeWindowState?.()
    unsubscribeWindowState = undefined
    nativeHidden = null
    visibilityPaused = undefined
  }
  function scheduleNativeUpdates() {
    // Older windows can commit new list props without a signal or DOM changes.
    if (!nativeCommitTree && !windowHidden()) nativeUpdates = setTimeout(syncNativeRows, 400)
  }
  function syncNativeRows() {
    stopNativeUpdates()
    if (windowHidden() || !area.isConnected || body.inert) return
    if (update()) {
      if (list.hidden) {
        ++generation
        list.hidden = false
        fallback.hidden = true
        fallback.removeAttribute('aria-busy')
      }
      scheduleNativeUpdates()
    } else if (!list.hidden) void show()
  }
  const close = () => {
    ++generation
    stopNativeUpdates()
    unwatchNativeCommits()
    unwatchWindowVisibility()
    area.removeAttribute('data-hcv-recents-open')
    body.inert = true
    fallback.removeAttribute('aria-busy')
    button.setAttribute('aria-expanded', 'false')
    dismiss()
  }
  const reset = () => {
    close()
    rows.clear(list)
  }
  async function show() {
    if (!area.isConnected) return
    const request = ++generation
    stopNativeUpdates()
    watchNativeCommits()
    watchWindowVisibility()
    area.setAttribute('data-hcv-recents-open', '')
    body.inert = false
    button.setAttribute('aria-expanded', 'true')
    if (update()) {
      list.hidden = false
      fallback.hidden = true
      scheduleNativeUpdates()
      return
    }
    rows.clear(list)
    list.hidden = true
    fallback.hidden = false
    fallback.textContent = t('recentLoading')
    fallback.setAttribute('aria-busy', 'true')
    const profile = host.state.profile.get()
    const connection = host.state.connectionId.get()
    const current = () => request === generation && fallback.isConnected && host.state.profile.get() === profile && host.state.connectionId.get() === connection
    try {
      if (!profile || !connection) {
        fallback.textContent = t('recentProfile')
        return
      }
      const query = new URLSearchParams({ recents_profile: profile, recents_limit: '12', recents_exclude: 'cron,tool', cron_limit: '1', messaging_limit: '1' })
      const result = await window.hermesDesktop.api({ connectionId: connection, path: `/api/profiles/sessions/sidebar?${query}`, timeoutMs: 8000 })
      if (!current()) return
      fallback.textContent = ''
      for (const session of (result.recents?.sessions ?? []).filter(session => session.id && !session.pinned).slice(0, 12)) {
        const title = session.title?.trim() || t('untitledChat')
        const row = element('button', { type: 'button', title })
        const label = element('span', { class: 'hover-marquee' })
        label.append(element('span', { class: 'hover-marquee-inner' }, title))
        row.append(label)
        const seconds = Number(session.last_active || session.started_at)
        const date = new Date(seconds * 1000)
        row.dataset.hcvPreviewSession = session.id
        if (seconds > 0 && Number.isFinite(date.getTime())) row.dataset.hcvPreviewTime = date.toISOString()
        row.addEventListener('click', async () => {
          if (!current()) return
          try {
            await host.openSession(session.id)
          } catch {
            if (current()) fallback.textContent = t('recentOpenError')
          }
        })
        fallback.append(row)
      }
      if (!fallback.childElementCount) fallback.textContent = t('recentEmpty')
    } catch {
      if (current()) fallback.textContent = t('recentUnavailable')
    } finally {
      if (current()) fallback.removeAttribute('aria-busy')
    }
  }
  button.addEventListener('click', () => {
    if (area.hasAttribute('data-hcv-recents-open')) close()
    else void show()
  })
  area.append(header, body, popup)
  return {
    area,
    localize,
    reset,
    show,
    remove() {
      reset()
      area.remove()
    },
  }
}

function sidebarMenuBehavior(content) {
  const triggerSelector = '[data-sessions-mode] :is([class~="group/workspace"], .row-hover) [data-row-actions] button[aria-haspopup="menu"][aria-expanded="true"][aria-controls]'
  let open
  let returnFocus
  const placement = new MutationObserver(alignMenu)

  function alignMenu() {
    if (!open?.menu.isConnected) return
    const { menu, trigger, wrapper } = open
    const rect = trigger.getBoundingClientRect()
    const base = wrapper.getBoundingClientRect()
    const width = menu.offsetWidth
    const center = rect.left + rect.width / 2
    const left = Math.max(8, Math.min(window.innerWidth - width - 8,
      center < window.innerWidth / 2 ? rect.left : rect.right - width))
    const origin = Math.max(0, Math.min(width, center - left))
    menu.style.setProperty('--hcv-sidebar-menu-shift', `${left - base.left}px`)
    menu.style.setProperty('--hcv-sidebar-menu-origin', `${origin}px ${menu.dataset.side === 'top' ? 'bottom' : 'top'}`)
  }

  function clear() {
    placement.disconnect()
    open?.menu.removeAttribute('data-hcv-sidebar-menu')
    open?.menu.style.removeProperty('--hcv-sidebar-menu-shift')
    open?.menu.style.removeProperty('--hcv-sidebar-menu-origin')
    open = undefined
  }

  function handleEscape(event) {
    // Hermes suppresses its own focus return so selecting Appearance can
    // open a second popover. Restore only when Escape dismissed the menu.
    if (event.key === 'Escape' && open?.menu.contains(event.target)) returnFocus = open
  }

  document.addEventListener('keydown', handleEscape, true)
  return {
    sync() {
      if (returnFocus && !returnFocus.menu.isConnected) {
        const { trigger } = returnFocus
        returnFocus = undefined
        if (trigger.isConnected && document.activeElement === document.body) trigger.focus({ preventScroll: true })
      }
      const trigger = content.querySelector(triggerSelector)
      const menu = trigger && document.getElementById(trigger.getAttribute('aria-controls'))
      const wrapper = menu?.closest('[data-radix-popper-content-wrapper]')
      if (!wrapper || !menu.matches('[data-slot="dropdown-menu-content"][data-state="open"]')) {
        if (open && !open.menu.isConnected) clear()
        return
      }
      if (open?.menu !== menu || open.wrapper !== wrapper) {
        clear()
        open = { menu, trigger, wrapper }
        // Radix repositions its end-aligned wrapper after the menu width changes.
        placement.observe(wrapper, { attributes: true, attributeFilter: ['style'] })
        menu.setAttribute('data-hcv-sidebar-menu', '')
      }
      alignMenu()
    },
    dispose() {
      document.removeEventListener('keydown', handleEscape, true)
      returnFocus = undefined
      clear()
    },
  }
}

export function keybindLabel(action, fallback, separator) {
  let binding
  try {
    binding = JSON.parse(localStorage.getItem('hermes.desktop.keybinds'))?.[action]
  } catch {
    // Match the native keybind store's default for unreadable settings.
  }
  const combo = Array.isArray(binding) ? binding.find(value => typeof value === 'string') : fallback
  const mac = /Mac/.test(navigator.platform)
  const labels = { ctrl: 'Ctrl', mod: mac ? '⌘' : 'Ctrl', meta: mac ? '⌘' : 'Win', alt: 'Alt', shift: 'Shift' }
  return combo?.split('+').map(key => labels[key] || key.toUpperCase()).join(separator)
}

function newTerminalShortcut() {
  return keybindLabel('view.newTerminal', 'ctrl+shift+`', ' + ')
}

function attachSidebarHeader(group, t) {
  const bar = element('header', { 'data-hcv-sidebar-bar': '' })
  const search = sidebarButton(t('searchChats'), 'search')
  const bell = sidebarButton(t('notifications'), 'bell', () => host.navigate('/settings?tab=notifications'))
  search.dataset.hcvSearchToggle = ''
  bell.dataset.hcvNotifications = ''
  search.setAttribute('aria-expanded', 'false')
  bar.append(element('span', { 'data-hcv-brand': '' }, 'Hermes'), bell, search)
  group.setAttribute('data-hcv-sidebar-shell', '')
  let terminalEmpty
  function syncTerminal() {
    const activeTerminal = Boolean(group.querySelector(`:scope > [data-panel-header] ${selectedTerminal}`))
    const persistent = document.querySelector('[data-persistent-terminal]')
    persistent?.toggleAttribute('data-hcv-sidebar-terminal', activeTerminal)
    document.querySelector('[data-pane-host="terminal"]')?.toggleAttribute('data-hcv-sidebar-terminal', activeTerminal)
    const surface = activeTerminal && persistent && !persistent.querySelector(':scope > [data-terminal]') ? persistent : null
    if (!surface) {
      terminalEmpty?.remove()
      return
    }
    if (!terminalEmpty) {
      terminalEmpty = element('div', { 'data-hcv-terminal-empty': '' })
      terminalEmpty.append(element('p'), element('p'), element('kbd'))
    }
    const shortcut = newTerminalShortcut()
    const [title, description, keys] = terminalEmpty.children
    const copy = [t('noTerminals'), t(shortcut ? 'terminalShortcut' : 'terminalUnbound'), shortcut || '']
    for (const [index, node] of [title, description, keys].entries()) {
      if (node.textContent !== copy[index]) node.textContent = copy[index]
    }
    if (terminalEmpty.parentElement !== surface) surface.append(terminalEmpty)
  }
  return {
    group,
    search,
    localize() {
      search.title = t('searchChats')
      search.setAttribute('aria-label', search.title)
      bell.title = t('notifications')
      bell.setAttribute('aria-label', bell.title)
    },
    sync(content) {
      const parent = group.querySelector(':scope > [data-panel-header]') || content
      if (parent && bar.parentElement !== parent) {
        parent.prepend(bar)
        window.dispatchEvent(new Event(sidebarHeaderEvent))
      }
      if (search.hidden !== !content) search.hidden = !content
      syncTerminal()
    },
    remove() {
      bar.remove()
      window.dispatchEvent(new Event(sidebarHeaderEvent))
      terminalEmpty?.remove()
      document.querySelector('[data-persistent-terminal][data-hcv-sidebar-terminal]')?.removeAttribute('data-hcv-sidebar-terminal')
      document.querySelector('[data-pane-host="terminal"][data-hcv-sidebar-terminal]')?.removeAttribute('data-hcv-sidebar-terminal')
      group.removeAttribute('data-hcv-sidebar-shell')
    },
  }
}

function flatRecents(recentRows, t) {
  let flatHeader
  let previousFlatLabel
  const flatList = element('div', { 'data-hcv-flat-list': '' })

  function localizeFlatHeader() {
    if (!flatHeader) return
    const label = t('recent')
    flatHeader.setAttribute('data-hcv-flat-recent', label)
    flatHeader.setAttribute('aria-label', label)
  }
  function updateFlatHeader(next) {
    if (flatHeader === next) return
    if (flatHeader) {
      flatHeader.removeAttribute('data-hcv-flat-recent')
      if (previousFlatLabel === null) flatHeader.removeAttribute('aria-label')
      else flatHeader.setAttribute('aria-label', previousFlatLabel)
    }
    flatHeader = next
    if (flatHeader) {
      previousFlatLabel = flatHeader.getAttribute('aria-label')
      localizeFlatHeader()
    }
  }
  function syncFlatList(flat) {
    const nativeFlat = flat && recentRows.update(flat, flatList)
    if (nativeFlat) {
      if (flatList.nextElementSibling !== nativeFlat) nativeFlat.before(flatList)
    } else {
      recentRows.clear(flatList)
      flatList.remove()
    }
    const root = nativeFlat && flatList.firstElementChild ? flatList : flat
    updateFlatHeader(root?.querySelector(':scope > [data-slot="sidebar-group"] > :first-child:has(button > .codicon-list-filter) > button'))
  }
  return { sync: syncFlatList, localize: localizeFlatHeader }
}

function attachSidebar(content, group, recentRows, t, { search }) {
  let searchField
  let searchOpen = false
  let chooseGrouping
  let projectRequest
  const searchFieldId = `hcv-search-${group.dataset.treeGroup}`
  const toggleSearch = () => {
    if (searchOpen) closeSearch(true)
    else openSearch()
  }
  search.addEventListener('click', toggleSearch)
  const recent = recentsControl(group.dataset.treeGroup, recentRows, t)
  const sidebarMenu = sidebarMenuBehavior(content)
  const projectsLabel = document.createTextNode('')
  const projectsButton = element('button', {
    type: 'button',
    'data-hcv-show-projects': '',
    'aria-expanded': 'false',
  })
  projectsButton.append(projectsLabel)
  appendIcon(projectsButton, 'sidebarDisclosure')
  function localize() {
    recent.localize()
    projectsLabel.data = t('projects')
  }
  localize()
  projectsButton.addEventListener('click', () => {
    if (!chooseGrouping || projectRequest) return
    const recentGroup = projectsButton.parentElement?.querySelector('[data-hcv-flat-recent]')
      ?.closest('[data-slot="sidebar-group"]')
    projectRequest = {
      keepRecentOpen: Boolean(recentGroup?.querySelector(':scope > [data-slot="sidebar-group-content"]')),
      restoreFocus: document.activeElement === projectsButton,
    }
    chooseGrouping('project')
  })
  const reset = () => {
    projectRequest = undefined
    recent.reset()
  }
  const stopProfile = host.state.profile.subscribe(reset)
  const stopConnection = host.state.connectionId.subscribe(reset)
  function showSearch(open) {
    searchOpen = open && Boolean(searchField)
    searchField?.toggleAttribute('data-hcv-search-open', searchOpen)
    search.setAttribute('aria-expanded', String(searchOpen))
  }
  function openSearch() {
    showSearch(true)
    searchField?.querySelector('input')?.focus({ preventScroll: true })
  }
  function closeSearch(restoreFocus) {
    // The native clear action resets React's query and the gateway results together.
    const clear = searchField?.querySelector('button:has(.codicon-close)')
    const input = searchField?.querySelector('input')
    if (clear) clear.click()
    else if (input?.value) {
      const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
      set.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    showSearch(false)
    if (restoreFocus) search.focus({ preventScroll: true })
  }
  function clearSearchField() {
    searchField?.removeAttribute('data-hcv-search-field')
    searchField?.removeAttribute('data-hcv-search-open')
    if (searchField?.id === searchFieldId) searchField.removeAttribute('id')
    search.removeAttribute('aria-controls')
  }
  function onSearchKey(event) {
    if (!searchOpen || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    closeSearch(true)
  }
  function onSearchResult(event) {
    if (!searchOpen || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    if (!event.target.closest?.('[data-sessions-mode="search"] button[data-slot="row-button"]')) return
    // Let React finish the native click before clearing the rows it used.
    queueMicrotask(() => { if (!event.defaultPrevented) closeSearch(false) })
  }
  function onOutsidePress(event) {
    if (searchOpen && !group.contains(event.target)) closeSearch(false)
  }
  content.addEventListener('click', onSearchResult)
  group.addEventListener('keydown', onSearchKey, true)
  document.addEventListener('pointerdown', onOutsidePress, true)
  // Hermes dispatches this for its existing session-search shortcut.
  window.addEventListener('hermes:focus-session-search', openSearch, true)
  return {
    content,
    group,
    localize,
    sync(flat) {
      const input = content.querySelector(':scope > div > div > input[type="text"][placeholder]')
      const field = input?.parentElement?.parentElement
      if (field !== searchField) {
        clearSearchField()
        searchField = field
        if (field) {
          field.setAttribute('data-hcv-search-field', '')
          if (!field.id) field.id = searchFieldId
          search.setAttribute('aria-controls', field.id)
        }
        showSearch(searchOpen || input === document.activeElement || Boolean(input?.value))
      }
      search.disabled = !searchField
      const tree = content.querySelector('[data-sessions-mode="projects"]')
      if (tree && recent.area.parentElement !== tree) {
        recent.reset()
        tree.append(recent.area)
      }
      else if (!tree && recent.area.isConnected) recent.remove()
      chooseGrouping = flat && projectGroupingAction(flat.querySelector(filterButton))
      if (chooseGrouping && projectsButton.parentElement !== flat) flat.prepend(projectsButton)
      else if (!chooseGrouping) projectsButton.remove()
      const projectsToggle = tree?.querySelector('[data-hcv-projects-header] [data-hcv-section-toggle]')
      if (projectRequest && projectsToggle) {
        const { keepRecentOpen, restoreFocus } = projectRequest
        projectRequest = undefined
        if (projectsToggle.getAttribute('aria-expanded') === 'false') projectsToggle.click()
        if (keepRecentOpen) void recent.show()
        if (restoreFocus) projectsToggle.focus({ preventScroll: true })
      } else if (!tree && !flat) {
        projectRequest = undefined
      }
      sidebarMenu.sync()
    },
    remove() {
      search.removeEventListener('click', toggleSearch)
      search.setAttribute('aria-expanded', 'false')
      clearSearchField()
      content.removeEventListener('click', onSearchResult)
      group.removeEventListener('keydown', onSearchKey, true)
      document.removeEventListener('pointerdown', onOutsidePress, true)
      window.removeEventListener('hermes:focus-session-search', openSearch, true)
      stopProfile()
      stopConnection()
      recent.remove()
      projectsButton.remove()
      sidebarMenu.dispose()
    },
  }
}

function sidebarFills() {
  const fills = new Map()
  function skipHiddenTooltip(event) {
    // Hermes hides these Radix tooltips when the full navigation label is
    // visible, but Radix still mounts and positions the portal on mousemove.
    // Its composed handler honours defaultPrevented. Leave clicks, drags,
    // keyboard focus and the collapsed rail on their native paths.
    if (event.pointerType === 'mouse' && !event.buttons && event.cancelable &&
        !event.currentTarget.closest('[data-slot="sidebar"][data-state="collapsed"], [data-collapsible="icon"]')) {
      event.preventDefault()
    }
  }
  return (content) => {
    const labels = content?.querySelectorAll('[data-sidebar="menu-button"] > [data-tour^="sidebar-nav-"]') ?? []
    const buttons = new Set(Array.from(labels, label => label.parentElement))
    for (const [button, fill] of fills) {
      if (buttons.has(button) && fill.parentElement === button) continue
      fill.remove()
      button.removeEventListener('pointermove', skipHiddenTooltip)
      button.removeAttribute('data-hcv-sidebar-nav')
      fills.delete(button)
    }
    for (const button of buttons) {
      if (fills.has(button)) continue
      const fill = element('span', { 'data-hcv-sidebar-fill': '', 'aria-hidden': 'true' })
      button.prepend(fill)
      button.addEventListener('pointermove', skipHiddenTooltip, { passive: false })
      button.setAttribute('data-hcv-sidebar-nav', '')
      fills.set(button, fill)
    }
  }
}

function registerSidebar(ctx, active, recentRows, projectRows, sessionTabs) {
  const wide = window.matchMedia('(forced-colors: none) and (min-width: 800px) and (min-height: 480px)')
  const contrast = window.matchMedia('(forced-colors: none)')
  const flatList = flatRecents(recentRows, ctx.i18n.t)
  const syncFills = sidebarFills()
  let projects
  let chatPreview
  let cron
  let projectContent
  let mounted
  let header
  let anchors = []
  let sidebarTrack
  let chatWorkspace
  let measuredWidth = 0
  let measure = true
  let queued
  let activityFrame = 0
  const setToolbarOffset = (value) => {
    const property = '--hcv-sidebar-right-offset'
    const style = document.documentElement.style
    const offset = value > 0 ? `${value}px` : ''
    const previous = style.getPropertyValue(property)
    if (previous === offset) return
    if (offset) style.setProperty(property, offset)
    else style.removeProperty(property)
    // A swap moves the controls without resizing them. Refresh the native
    // spacers once when the sidebar changes sides, not on every drag.
    if (Boolean(previous) !== Boolean(offset)) {
      window.dispatchEvent(new CustomEvent('hermes:titlebar-chrome-changed'))
    }
    window.dispatchEvent(new Event(toolbarOffsetEvent))
  }
  const sync = () => {
    queued = undefined
    if (activityFrame) {
      cancelAnimationFrame(activityFrame)
      activityFrame = 0
    }
    const enabled = contrast.matches && document.documentElement.matches(active)
    // Use Hermes' pane marker. A tab can change visibility without changing
    // its size, and a native overlay can temporarily make the pane inert.
    const sidebar = enabled
      ? [...document.querySelectorAll(`${sideSelector} > [data-slot="sidebar-content"]`)].find(node =>
          !node.closest('[data-pane-hidden], [hidden]') && node.getClientRects().length,
        )
      : null
    if (projectContent !== sidebar) {
      projectLabels.disconnect()
      projects?.dispose()
      chatPreview?.dispose()
      cron?.dispose()
      projectContent = sidebar
      if (sidebar) projectLabels.observe(sidebar, { characterData: true, subtree: true })
      projects = sidebar ? attachProjects(sidebar, ctx.i18n.t, ctx.storage, projectRows) : undefined
      chatPreview = sidebar ? attachChatPreview(sidebar) : undefined
      cron = sidebar ? attachSidebarCron(sidebar, ctx.storage) : undefined
    }
    syncFills(sidebar)
    projects?.sync()
    chatPreview?.sync()
    cron?.sync()
    const content = wide.matches ? sidebar : null
    const group = enabled && wide.matches
      ? (content?.closest('[data-tree-group]') ??
        document.querySelector('[data-tree-tab="sessions"]')?.closest('[data-tree-group]') ??
        document.querySelector('[data-tree-group="grp-sessions"][data-window-top]:not([data-pane-host])'))
      : null
    const workspace = group && document.querySelector('[data-tree-group="grp-main"][data-window-top]')
    const track = group?.matches('[data-tree-group="grp-sessions"]:not([data-pane-host])') ? group.parentElement : null
    if (track !== sidebarTrack) {
      sidebarTrack?.removeAttribute('data-hcv-sidebar-track')
      sidebarTrack = track
      track?.toggleAttribute('data-hcv-sidebar-track', true)
    }
    if (workspace !== chatWorkspace) {
      chatWorkspace?.removeAttribute('data-hcv-workspace-chat')
      chatWorkspace = workspace
    }
    workspace?.toggleAttribute('data-hcv-workspace-chat',
      Boolean(workspace.querySelector('[data-workspace-chat-layer]:not([data-pane-hidden])')))
    const targets = [...new Set([content, group, workspace].filter(Boolean))]
    if (targets.length !== anchors.length || targets.some((node, index) => node !== anchors[index])) {
      resize.disconnect()
      for (const node of targets) resize.observe(node)
      anchors = targets
      measure = true
    }
    if (measure) {
      measure = false
      const railBox = group?.getBoundingClientRect()
      const workspaceBox = workspace?.getBoundingClientRect()
      measuredWidth = group?.clientWidth ?? 0
      // The fixed toolbar follows the chat edge after a resize or pane swap.
      const rightRail = railBox?.width > 0 && workspaceBox?.width > 0 && railBox.left >= workspaceBox.right - 2
      setToolbarOffset(rightRail ? Math.max(0, window.innerWidth - workspaceBox.right) : 0)
    }
    const compatible = group && measuredWidth >= 190 && (content || group.querySelector(':scope > [data-panel-header]'))
    if (mounted && (mounted.content !== content || mounted.group !== group || !compatible)) {
      mounted.remove()
      mounted = undefined
    }
    if (header && (header.group !== group || !compatible)) {
      header.remove()
      header = undefined
    }
    if (compatible && !header) header = attachSidebarHeader(group, ctx.i18n.t)
    header?.sync(content)
    if (header && content && !mounted) mounted = attachSidebar(content, group, recentRows, ctx.i18n.t, header)
    const flat = sidebar?.querySelector(flatSelector)
    mounted?.sync(flat)
    flatList.sync(flat)
  }
  const schedule = () => { if (queued === undefined) queued = requestAnimationFrame(sync) }
  // The SDK publishes the busy map on streaming deltas too. Only the project
  // indicators and the flat-list snapshot need that signal.
  const stopBusy = host.state.busyBySession.listen(() => {
    if (queued !== undefined || activityFrame || !projectContent?.isConnected) return
    activityFrame = requestAnimationFrame(() => {
      activityFrame = 0
      if (queued !== undefined || !contrast.matches || !document.documentElement.matches(active)) return
      projects?.syncActivity()
      const flat = projectContent?.querySelector(flatSelector)
      if (flat) flatList.sync(flat)
    })
  })
  ctx.i18n.onLocaleChange(() => {
    header?.localize()
    mounted?.localize()
    flatList.localize()
    schedule()
  })
  const measureAndSync = () => {
    measure = true
    schedule()
  }
  const resize = new ResizeObserver(measureAndSync)
  const projectLabels = new MutationObserver(records => {
    if (records.some(({ target }) => target.parentElement?.closest('[data-hcv-native-project-action], .hover-marquee-inner'))) schedule()
  })
  const root = document.documentElement
  const mounts = `${sideSelector}, [data-tree-group], [data-tree-tab], [data-persistent-terminal], [data-chat-surface], [data-zone-tabstrip]`
  const visibility = new Set(['inert', 'hidden', 'data-pane-hidden'])
  const layoutChanged = () => {
    sessionTabs.refresh()
    measureAndSync()
  }
  const observer = new MutationObserver(records => {
    const enabled = root.matches(active)
    let needsSync = false
    for (const record of records) {
      const { target, type, attributeName } = record
      if (target === root) return layoutChanged()
      if (!enabled || !(target instanceof Element)) continue
      if (type === 'attributes') {
        if (attributeName === 'data-window-top' ||
            (visibility.has(attributeName) && anchors.some(node => target.contains(node)))) return layoutChanged()
      } else if (target.matches('[data-tree-split]') ||
          (!target.closest('[data-chat-surface], [data-catalog-results]') && movedElementMatches(record, mounts))) {
        return layoutChanged()
      }
      if (needsSync) continue
      needsSync = Boolean(target.closest(sideSelector) || header?.group.contains(target) ||
        (type === 'childList' && !target.closest('[data-tree-group]') &&
          movedElementMatches(record, '[data-slot="dropdown-menu-content"]') &&
          projectContent?.querySelector('button[aria-haspopup="menu"][aria-expanded="true"]')))
    }
    if (needsSync) schedule()
  })
  observer.observe(root, {
    attributes: true,
    attributeFilter: ['data-hermes-theme', 'data-hermes-codex-visual', 'aria-expanded', 'aria-selected', 'data-sessions-mode', 'data-sessions-project', 'data-working', 'data-window-top', 'inert', 'hidden', 'data-pane-hidden'],
    childList: true,
    subtree: true,
  })
  wide.addEventListener('change', measureAndSync)
  contrast.addEventListener('change', measureAndSync)
  window.addEventListener('resize', measureAndSync)
  ctx.onDispose(() => {
    stopBusy()
    observer.disconnect()
    projectLabels.disconnect()
    resize.disconnect()
    wide.removeEventListener('change', measureAndSync)
    contrast.removeEventListener('change', measureAndSync)
    window.removeEventListener('resize', measureAndSync)
    sidebarTrack?.removeAttribute('data-hcv-sidebar-track')
    chatWorkspace?.removeAttribute('data-hcv-workspace-chat')
    setToolbarOffset(0)
    if (queued !== undefined) cancelAnimationFrame(queued)
    if (activityFrame) cancelAnimationFrame(activityFrame)
    mounted?.remove()
    flatList.sync(undefined)
    syncFills(null)
    header?.remove()
    projects?.dispose()
    chatPreview?.dispose()
    cron?.dispose()
  })
  schedule()
}

export function registerWorkspaceChrome(ctx, themeName, sessionTabs) {
  ctx.i18n.register(sidebarCopy)
  registerChatPreviewMarker(ctx)
  const active = `html[data-hermes-codex-visual][data-hermes-theme="${themeName}"]`
  const root = document.documentElement
  // Layout belongs to the window, even when a route overlay owns its titlebar.
  const windowKind = new URLSearchParams(location.search).get('win')
  if (windowKind !== 'hud' && windowKind !== 'browser') {
    root.setAttribute('data-hcv-window-chrome', '')
    ctx.onDispose(() => root.removeAttribute('data-hcv-window-chrome'))
  }
  const shell = `${active}[data-hcv-window-chrome]`
  const workspace = '[data-tree-group="grp-main"][data-window-top]:not([data-pane-host])'
  const routines = '[data-tree-tab="hermes-bots:routines"]'
  const routineStrip = `[data-zone-tabstrip] > [role="tablist"] > ${routines}[aria-selected="true"]`
  const toolGroup = '[data-tree-group][data-window-top]:not([data-hcv-sidebar-shell], [data-tree-group="grp-main"])'
  const schedule = `${toolGroup}:has(> [data-panel-header] > ${routineStrip})`
  // Files can move to a new group. Match the visible native panel only.
  const filePanel = 'aside[class~="before:pointer-events-none"][class~="pt-(--titlebar-height)"]'
  const files = `${toolGroup}:has(> [data-zone-body] > div > div:not([data-pane-hidden]) > div > ${filePanel})`
  const dock = `:is(${schedule}, ${files})`
  const side = `${shell} [data-hcv-sidebar-shell]`
  const sidebarTrack = `${active} [data-tree-split].flex-row > div[data-hcv-sidebar-track][style*="min-width: 237px"]`
  const sidebarStrip = `${active} :is([data-hcv-sidebar-shell] > [data-panel-header] [data-zone-tabstrip], [data-zone-tabstrip="grp-sessions"])`
  const sidebarTab = `${sidebarStrip} > [role="tablist"] > [role="tab"]:has(> .pane-tab-content)`
  const sidebarTerminal = `${active} [data-persistent-terminal][data-hcv-sidebar-terminal]`
  const sidebarRow = `${active} ${sideSelector} [data-sessions-mode] .row-hover:not([class~="group/workspace"])`
  const flat = `${active} ${sideSelector} [data-sessions-mode="flat"]`
  const rowMore = '[data-row-actions] > button[aria-haspopup="menu"]:has(> .codicon-kebab-vertical)'
  const recentsControls = '[data-hcv-recents-actions], [data-hcv-recents-menu], [data-hcv-recents-fallback]'
  const recentToggle = '[data-hcv-recents-toggle]'
  const caret = '[data-hcv-icon="sidebarDisclosure"]'
  const flatRecent = '[data-hcv-flat-recent]'
  const flatCaret = `${flatRecent} > .codicon-chevron-right`
  const flatGroup = `${flat} [data-slot="sidebar-group"]`
  const flatOpenGroup = `${flatGroup}:has(> [data-slot="sidebar-group-content"])`
  const neutralHeadings = `${side} :is([data-hcv-recents-toggle], [data-hcv-show-projects], [data-hcv-flat-recent])`
  const chromeButton = `${shell} :is([data-hcv-history], [data-hcv-sidebar-bar], ${recentsControls}) button`
  const windowBar = `${shell} [data-hcv-window-menu]`
  const windowButton = `${windowBar} [data-hcv-menu-button]`
  const windowPopup = `${shell} [data-slot="dropdown-menu-content"][data-hcv-window-menu-content]`
  const windowItem = `${windowPopup} > :is([role="menuitem"], [role="menuitemcheckbox"])`
  const recentRows = createRecentRows()
  const projectRows = createProjectRows()
  const stylesheet = element('style', { 'data-hcv-chrome-styles': '' })
  stylesheet.textContent = `
@media (forced-colors: none) {
  ${active} {
    --hcv-sidebar-heading: light-dark(color-mix(in oklab, var(--hcv-text) 50%, transparent), rgb(255 255 255 / 50%));
  }
  /* Match the reference at the owner's current zoom. The native sash
     reads this minimum and still writes the user's width. */
  ${sidebarTrack} { min-width: 222px !important; }
  ${projectSidebarStyles(active)}
  ${chatPreviewStyles(active)}
  ${sidebarRow} ${rowMore} {
    inline-size: 24px;
    block-size: 24px;
    border-radius: 7px;
    color: var(--hcv-muted);
    opacity: 0;
    pointer-events: none;
  }
  ${sidebarRow}:is(:hover, :focus-within) ${rowMore},
  ${sidebarRow} ${rowMore}:is(:focus-visible, [aria-expanded="true"]) { opacity: 1; pointer-events: auto; }
  ${sidebarRow} ${rowMore}:is(:hover, :focus-visible, [aria-expanded="true"]) {
    color: var(--hcv-text);
    background: var(--hcv-hover);
  }
  ${sidebarRow} ${rowMore}:focus-visible { outline: 2px solid var(--hcv-focus); outline-offset: -2px; }
  @media (any-hover: none) {
    ${sidebarRow} ${rowMore} { opacity: 1; pointer-events: auto; }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${sidebarRow} ${rowMore} { transition: opacity 120ms var(--hcv-ease), color 120ms var(--hcv-ease), background-color 120ms var(--hcv-ease); }
  }
  /* The narrow native layout also needs a shrinking tab and an empty state
     that can wrap within the splitter's minimum width. */
  ${active} ${schedule} {
    & ${routineStrip}:only-child {
      flex: 1 1 0;
      min-inline-size: 0;
      min-block-size: 0;
      max-block-size: 100%;
    }
    & [data-zone-body] .px-3.pt-3:empty { padding: 0; }
    & [data-zone-body] .pt-3.pb-2:has(> [data-bot-face]) {
      padding-block: 6px 10px;
      padding-inline: min(12px, 5%);
      column-gap: min(8px, 4%);
    }
    /* The active tab already names the schedule. Keep the bot and its action. */
    & [data-bot-face] + div > .tracking-wider.uppercase { display: none; }
    & [data-zone-body] .grid.text-center {
      container-type: inline-size;
      grid-template-columns: minmax(0, 1fr);
      min-block-size: 0;
      padding: 8px clamp(6px, 50% - 60px, 16px);
      overflow-wrap: anywhere;
      text-wrap: balance;
      overflow-y: auto;
    }
    & [data-zone-body] .grid.text-center > div { max-inline-size: 100%; }
    & [data-zone-body] .grid.text-center p.text-sm { font-size: clamp(12px, 10cqi, 14px); }
    & [data-zone-body] .grid.text-center p.text-xs { color: var(--hcv-muted); }
    @container (width < 140px) {
      & [data-zone-body] .grid.text-center > div { gap: 6px; }
      & [data-zone-body] .grid.text-center p.text-xs { line-height: 16px; }
    }
    & [data-zone-body] .grid.text-center button {
      min-block-size: 30px;
      padding-inline: 12px;
      border-radius: 999px;
    }
  }
}
@media (forced-colors: none) and (min-width: 800px) and (min-height: 480px) {
  ${shell} [data-contrib-shell] { background-color: var(--hcv-sidebar); }
  ${shell} [data-tree-split="spl-root"] { padding-block-start: var(--hcv-window-menu-height); }
  ${shell} ${workspace}, ${shell} ${dock} {
    background-color: var(--hcv-chat);
    border-radius: 12px;
  }
  ${shell} ${workspace}::after, ${shell} ${dock}::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 2;
    border-radius: inherit;
    box-shadow: inset 0 0 0 0.5px light-dark(rgb(26 28 31 / 8%), rgb(255 255 255 / 8%));
    pointer-events: none;
  }
  /* TreeSplit renders the sash directly before its group. Only the handle
     needs a sibling check, not the track containing the whole transcript. */
  ${shell} [data-tree-split].flex-row > div > [role="separator"]:not(:hover):has(+ ${workspace}) > span:first-child {
    opacity: 0;
  }
  /* Keep the native resize tracks and their hit areas. Only the surfaces
     inside the tracks are inset. The whole dock clips its own corners. */
  ${shell} ${dock} { margin-inline-start: 6px; }
  @container style(--hcv-sidebar-right-offset) {
    ${shell} ${dock} { margin-inline: 0 6px; }
  }
  ${shell} ${dock} > [data-panel-header] {
    block-size: 48px !important;
    background: transparent;
  }
  ${shell} ${files} ${filePanel} {
    background-color: var(--hcv-chat);
    border-radius: 0;
    border-inline: 0;
  }
  ${shell} [data-tree-group][data-window-top]:has(> div > [role="tablist"] > ${routines}[data-vertical]) {
    background-color: var(--hcv-sidebar);
    padding-block-start: 48px !important;
  }
  /* Hermes reserves the width of the right controls on each group. Its
     built-in wrap threshold leaves too little room for a localized title.
     Use the full row below the controls only where they actually overlap. */
  ${shell} ${schedule} {
    & > [data-panel-header] {
      block-size: 86px !important;
    }
    & > [data-panel-header] > [data-window-drag-handle] {
      flex: 1;
      block-size: 40px !important;
    }
    @container style(--panel-titlebar-right: 0px) {
      & > [data-panel-header] { block-size: 48px !important; }
      & > [data-panel-header] > [data-window-drag-handle] { block-size: 8px !important; }
    }
    & > [data-panel-header] > [data-zone-tabstrip] {
      position: absolute;
      inset: auto 6px 9px 8px;
      block-size: 30px;
      background: transparent;
      -webkit-app-region: no-drag;
    }
    & [data-zone-tabstrip] > button {
      inline-size: 24px;
      block-size: 24px;
      margin-inline: 4px 0;
      border-radius: 7px;
    }
    & ${routineStrip} {
      --pane-tab-close-width: 26px;
      margin-inline: 0;
      padding-inline: 10px var(--pane-tab-close-width);
      block-size: 30px;
      min-block-size: 30px;
      max-block-size: 30px;
      max-inline-size: 220px;
      color: var(--hcv-text);
      background-color: var(--hcv-selected);
      box-shadow: inset 0 0 0 .5px var(--hcv-hairline);
    }
    & ${routines} > .pane-tab-content > span:last-child {
      margin: 0;
      padding: 0;
    }
    & ${routines} .pane-tab-content .truncate { font: 430 13px/18px var(--hcv-ui-font); }
    & ${routines} > span:last-child { opacity: 1; pointer-events: auto; }
    & ${routines} > span > button {
      align-self: center;
      block-size: 22px;
      inline-size: 22px;
      margin-inline-end: 4px;
      border-radius: 6px;
    }
    & ${routines} > span > button:hover { background-color: var(--hcv-hover); }
  }
  ${shell} [data-titlebar-cluster="left"] {
    inset-inline-start: 6px;
    inset-block-start: 4px;
    gap: 6px;
  }
  ${shell} [data-titlebar-cluster="right"] {
    inset-block-start: calc(var(--hcv-window-menu-height) + 10px);
    right: calc(13px + var(--hcv-sidebar-right-offset, 0px));
  }
  ${shell}[data-hcv-view-menu] :is(${viewTools.map(tool => tool.selector).join(', ')}, [data-hcv-context-toggle], [data-hcv-project-actions]) {
    display: none !important;
  }
  ${shell} [data-hcv-history] { order: -1; display: flex; align-items: center; gap: 6px; }
  ${chromeButton} {
    display: flex;
    align-items: center;
    color: var(--hcv-muted);
    border-radius: 8px;
    background: transparent;
    cursor: pointer;
    -webkit-app-region: no-drag;
  }
  ${shell} :is([data-hcv-history], [data-hcv-sidebar-bar]) button {
    inline-size: 28px;
    block-size: 28px;
    justify-content: center;
  }
  ${shell} [data-titlebar-cluster="left"] > [data-size="icon-titlebar"] {
    inline-size: 28px;
    block-size: 28px;
  }
  ${shell} [data-hcv-icon] { display: inline-block; inline-size: 16px; block-size: 16px; flex: none; }
  ${chromeButton}:not(:disabled, [data-hcv-recents-menu] button):is(:hover, :focus-visible, [data-state="open"]) {
    color: var(--hcv-text);
    background: var(--hcv-hover);
  }
  ${shell} [data-hcv-history] button:disabled { opacity: .32; cursor: default; }

  /* Windows application menu from Codex e6/eY/eJ, separate from contextual menus. */
  ${shell} {
    --hcv-window-menu-height: 36px;
    --hcv-window-text: light-dark(#1a1c1f, #dfdfdf);
    --hcv-window-muted: light-dark(rgb(26 28 31 / .495), rgb(255 255 255 / .498));
    --hcv-window-ink: light-dark(#1a1c1f, #ffffff);
    --hcv-window-row-hover: light-dark(rgb(26 28 31 / .0535), rgb(255 255 255 / .078));
    --hcv-window-divider: light-dark(rgb(26 28 31 / .117), rgb(255 255 255 / .156));
  }
  ${windowBar} {
    display: flex;
    align-items: center;
    gap: 2px;
    padding-inline: 4px 8px;
    user-select: none;
  }
  ${windowButton} {
    padding: 4px 10px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: var(--hcv-window-muted);
    font: 400 14px/1 ${codex.font};
    -webkit-app-region: no-drag;
  }
  ${windowButton}:is(:hover, :focus-visible) {
    background: color-mix(in srgb, var(--hcv-window-text) 5%, transparent);
  }
  ${windowButton}[aria-expanded="true"] {
    background: color-mix(in srgb, var(--hcv-window-ink) 3.2%, transparent);
    color: var(--hcv-window-text);
  }
  /* Deliver outside presses to the menu while the window's drag zones are covered. */
  ${shell}[data-hcv-window-menu-open] :is([class~="[-webkit-app-region:drag]"], [data-window-drag-handle]) {
    -webkit-app-region: no-drag;
  }
  @supports (corner-shape: superellipse(1.5)) {
    ${windowButton} { border-radius: 10px; corner-shape: superellipse(1.5); }
  }

  /* The empty drag strip still exists when Hermes hides all chat tabs. */
  ${shell} ${workspace} > [data-panel-header] { background: var(--hcv-chat); }
  ${shell} ${workspace} > [data-panel-header]:has([data-zone-tabstrip]),
  ${shell} ${workspace}[data-hcv-workspace-chat] > [data-panel-header] {
    block-size: 48px !important;
    align-items: center;
    padding-inline: 20px 84px;
  }
  /* The custom header already reserves space for the controls with padding.
     Stale native spacers can otherwise hide the active tab after a resize. */
  ${shell} ${workspace} > [data-panel-header]:has([data-zone-tabstrip]) > :is([style*="--panel-titlebar-left"], [style*="--panel-titlebar-right"]) {
    inline-size: 0 !important;
  }
  ${shell} ${workspace} > [data-panel-header]:has([data-zone-tabstrip]) > [data-window-drag-handle] {
    flex: 0 1 48px;
  }
  /* Hermes writes the cluster widths on the group for the two header
     spacers. Keep changes out of the transcript and its parked panes. */
  ${shell} ${workspace} > [data-zone-body="grp-main"] {
    --panel-titlebar-left: initial;
    --panel-titlebar-right: initial;
  }
  ${shell} [data-tree-group="grp-main"] [data-zone-tabstrip] {
    position: static;
    background: transparent;
    box-shadow: none;
    border: 0;
  }
  ${shell} [data-tree-tab="workspace"] { font-size: 13px; text-transform: none; box-shadow: none; background: transparent; }
  ${shell} [data-tree-tab="workspace"] :is(span, .truncate) { font-size: 13px; font-weight: 600; letter-spacing: normal; text-transform: none; }
  ${side} { border-start-start-radius: 12px; background: var(--hcv-sidebar); }
  ${side} > [data-panel-header]:has(> [data-hcv-sidebar-bar]) {
    block-size: 46px !important;
  }
  ${side} > [data-panel-header]:has(> [data-hcv-sidebar-bar]):has([data-zone-tabstrip]) {
    block-size: 78px !important;
  }
  ${side} > [data-panel-header]:has(> [data-hcv-sidebar-bar]) [data-zone-tabstrip] {
    position: absolute;
    inset: auto 6px 4px;
    block-size: 28px;
    background: transparent;
  }
  ${side} [data-hcv-sidebar-bar] {
    display: flex;
    align-items: center;
    block-size: 46px;
    flex: none;
    order: -2;
    gap: 3px;
    padding-inline: 6px 0;
  }
  ${side} > [data-panel-header] > [data-hcv-sidebar-bar] {
    position: absolute;
    inset: 0 0 auto;
    padding-inline: 15px 8px;
  }
  ${side} [data-hcv-sidebar-bar] [data-hcv-brand] {
    flex: 1;
    font: 600 16px/20px var(--hcv-ui-font, system-ui, sans-serif);
    letter-spacing: -.015em;
    color: var(--hcv-text);
  }
  ${side} [data-hcv-sidebar-bar] button {
    position: relative;
    color: var(--hcv-muted);
  }
  ${side} [data-hcv-sidebar-bar] button:focus-visible {
    outline: 1px solid var(--hcv-focus);
    outline-offset: -1px;
  }
  ${side} [data-hcv-sidebar-bar] button:disabled { opacity: .4; cursor: default; }
  ${side} [data-hcv-sidebar-bar] button[hidden] { display: none; }
  ${side} [data-hcv-search-toggle][aria-expanded="true"] { background: var(--hcv-hover); }
  ${side} [data-hcv-search-field]:not([data-hcv-search-open]) { display: none; }
  ${side} [data-slot="sidebar-content"] > [data-slot="sidebar-group"]:has([data-slot="sidebar-menu"]) {
    padding-block: 2px 10px;
  }
  ${side} [data-slot="sidebar-menu"] > li > button {
    min-block-size: ${codex.sidebar.rowHeight}px;
    block-size: ${codex.sidebar.rowHeight}px;
    padding-inline: 8px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 430;
  }
  ${side} [data-slot="sidebar-menu"] { gap: 1px; }
  ${side} [data-sessions-mode="projects"] > [data-slot="sidebar-group"] {
    flex: none;
    min-block-size: 0;
    overflow: visible;
  }
  ${side} [data-sessions-mode="projects"] > [data-slot="sidebar-group"] > [data-slot="sidebar-group-content"] { overflow: visible; }
  ${side} [data-sessions-mode]:not([data-sessions-mode="search"]) > [data-slot="sidebar-group"]:first-of-type:has([data-slot="sidebar-group-content"] > div > span > .codicon-pin):not(:has([data-row-actions])) { display: none; }
  ${side} [data-sessions-mode] > [data-slot="sidebar-group"] > :first-child span:has(> .dither) {
    font-size: 13px;
    line-height: 18px;
    font-weight: 600;
    letter-spacing: normal;
    text-transform: none;
    color: var(--hcv-muted);
  }
  ${side} [data-sessions-mode] > [data-slot="sidebar-group"] > :first-child span > .dither { display: none; }
  ${side} [data-sessions-mode] > [data-slot="sidebar-group"] > :first-child button:not(${flatRecent}) > .codicon-chevron-right { opacity: 1; }
  ${codexIconRules(`${side} [data-sessions-mode] > [data-slot="sidebar-group"] > :first-child button:not(${flatRecent}) > .codicon-chevron-right`, 'right')}
  ${side} [data-sessions-mode="projects"] .row-hover { min-block-size: ${codex.sidebar.rowHeight}px; border-radius: ${codex.sidebar.rowRadius}px; }
  ${side} [data-sessions-project]:not([data-sessions-mode]) :is(.codicon-folder-library, .codicon-repo)::before {
    content: '';
    display: block;
    inline-size: 15px;
    block-size: 15px;
    background: currentColor;
    mask: ${codexMask('folder')} center / contain no-repeat;
  }
  ${side} [data-hcv-project-row]:has([data-hcv-project-name][aria-expanded="true"]) :is(.codicon-folder-library, .codicon-repo)::before { mask-image: ${codexMask('folderOpen')}; }
  ${codexIconRules(`${side} [data-sessions-project]:not([data-sessions-mode]) .codicon-home`, 'home')}
  ${side} [data-hcv-recents] { margin-block: 12px 5px; }
  ${side} [data-hcv-recents-header] { display: flex; align-items: center; justify-content: space-between; padding-inline: 0 4px; min-block-size: 32px; }
  ${side} :is(${recentsControls}) button { min-block-size: 30px; gap: 5px; padding-inline: 8px; font-size: 13px; }
  ${side} :is([data-hcv-recents-toggle], [data-hcv-show-projects]) {
    display: flex;
    align-items: center;
    align-self: stretch;
    min-inline-size: 0;
    gap: 4px;
    min-block-size: 28px;
    padding-inline: 8px;
    border-radius: 8px;
    font: 500 13px/18px var(--hcv-ui-font);
  }
  ${side} ${recentToggle} { flex: 1 1 0; }
  ${side} [data-hcv-show-projects] { flex: none; }
  ${neutralHeadings}, ${neutralHeadings}:hover { background-color: transparent; color: var(--hcv-sidebar-heading); }
  ${neutralHeadings}:focus-visible { outline: 2px solid var(--hcv-focus); outline-offset: -2px; }
  ${side} :is(${recentToggle}, [data-hcv-show-projects]) ${caret} { inline-size: 12px; block-size: 12px; flex: none; opacity: 0; }
  ${side} :is(${recentToggle}, [data-hcv-show-projects])[aria-expanded="false"] ${caret} { rotate: -90deg; opacity: 1; }
  ${side} [data-hcv-recents]:hover ${recentToggle} ${caret}, ${side} ${recentToggle}:focus-visible ${caret} { opacity: 1; }
  ${side} [data-hcv-recents-actions] { display: flex; align-items: center; gap: 1px; opacity: 0; pointer-events: none; }
  ${side} [data-hcv-recents-header]:is(:hover, :focus-within) [data-hcv-recents-actions],
  ${side} [data-hcv-recents-actions]:has([aria-expanded="true"]) { opacity: 1; pointer-events: auto; }
  ${side} [data-hcv-recents-actions] button { inline-size: 26px; min-block-size: 26px; justify-content: center; padding: 0; }
  ${side} [data-hcv-recents-actions] [data-hcv-icon] { inline-size: 14px; block-size: 14px; }
  ${side} [data-hcv-recents-body] { display: grid; grid-template-rows: 0fr; opacity: 0; }
  ${side} [data-hcv-recents-open] [data-hcv-recents-body] { grid-template-rows: 1fr; opacity: 1; }
  @media (any-hover: none) {
    ${side} [data-hcv-recents-actions] { opacity: 1; pointer-events: auto; }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${side} ${recentToggle} ${caret} { transition: opacity 150ms var(--hcv-enter), rotate 150ms var(--hcv-enter); }
    ${side} [data-hcv-recents-actions] { transition: opacity 150ms var(--hcv-ease); }
    ${side} [data-hcv-recents-body] {
      transition: grid-template-rows ${codex.disclosure.heightTime}ms ${codex.disclosure.ease}, opacity ${codex.disclosure.exitTime}ms ${codex.disclosure.ease};
    }
    ${side} [data-hcv-recents-open] [data-hcv-recents-body] {
      transition-delay: 0ms, ${codex.disclosure.enterDelay}ms;
      transition-duration: ${codex.disclosure.heightTime}ms, ${codex.disclosure.enterTime}ms;
    }
  }
  ${side} :is([data-hcv-recents-list], [data-hcv-recents-fallback]) { min-block-size: 0; overflow: hidden; padding-inline: 5px; font-size: 12px; }
  ${side} [data-hcv-recents-list] > [data-slot="sidebar-group"] { padding: 0; }
  ${side} [data-hcv-recents-list] > [data-slot="sidebar-group"] > :first-child { display: none; }
  /* The native virtual list owns scrolling once it has enough rows. */
  ${side} [data-hcv-recents-list] .hcv-recent-scroll .hcv-recent-scroll {
    block-size: min(40vh, 320px);
  }
  ${side} [data-hcv-recents-fallback]:not([hidden]) { display: grid; gap: 2px; }
  ${side} [data-hcv-recents-fallback] button { display: block; text-align: start; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  ${side} [data-hcv-recent-empty] { padding: 6px 8px; color: var(--hcv-muted); }
}
@media (forced-colors: active), (max-width: 799px), (max-height: 479px) {
  ${active} :is([data-hcv-history], [data-hcv-window-menu]) { display: none; }
}
`
  mountStyle(ctx, stylesheet)
  mountCSS(ctx, 'data-hcv-sidebar-cron-styles', `
@media (forced-colors: none) {
  ${sidebarCronStyles(active)}
}
`, { surface: '[data-hcv-cron-sidebar]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-sidebar-cron-native-styles', `
@media (forced-colors: none) {
  ${sidebarCronNativeStyles(active)}
}
`, { surface: '[data-hcv-cron-native]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-sidebar-flat-styles', `
@media (forced-colors: none) {
  ${flat} [data-hcv-flat-list] { display: contents; }
  ${flat} [data-hcv-flat-list]:has(> [data-slot="sidebar-group"]) + [data-slot="sidebar-group"] { display: none; }
  ${flat} ${flatRecent} { flex: 1 1 0; align-self: stretch; }
  ${codexIconRules(`${flat} ${flatCaret}`, 'sidebarDisclosure')}
  ${flat} ${flatCaret} { rotate: -90deg; opacity: 1; }
  ${flatOpenGroup} ${flatCaret} { rotate: none; opacity: 0; }
  ${flatOpenGroup}:hover ${flatCaret}, ${flatOpenGroup} ${flatRecent}:focus-visible > .codicon-chevron-right { opacity: 1; }
  ${flat} [data-hcv-flat-recent] > span:has(> .dither) { display: none; }
  ${flat} [data-hcv-flat-recent]::before {
    content: attr(data-hcv-flat-recent);
    padding-inline-start: 8px;
    font: 500 13px/18px var(--hcv-ui-font);
  }
  @media (prefers-reduced-motion: no-preference) {
    ${flat} ${flatCaret} { transition: opacity 150ms var(--hcv-enter), rotate 150ms var(--hcv-enter); }
  }
}
`, { surface: '[data-sessions-mode="flat"]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-sidebar-strip-styles', `
@media (forced-colors: none) {
  ${sidebarStrip} > [role="tablist"] { gap: 2px; align-items: center; }
  ${sidebarStrip} > button { margin-inline: 1px; }
  ${sidebarTab} {
    block-size: 28px;
    min-block-size: 28px;
    max-block-size: 28px;
    margin-inline: 0;
    padding-inline: 7px;
  }
  /* Keep the same width, with equal insets around the label. Offset the
     Segoe UI baseline optically without shifting the hit area. */
  ${sidebarTab}:is([data-tree-tab="sessions"], [data-tree-tab="hermes-bots:pane"]) {
    padding-inline: 9px;
    padding-block-end: 2px;
  }
  ${sidebarTab} > .pane-tab-content,
  ${sidebarTab} > .pane-tab-content > span:last-child { margin-inline: 0; padding-inline: 0; }
  ${sidebarTab} .pane-tab-content .truncate { font-size: 12px; line-height: 16px; }
  ${sidebarTab}[data-closeable] { --pane-tab-close-width: 16px; padding-inline-end: 17px; }
  ${sidebarTab}[data-closeable]:hover > .pane-tab-content { mask-image: none; }
}
`, { surface: '[data-hcv-sidebar-shell] > [data-panel-header] [data-zone-tabstrip], [data-zone-tabstrip="grp-sessions"]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-sidebar-terminal-styles', `
@media (forced-colors: none) {
  ${sidebarTerminal} > [data-terminal] { padding-block-start: 8px; padding-inline-start: 10px; }
  ${sidebarTerminal} > [data-hcv-terminal-empty] {
    display: grid;
    justify-items: start;
    gap: 6px;
    padding: 12px 14px;
    color: var(--hcv-muted);
    font: 400 12px/18px var(--hcv-ui-font);
  }
  ${sidebarTerminal} > [data-hcv-terminal-empty] > p:first-child { color: var(--hcv-text); font-weight: 600; }
  ${sidebarTerminal} > [data-hcv-terminal-empty] kbd {
    padding-inline: 5px;
    border-radius: 5px;
    background: var(--hcv-hover);
    color: var(--hcv-text);
  }
  ${sidebarTerminal} > [data-hcv-terminal-empty] kbd:empty,
  ${sidebarTerminal}:has(> [data-terminal]) > [data-hcv-terminal-empty] { display: none; }
}
`, { surface: '[data-persistent-terminal][data-hcv-sidebar-terminal]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-window-menu-popup-styles', `
@media (forced-colors: none) and (min-width: 800px) and (min-height: 480px) {
  ${windowPopup}[data-state] {
    --hcv-window-max: min(calc(100vw - 16px), var(--radix-dropdown-menu-content-available-width, 100vw));
    display: flex;
    flex-direction: column;
    min-inline-size: min(220px, var(--hcv-window-max));
    max-inline-size: var(--hcv-window-max);
    max-block-size: calc(100vh - 12px);
    padding: 4px 0;
    border: 0;
    border-radius: 6px;
    background: light-dark(#f8f8f9, #1f1f1f);
    color: var(--hcv-window-text);
    box-shadow: 0 4px 12px #0000006b;
    font: 400 12px/18px ${codex.font};
    animation: none;
    user-select: none;
  }
  ${windowPopup}[data-hcv-window-menu-content="view"] {
    min-inline-size: min(300px, var(--hcv-window-max));
    max-block-size: min(calc(100vh - 12px), var(--radix-dropdown-menu-content-available-height, 100vh));
    overflow-y: auto;
  }
  ${windowPopup}[data-hcv-window-menu-content="view"] > :is([role="menuitem"], [role="menuitemcheckbox"]) {
    position: relative;
    padding-inline-start: 26px;
  }
  ${windowItem} [data-hcv-icon="check"] {
    position: absolute;
    inset-inline-start: 6px;
    inline-size: 14px;
    block-size: 14px;
  }
  ${windowItem} {
    flex: none;
    min-block-size: 28px;
    margin-inline: 4px;
    padding: 5px 16px;
    gap: 8px;
    border-radius: 6px;
    color: inherit;
    font: inherit;
    outline: none;
    box-shadow: none;
  }
  ${windowItem}::before { content: none; }
  ${windowItem}:is(:hover, :focus, [data-highlighted]):not([data-disabled]) {
    background: var(--hcv-window-row-hover);
    color: inherit;
  }
  ${windowItem}[data-disabled] { opacity: .6; }
  ${windowItem} [data-hcv-window-menu-label] { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  ${windowItem} [data-hcv-window-menu-shortcut] { flex: none; color: color-mix(in srgb, var(--hcv-window-text) 75%, transparent); }
  ${windowItem} [data-hcv-window-menu-shortcut]:empty { display: none; }
  ${windowPopup} > [role="separator"] {
    flex: none;
    block-size: .5px;
    margin: 8px 0;
    background: var(--hcv-window-divider);
  }
  @supports (corner-shape: superellipse(1.5)) {
    ${windowPopup}[data-state], ${windowItem} { border-radius: 7.5px; }
  }
}
`, { surface: '[data-hcv-window-menu-content]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-sidebar-search-styles', `
@media (forced-colors: none) and (min-width: 800px) and (min-height: 480px) {
  ${side} [data-hcv-search-field] {
    order: -1;
    padding: 0 0 8px;
  }
  ${side} [data-hcv-search-field] > div {
    display: flex;
    inline-size: 100%;
    padding-inline: 8px;
    border: 1px solid var(--hcv-stroke);
    border-radius: 8px;
    background: var(--hcv-menu);
    opacity: 1;
  }
  ${side} [data-hcv-search-field] > div:focus-within { border-color: var(--hcv-focus); }
  ${side} [data-hcv-search-field] input { font-size: 13px; }
}
`, { surface: '[data-hcv-search-open]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-recents-menu-styles', `
@media (forced-colors: none) and (min-width: 800px) and (min-height: 480px) {
  ${side} [data-hcv-recents-menu] {
    position: fixed; inset: auto; margin: 0; padding: 4px; inline-size: 210px;
    border: 0; border-radius: var(--hcv-dropdown-radius); corner-shape: superellipse(1.5);
    background: var(--hcv-dropdown-background); color: var(--hcv-dropdown-text);
    box-shadow: var(--hcv-dropdown-shadow);
    opacity: 0; scale: .95; pointer-events: none; transform-origin: top left;
  }
  ${side} [data-hcv-recents-menu]:popover-open { opacity: 1; scale: 1; pointer-events: auto; }
  ${side} [data-hcv-recents-menu] button {
    inline-size: 100%; color: inherit; text-align: start;
    border-radius: var(--hcv-dropdown-row-radius); corner-shape: superellipse(1.5);
  }
  @media (prefers-reduced-motion: no-preference) {
    ${side} [data-hcv-recents-menu] {
      transition: opacity 100ms var(--hcv-exit), scale 100ms var(--hcv-exit), display 100ms allow-discrete, overlay 100ms allow-discrete;
    }
    ${side} [data-hcv-recents-menu]:popover-open {
      transition: opacity 150ms var(--hcv-enter), scale 150ms var(--hcv-enter), display 150ms allow-discrete, overlay 150ms allow-discrete;
    }
    @starting-style { ${side} [data-hcv-recents-menu]:popover-open { opacity: 0; scale: .95; } }
  }
}
`, { surface: '[data-hcv-recents-menu]', retainAfterFirstUse: true })
  ctx.register({ id: 'window-menu', area: TITLEBAR_AREAS.left, render: () => h(WindowChrome, { themeName, recentRows, projectRows, sessionTabs }) })
  registerSidebar(ctx, active, recentRows, projectRows, sessionTabs)
}
