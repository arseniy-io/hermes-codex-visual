// Extracted from Codex Desktop 26.1117.4957.0: O5Ra formats a GPT display name.
export function codexModelName(value) {
  if (typeof value !== 'string' || !value.trimStart().toLowerCase().startsWith('gpt')) return value
  const separator = /^gpt-\d/iu.test(value.trimStart()) ? ' ' : '-'
  return value.split(/(\s+)/).map(word => word.trim().length === 0 ? word : word.split('-').map((part, index) =>
    part.toLowerCase() === 'gpt' ? 'GPT' : part.toLowerCase() === 'oai' ? 'OAI' :
      index > 0 && part.length > 0 ? part[0].toUpperCase() + part.slice(1) : part,
  ).join(separator).replace(/^GPT (?=\d)/u, 'GPT-')).join('')
}

const antigravityProviders = new Set(['antigravity-oauth', 'agy-oauth', 'google-antigravity'])

// Named Hermes custom providers use both forms in the picker and session.
export function isAgyGemini(slug) {
  return slug === 'agy-gemini' || slug === 'custom:agy-gemini'
}

export function isAntigravityProvider(slug) {
  return antigravityProviders.has(slug) || isAgyGemini(slug)
}

// Only known Kimi IDs. Aggregators have their own rules for thinking.
// https://www.kimi.com/code/docs/en/kimi-code/models
const kimiCodeModels = new Map([
  ['k3', 'K3'], ['k3-256k', 'K3 256K'], ['k3.1-pro', 'K3.1 Pro'],
  ['k3.1-pro-highspeed', 'K3.1 Pro Highspeed'], ['kimi-for-coding', 'K2.8 Preview'],
  ['kimi-for-coding-highspeed', 'K2.7 Code Highspeed'],
])
const kimiApiModels = new Set(['kimi-k3', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed'])
export function kimiCodeName(provider, model) {
  if ((provider === 'kimi-coding' || provider === 'kimi-coding-cn') && kimiApiModels.has(model)) {
    return 'Kimi ' + kimiCodeModels.get(model.slice(5))
  }
  return provider === 'kimi-coding' ? kimiCodeModels.get(model) : undefined
}
export const kimiCodeEfforts = new Set(['low', 'high', 'max'])

export function kimiCodeReasoning(provider, model) {
  if ((provider === 'kimi-coding' || provider === 'kimi-coding-cn') && kimiApiModels.has(model)) return 'required'
  if (provider !== 'kimi-coding') return ''
  if (model === 'kimi-for-coding-highspeed') return 'fixed'
  // K2.8 can answer without thinking. On K3 that would change the served
  // model; K3.1 Pro rejects the request instead.
  if (model === 'kimi-for-coding') return 'toggle'
  return kimiCodeModels.has(model) ? 'required' : ''
}

// Keep the checkmark and pill in sync with Hermes' KIMI_K3_OVERRIDES,
// including presets inherited from an earlier model.
export function kimiCodeEffort(value) {
  if (value === 'minimal') return 'low'
  if (value === 'medium') return 'high'
  if (value === 'xhigh' || value === 'ultra') return 'max'
  return value
}

export function providerName(value) {
  if (typeof value !== 'string') return value
  if (isAgyGemini(value.trim().toLowerCase())) return 'Gemini'
  if (/^(?:chatgpt or codex subscription|openai-codex)$/i.test(value.trim())) return 'GPT'
  if (/^(?:kimi\s*\/\s*kimi coding plan|kimi coding plan|kimi-coding)$/i.test(value.trim())) return 'Kimi'
  if (isAntigravityProvider(value.trim().toLowerCase()) ||
      /^google antigravity(?: \(oauth\))?$/i.test(value.trim())) return 'Google Antigravity'
  return value
}

// The native Hermes label changes when the selected session's tier changes.
export function modelLabel(value) {
  if (typeof value !== 'string') return null
  const match = value.match(/^(.*?)\s+·\s+(Ultrafast|Fast)$/i)
  return { name: codexModelName(match ? match[1] : value), speed: match ? match[2].toLowerCase() : '' }
}

const effortLabels = new Map([
  ['minimal', 'Minimal'], ['min', 'Minimal'], ['минимально', 'Minimal'], ['минимальное', 'Minimal'],
  ['low', 'Low'], ['низкое', 'Low'], ['лёгкое', 'Low'],
  ['med', 'Medium'], ['medium', 'Medium'], ['среднее', 'Medium'],
  ['high', 'High'], ['высокое', 'High'],
  ['xhigh', 'Extra High'], ['extra high', 'Extra High'], ['очень высокое', 'Extra High'],
  ['max', 'Max'], ['максимум', 'Max'], ['ultra', 'Ultra'], ['ультра', 'Ultra'],
])

export function compactEffort(value) {
  const label = value.split('→', 1)[0]
  return effortLabels.get(label.toLowerCase()) || label
}

export function effortMenuLabel(value) {
  const label = value.replace(/ \((?:на этом маршруте отправляется [^()]+|sends [^()]+ on this route)\)$/iu, '')
  const prefix = label.match(/^([^:]+:\s*)(.*)$/u)
  return prefix ? prefix[1] + compactEffort(prefix[2]) : compactEffort(label)
}

// Only a model from the owning gateway's current catalog can offer choices.
// Old gateways have no effort metadata. A failed refresh must not reuse a grant.
export function codexChoices(provider, model, failed = false) {
  if (!failed && !provider?.hcv_catalog) return null
  const ready = !failed && provider?.hcv_catalog === 'ready'
  const caps = ready && provider.capabilities?.[model]
  const entry = ready && provider.hcv_efforts?.[model]
  const levels = Array.isArray(entry?.levels) ? entry.levels : []
  return {
    levels, fallback: levels.includes(entry?.default) ? entry.default : levels[0],
    off: caps?.can_disable_reasoning === true,
    fast: caps?.fast === true, ultrafast: caps?.ultrafast === true,
  }
}

export function availableEffort(choices, requested, wire) {
  if (!choices) return requested
  if (choices.off && requested === 'none') return 'none'
  if (choices.levels.includes(wire)) return wire
  return choices.levels.includes(requested) ? requested : choices.fallback
}
