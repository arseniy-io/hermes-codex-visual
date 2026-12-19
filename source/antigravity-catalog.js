import { isAgyGemini } from './model-speed-data.js'

const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const levelSuffix = new RegExp(`-(${levels.join('|')})$`)
const orchestrator = 'gemini-pro-orchestrator'
const modelId = /^[a-z0-9][a-z0-9_.:-]{0,159}$/i
const geminiLevels = new Set(['low', 'medium', 'high', 'xhigh'])

function splitLabel(label) {
  const match = /^(.+?)\s+\(([^()]+)\)$/.exec(label)
  return match ? { name: match[1], variant: match[2] } : { name: label, variant: '' }
}

export function antigravityCatalog(rows) {
  const groups = new Map()
  const byModel = new Map()
  for (const row of rows) {
    const { id, label } = row ?? {}
    if (typeof id !== 'string' || !modelId.test(id) || typeof label !== 'string' || !label.trim() || byModel.has(id)) continue
    const { name, variant } = splitLabel(label.trim())
    const isPlanner = id === orchestrator || id.startsWith(orchestrator + '-')
    const effort = !isPlanner && /^(gemini|claude|gpt-oss)-/.test(id) ? levelSuffix.exec(id)?.[1] : undefined
    const key = isPlanner ? orchestrator : effort ? id.slice(0, -(effort.length + 1)) : id
    if (effort && key.startsWith('gemini-') && (!geminiLevels.has(effort) ||
        (key.includes('flash') && effort === 'xhigh') ||
        (key === 'gemini-3.1-pro' && !['low', 'high'].includes(effort)))) continue
    const title = isPlanner || effort ? name : label.trim()
    const group = groups.get(key) ?? { key, title, kind: isPlanner ? 'planner' : effort ? 'effort' : 'model', choices: [] }
    const choice = { id, label, effort, planner: isPlanner && variant ? variant : null }
    if (effort) {
      group.kind = 'effort'
      group.title = title
    }
    group.choices.push(choice)
    groups.set(key, group)
    byModel.set(id, group)
  }
  for (const group of groups.values()) {
    if (group.kind === 'effort') {
      group.choices = group.choices.filter(choice => choice.effort)
      group.choices.sort((a, b) => levels.indexOf(a.effort) - levels.indexOf(b.effort))
      if (group.key.startsWith('gpt-oss-') && group.choices.length === 1) group.kind = 'model'
    }
    if (!byModel.has(group.key)) byModel.set(group.key, group)
  }
  return { groups: [...groups.values()], byModel }
}

export function antigravityGroup(catalog, model) {
  const exact = catalog?.byModel.get(model)
  if (exact || typeof model !== 'string' || !catalog) return exact
  if (model.startsWith(orchestrator + '-')) return catalog.byModel.get(orchestrator)
  return catalog.byModel.get(model.replace(levelSuffix, ''))
}

export function antigravityFlash(group) {
  return group.kind === 'effort' && (group.key === 'gemini-3.1-pro' ||
    (group.key.startsWith('gemini-') && group.key.includes('flash')))
}

export function antigravityChoice(group, model, effort) {
  if (antigravityFlash(group)) {
    // The installed Flash adapter applies the session effort even for a suffixed model.
    const level = flashEffort(group.key, effort)
    if (level) return group.choices.find(choice => choice.effort === level)
  }
  return group.choices.find(choice => choice.id === model)
}

export function flashEffort(model, effort) {
  if (['none', 'minimal', 'low'].includes(effort)) return 'low'
  if (effort && (/^gemini-3\.1-pro(?:-|$)/.test(model) || ['xhigh', 'max', 'ultra'].includes(effort))) return 'high'
  return effort
}

export function pinnedAntigravityEffort(model) {
  if (typeof model !== 'string' || !/^(gemini|claude|gpt-oss)-/.test(model) || model.includes('flash') ||
      model.startsWith('gemini-3.1-pro') || model.startsWith(orchestrator)) return ''
  const level = levelSuffix.exec(model)?.[1]
  if (!level) return ''
  return level === 'xhigh' ? 'Extra High' : level[0].toUpperCase() + level.slice(1)
}

const fold = value => (value || '').toLowerCase().replace(/[._()\-\s]+/g, ' ').trim()

export function projectAntigravityProvider(provider, catalog, { current, search, favorites, visible }) {
  const nativeModels = provider.models ?? []
  const capabilities = { ...provider.capabilities }
  const bridge = isAgyGemini(provider.slug)
  const query = fold(search)
  const models = []
  for (const group of catalog.groups) {
    // The local Gemini bridge passes the full --model ID to agy. Its
    // configured shortlist omits most levels. Never import other providers.
    if (bridge && !/^gemini-[a-z0-9-]+$/.test(group.key)) continue
    const hasChoice = id => group.choices.some(choice => choice.id === id)
    // Flash uses the native base model with the session's effort setting.
    const nativeBase = nativeModels.includes(group.key) && (hasChoice(group.key) || antigravityFlash(group))
      ? group.key : undefined
    const matches = choice => fold(choice.id).includes(query) || fold(choice.label).includes(query)
    const matching = query && !fold(group.title).includes(query)
      ? group.choices.find(choice => choice.id === current && matches(choice)) ?? group.choices.find(matches)
      : null
    // Hermes pins any missing active ID as another row. Keep that identity
    // until the user switches, but offer only the refreshed group.choices.
    const id = matching?.id ??
      (antigravityGroup(catalog, current) === group ? current : undefined) ??
      favorites.find(hasChoice) ??
      visible.find(hasChoice) ??
      nativeBase ??
      group.choices.find(choice => choice.effort === 'medium')?.id ??
      group.choices[0].id
    const inherited = capabilities[id] ?? capabilities[group.key]
    models.push(id)
    capabilities[id] = { ...inherited, reasoning: group.kind !== 'model' || inherited?.reasoning === true }
    if (group.kind === 'model' && group.choices[0].effort) capabilities[id].reasoning = false
  }
  if (bridge && !models.length) return provider
  return { ...provider, models, capabilities, ...(bridge && provider.featured_models?.length ? { featured_models: models } : {}) }
}
