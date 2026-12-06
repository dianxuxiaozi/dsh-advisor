/**
 * Offline smoke test for the advisor browser half.
 *
 * The real page already provides React, the module loader, and the slot
 * registry, so this test supplies minimal stand-ins and checks what a browser
 * would notice immediately: that every slot registers, that the row and the
 * picker render and talk to the Host routes, and that one `advisor` call shows
 * up in the transcript in its running, settled, expanded, and failed shapes.
 *
 * Run: node test/client-smoke.mjs
 */

import { strict as assert } from 'node:assert'

// ---------------------------------------------------------------- React shim
const Fragment = Symbol('Fragment')

function createElement(type, props, ...children) {
  return { type, props: props ?? {}, children }
}

/**
 * Per-component hook storage: a component's second render must see what the
 * first one set, which is what makes the disclosure toggle testable.
 */
let hookValues = []
let hookCursor = 0
const hookStore = new WeakMap()

/** @param {unknown} initial @returns {[unknown, (next: unknown) => void]} */
function useValue(initial) {
  const index = hookCursor++
  if (index >= hookValues.length) hookValues.push(initial)
  const set = (next) => {
    hookValues[index] = typeof next === 'function' ? next(hookValues[index]) : next
  }
  return [hookValues[index], set]
}

const portals = []
globalThis.document = { body: { nodeName: 'BODY' } }

const react = {
  Fragment,
  createElement,
  useReducer: (_reducer, initial) => useValue(initial),
  useState: (initial) => useValue(initial),
  useRef: (initial) => {
    const index = hookCursor++
    if (index >= hookValues.length) hookValues.push({ current: initial })
    return hookValues[index]
  },
  useEffect: (effect) => {
    effect()
  },
  useMemo: (factory) => factory(),
  useCallback: (fn) => fn,
}

const reactDom = {
  createPortal(node, container) {
    portals.push({ node, container })
    return node
  },
}

/**
 * Render one of the plugin's components with its own persistent hook state.
 * @param {(props: any) => any} Component @param {any} props @returns {any}
 */
function render(Component, props) {
  hookValues = hookStore.get(Component) ?? []
  hookStore.set(Component, hookValues)
  hookCursor = 0
  return Component(props)
}

// ------------------------------------------------------------- loader shim
let factory = null
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      factory = spec.factory
    },
  },
  addEventListener() {},
  removeEventListener() {},
  localStorage: { getItem: () => null, setItem: () => {} },
  innerWidth: 1024,
  innerHeight: 800,
}

// ----------------------------------------------------------------- fetch log
const calls = []
const statePayload = {
  ok: true,
  enabled: true,
  provider: 'magpie',
  model: 'qwenwork/minimax-m4',
  groups: [
    {
      id: 'magpie',
      name: 'Magpie',
      models: [
        { id: 'qwenwork/minimax-m4', name: 'MiniMax-M4 · QwenWork' },
        { id: 'qwenwork/deepseek-flash', name: 'DeepSeek-V4.1-Flash · QwenWork' },
      ],
    },
  ],
}

globalThis.fetch = async (route, init) => {
  calls.push({ route, method: init?.method ?? 'GET', body: init?.body })
  if (route.endsWith('/state')) return { ok: true, status: 200, json: async () => statePayload }
  if (route.endsWith('/select')) {
    const body = JSON.parse(init.body)
    return { ok: true, status: 200, json: async () => ({ ok: true, enabled: true, ...body }) }
  }
  return { ok: true, status: 200, json: async () => ({ ok: true, enabled: false }) }
}

// --------------------------------------------------------------- load module
await import('../client.js')
assert.ok(factory !== null, 'client.js did not register a module factory')

const mod = factory((name) => {
  if (name === 'react') return react
  if (name === 'react-dom') return reactDom
  throw new Error(`unexpected require: ${name}`)
})

assert.equal(mod.name, 'dsh-advisor')
assert.deepEqual(mod.inject, ['slots'])

// ------------------------------------------------------------ apply the ctx
const registered = []
const injected = []
const ZH = {
  label: '顾问',
  off: '关闭',
  offItem: '关闭顾问',
  title: '顾问',
  desc: '选一个模型当顾问。',
  hint: '顾问只在询问时调用。',
  search: '搜索模型或 provider',
  empty: '没有可选的模型。',
  loading: '读取中…',
  reload: '刷新列表',
  failed: '保存失败：{message}',
}

const localeService = {
  register() {
    return () => {}
  },
  bind() {
    return (key, values) => {
      const template = ZH[key] === undefined ? key : ZH[key]
      if (values === undefined) return template
      return String(template).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : String(values[name])))
    }
  },
}

const ctx = {
  effect(effect) {
    return effect()
  },
  get(name) {
    return name === 'locale' ? localeService : undefined
  },
  logger: { warn() {}, info() {} },
  slots: {
    inject(name, callback) {
      injected.push(name)
      callback()
    },
    register(options, component) {
      registered.push({ options, component })
      return () => {}
    },
  },
}

// Cordis throws on a direct read of a service that was not injected; the bundle
// must reach optional services through ctx.get() only.
Object.defineProperty(ctx, 'locale', {
  get() {
    throw new Error('cannot get property "locale" without inject')
  },
})

mod.apply(ctx)

assert.deepEqual(injected, ['conversation.input.model.options', 'shell.overlay', 'tool.call.toolview'])
assert.equal(registered.length, 3)
assert.equal(registered[0].options.id, 'advisor:model')
assert.equal(registered[1].options.id, 'advisor:picker')
assert.equal(registered[2].options.key, 'advisor')

const Row = registered[0].component
const Picker = registered[1].component
const ToolView = registered[2].component

/** Flush pending promise chains. */
const flush = async () => {
  for (let index = 0; index < 5; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

/** @param {any} node @returns {string} all text inside the element tree. */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  // Our own components are plain functions; the browser runs them through React.
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}))
  const children = node.children ?? []
  return children.map(textOf).join('')
}

/** @param {any} node @param {(element: any) => boolean} predicate @returns {any} */
function find(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, predicate)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (typeof node.type === 'function') return find(node.type(node.props ?? {}), predicate)
  if (predicate(node)) return node
  return find(node.children ?? [], predicate)
}

// -------------------------------------------------------------- menu row
const dismissCalls = []
const row = render(Row, { locked: false, dismiss: () => dismissCalls.push(true) })
assert.notEqual(row, null)
assert.ok(textOf(row).includes('顾问'), 'the row does not render its label')

await flush()
const rowAfterLoad = render(Row, { locked: false, dismiss: () => {} })
assert.ok(
  textOf(rowAfterLoad).includes('MiniMax-M4 · QwenWork'),
  `the row does not show the saved advisor: ${textOf(rowAfterLoad)}`,
)

// Open the picker through the row's real click handler, passing the row's
// rectangle the way the browser does — the panel must land there.
const button = find(rowAfterLoad, element => element.type === 'button')
assert.ok(button !== undefined, 'the row renders no button')
button.props.onClick({
  currentTarget: { getBoundingClientRect: () => ({ left: 300, top: 700, bottom: 734, width: 280 }) },
})

const picker = render(Picker, {})
const pickerText = textOf(picker)
assert.ok(pickerText.includes('MiniMax-M4 · QwenWork'), 'the picker does not list the catalog')
assert.ok(pickerText.includes('DeepSeek-V4.1-Flash · QwenWork'), 'the picker lost a model')
assert.ok(pickerText.includes('关闭顾问'), 'the picker has no off action')

// It must read as the composer menu's second level: a menu card anchored to the
// row, not a centred dialog.
const card = find(picker, element => element.props?.className === 'adv-menu')
assert.ok(card !== undefined, 'the picker does not render a menu card')
assert.equal(card.props.role, 'menu', 'the card is not a menu')
assert.ok(String(card.props.style.left).endsWith('px'), 'the card is not positioned horizontally')
assert.ok(String(card.props.style.bottom).endsWith('px'), 'the card is not anchored to the row')
// 1024x800 viewport, row at left 300 / bottom 734 / width 280:
// width = max(280 + 8, 240) capped to 420 -> 288, left = 300 - 4 = 296,
// bottom = 800 - 734 - 4 = 62.
assert.equal(card.props.style.left, '296px', `unexpected left: ${card.props.style.left}`)
assert.equal(card.props.style.width, '288px', `unexpected width: ${card.props.style.width}`)
assert.equal(card.props.style.bottom, '62px', `unexpected bottom: ${card.props.style.bottom}`)

// It must leave the frame: portalled to document.body, like the shipped menu,
// so no ancestor transform or stacking context can move or clip it.
assert.equal(portals.length, 1, 'the picker did not portal exactly once')
assert.equal(portals[0].container, globalThis.document.body, 'the picker was not portalled to document.body')
assert.ok(
  find(portals[0].node, element => element.props?.className === 'adv-scrim') !== undefined,
  'the scrim did not travel with the card',
)
const offRow = find(card, element => element.props?.['role'] === 'menuitemradio')
assert.ok(offRow !== undefined, 'the card has no option rows')
assert.ok(find(card, element => element.props?.['role'] === 'menuitemradio' && element.props['aria-checked'] === 'false') !== undefined)

// Pick the second model: it must post to the select route.
const selectButton = find(picker, element => element.type === 'button' && textOf(element).includes('DeepSeek-V4.1-Flash'))
assert.ok(selectButton !== undefined, 'the second model is not selectable')
selectButton.props.onClick()
await flush()
const select = calls.find(call => call.route.endsWith('/select'))
assert.ok(select !== undefined, 'picking a model did not reach the select route')
assert.deepEqual(JSON.parse(select.body), { provider: 'magpie', model: 'qwenwork/deepseek-flash' })

// The row now shows the new choice without a reload.
const rowAfterSelect = render(Row, { locked: false, dismiss: () => {} })
assert.ok(textOf(rowAfterSelect).includes('DeepSeek-V4.1-Flash'), 'the row did not follow the new selection')

// ------------------------------------------------------- transcript row
// While the advisor is still reading, the row is a live status line.
const running = render(ToolView, {
  phase: 'start',
  block: { callId: 'call-1', argsRaw: '{"focus":"这个补丁会不会漏掉边界"}' },
})
const runningText = textOf(running)
assert.ok(runningText.includes('顾问'), 'the running row lost its title')
assert.ok(runningText.includes('正在复核'), `the running row has no status: ${runningText}`)
assert.ok(runningText.includes('这个补丁会不会漏掉边界'), 'the running row lost the focus')

// Once settled, it names the model and keeps the advice behind a disclosure.
const settledBlock = {
  callId: 'call-1',
  call: { argsRaw: '{"focus":"这个补丁会不会漏掉边界"}' },
  content: [{ type: 'text', text: '会。第 12 行只处理了空数组，没处理 null。' }],
  isError: false,
  meta: { label: 'MiniMax-M4 · QwenWork', provider: 'magpie', model: 'qwenwork/minimax-m4', messages: 12 },
}
const settled = render(ToolView, { phase: 'result', block: settledBlock })
const settledText = textOf(settled)
assert.ok(settledText.includes('MiniMax-M4 · QwenWork'), `the settled row does not name the model: ${settledText}`)
assert.ok(settledText.includes('这个补丁会不会漏掉边界'), 'the settled row lost the focus')
assert.ok(!settledText.includes('没处理 null'), 'the advice should stay collapsed until asked')

// Expanding the row reveals the advice.
const head = find(settled, element => element.type === 'button')
assert.ok(head !== undefined, 'the settled row is not expandable')
head.props.onClick()
const expanded = render(ToolView, { phase: 'result', block: settledBlock })
const expandedText = textOf(expanded)
assert.ok(expandedText.includes('没处理 null'), `the advice did not expand: ${expandedText}`)
assert.ok(expandedText.includes('焦点：'), 'the expanded advice lost the focus line')

// A failed call reads as an error instead of advice.
const failed = render(ToolView, {
  phase: 'result',
  block: {
    callId: 'call-2',
    call: { argsRaw: '{}' },
    content: [{ type: 'text', text: '顾问模型调用失败：timeout' }],
    isError: true,
    error: { name: 'Error', code: 'advisor-failed' },
  },
})
const failedText = textOf(failed)
assert.ok(failedText.includes('顾问模型调用失败'), `the failed row lost its reason: ${failedText}`)
const failedSummary = find(failed, element => typeof element.props?.className === 'string' && element.props.className.includes('adv-tool-error'))
assert.ok(failedSummary !== undefined, 'the failed row is not styled as an error')

console.log('advisor client smoke test: ok')
console.log(`  slots: ${injected.join(', ')}`)
console.log(`  routes hit: ${calls.map(call => `${call.method} ${call.route}`).join(' | ')}`)