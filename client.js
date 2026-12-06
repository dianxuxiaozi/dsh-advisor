/**
 * Advisor — browser half.
 *
 * Adds one row to the composer's model menu (`conversation.input.model.options`,
 * after the model and reasoning rows): which model the advisor is, or 关闭. The
 * row opens a picker in `shell.overlay` that lists every provider and model the
 * Host advertises, plus 关闭顾问.
 *
 * The Host half owns the truth: this file only reads `/api/dsh-advisor/state`
 * and posts a selection to `/api/dsh-advisor/select` or `/api/dsh-advisor/off`.
 */
(() => {
  try {
    window.__ModuleLoader__.load({
      id: 'dsh-advisor',
      factory: (require) => {
        var module = { exports: {} }
        var exports = module.exports
        Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

        var react = require('react')
        var h = react.createElement

        /** Only the slot registry is required; everything else is looked up lazily. */
        var inject = ['slots']

        var STATE_ROUTE = 'api/dsh-advisor/state'
        var SELECT_ROUTE = 'api/dsh-advisor/select'
        var OFF_ROUTE = 'api/dsh-advisor/off'
        var LOCALE_NS = 'advisor'

        var ZH = {
          label: '顾问',
          off: '关闭',
          offItem: '关闭顾问',
          title: '顾问',
          desc: '选一个模型当顾问。主模型在关键决定、连续两次失败、或准备交差前，会把整段对话交给它复核，再按它的判断继续。',
          hint: '顾问只在你或主模型主动询问时调用，不参与日常回复。',
          search: '搜索模型或 provider',
          empty: '没有可选的模型。',
          loading: '读取中…',
          none: '这个环境没有可用的模型服务。',
          reload: '刷新列表',
          failed: '保存失败：{message}',
          unavailable: '顾问当前不可用。',
        }

        var EN = {
          label: 'Advisor',
          off: 'Off',
          offItem: 'Turn advisor off',
          title: 'Advisor',
          desc: 'Pick a second model. At a key decision, after two failed attempts, or before handing in a result, the main model hands it the whole conversation and continues with its judgement.',
          hint: 'The advisor is consulted only when the main model or you ask it, never for routine replies.',
          search: 'Search models or providers',
          empty: 'No selectable models.',
          loading: 'Loading…',
          none: 'This environment has no model service.',
          reload: 'Reload list',
          failed: 'Could not save: {message}',
          unavailable: 'The advisor is unavailable.',
        }

        /** The client Context, captured in apply(). */
        var host = null

        /** @param {string} key @param {object} [values] @returns {string} */
        function translate(key, values) {
          var table = ZH[key] === undefined ? key : ZH[key]
          if (values === undefined) return table
          return String(table).replace(/\{(\w+)\}/g, function (match, name) {
            return values[name] === undefined ? match : String(values[name])
          })
        }

        /** @param {unknown} error @returns {string} */
        function messageOf(error) {
          return error instanceof Error ? error.message : String(error)
        }

        // ---------------------------------------------------------------
        // Shared state: the row and the overlay are separate slot entries.
        // ---------------------------------------------------------------
        var listeners = new Set()
        var state = {
          loaded: false,
          busy: false,
          open: false,
          query: '',
          enabled: false,
          provider: '',
          model: '',
          groups: [],
          message: null,
          error: null,
        }

        /** @param {object} patch @returns {void} */
        function setState(patch) {
          state = Object.assign({}, state, patch)
          listeners.forEach(function (notify) { notify() })
        }

        /** @returns {object} the current store value; re-renders on every write. */
        function useAdvisorState() {
          var pair = react.useReducer(function (count) { return count + 1 }, 0)
          var force = pair[1]
          react.useEffect(function () {
            listeners.add(force)
            return function () { listeners.delete(force) }
          }, [force])
          return state
        }

        /** @param {any[]} groups @returns {object | undefined} the group holding the chosen provider. */
        function groupOf(groups, provider) {
          for (var index = 0; index < groups.length; index += 1) {
            if (groups[index].id === provider) return groups[index]
          }
          return undefined
        }

        /** @param {any[]} groups @param {string} provider @param {string} model @returns {string} */
        function describeSelection(groups, provider, model) {
          var group = groupOf(groups, provider)
          var name = model
          if (group !== undefined) {
            for (var index = 0; index < group.models.length; index += 1) {
              if (group.models[index].id === model) name = group.models[index].name
            }
          }
          if (group === undefined) return name
          return name + ' · ' + group.name
        }

        // ---------------------------------------------------------------
        // Host routes
        // ---------------------------------------------------------------
        /** @param {string} route @param {object} [body] @returns {Promise<object>} */
        async function postJson(route, body) {
          var response = await fetch(route, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body === undefined ? {} : body),
          })
          var payload = null
          try {
            payload = await response.json()
          } catch (error) {
            payload = null
          }
          if (!response.ok || (payload !== null && payload.ok === false)) {
            var reason = payload !== null && typeof payload.message === 'string'
              ? payload.message
              : 'HTTP ' + response.status
            throw new Error(reason)
          }
          return payload === null ? {} : payload
        }

        /** @returns {void} read the saved choice and the catalog. */
        function loadAdvisor() {
          if (state.busy) return
          setState({ busy: true, error: null })
          fetch(STATE_ROUTE, { method: 'GET' })
            .then(function (response) {
              if (!response.ok) throw new Error('HTTP ' + response.status)
              return response.json()
            })
            .then(function (payload) {
              setState({
                loaded: true,
                busy: false,
                enabled: payload !== null && payload.enabled === true,
                provider: payload !== null && typeof payload.provider === 'string' ? payload.provider : '',
                model: payload !== null && typeof payload.model === 'string' ? payload.model : '',
                groups: payload !== null && Array.isArray(payload.groups) ? payload.groups : [],
                message: payload !== null && typeof payload.message === 'string' ? payload.message : null,
              })
            })
            .catch(function (error) {
              setState({ loaded: true, busy: false, error: messageOf(error) })
            })
        }

        /** @param {string} provider @param {string} model @returns {void} */
        function selectAdvisor(provider, model) {
          setState({ busy: true, error: null })
          postJson(SELECT_ROUTE, { provider: provider, model: model })
            .then(function (payload) {
              setState({
                busy: false,
                open: false,
                enabled: payload.enabled === true,
                provider: typeof payload.provider === 'string' ? payload.provider : provider,
                model: typeof payload.model === 'string' ? payload.model : model,
              })
            })
            .catch(function (error) {
              setState({ busy: false, error: translate('failed', { message: messageOf(error) }) })
            })
        }

        /** @returns {void} switch the advisor off, keeping the picked model. */
        function turnOff() {
          setState({ busy: true, error: null })
          postJson(OFF_ROUTE)
            .then(function (payload) {
              setState({ busy: false, open: false, enabled: payload.enabled === true })
            })
            .catch(function (error) {
              setState({ busy: false, error: translate('failed', { message: messageOf(error) }) })
            })
        }

        /** @returns {void} open the picker over the composer. */
        function openPicker() {
          setState({ open: true, query: '', error: null })
          if (!state.loaded) loadAdvisor()
        }

        // ---------------------------------------------------------------
        // Markup
        // ---------------------------------------------------------------
        var CSS = [
          '.adv-cell{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:auto;',
          'min-width:100%;height:34px;padding:0 8px;border:none;border-radius:var(--dsw-radius-md);',
          'background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;',
          'cursor:pointer;text-align:left;outline:none;font-family:inherit}',
          '.adv-cell:disabled{opacity:.55;cursor:default}',
          '.adv-cell:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}',
          '@media (hover:hover){.adv-cell:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}}',
          '.adv-cell-label{flex:0 0 auto;white-space:nowrap}',
          '.adv-cell-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;',
          'white-space:nowrap;text-align:right;color:var(--dsw-alias-label-tertiary)}',
          '.adv-cell-chevron{flex:0 0 auto;width:12px;height:12px;color:var(--dsw-alias-menu-icon,var(--dsw-alias-label-tertiary))}',
          '.adv-backdrop{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;',
          'justify-content:center;background:rgba(0,0,0,.42);pointer-events:auto}',
          '.adv-card{width:460px;max-width:calc(100vw - 32px);padding:18px;border-radius:14px;',
          'background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);',
          'border:1px solid var(--dsw-alias-border-l1);box-shadow:0 18px 48px rgba(0,0,0,.32);',
          'font-size:13px;line-height:1.5;font-family:inherit}',
          '.adv-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:0 0 6px}',
          '.adv-title{font-size:15px;font-weight:600;margin:0}',
          '.adv-desc{margin:0 0 12px;color:var(--dsw-alias-label-secondary);font-size:12.5px}',
          '.adv-search{width:100%;box-sizing:border-box;height:32px;padding:0 10px;border-radius:8px;',
          'border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);',
          'color:var(--dsw-alias-label-primary);font-size:13px;outline:none;margin:0 0 10px;font-family:inherit}',
          '.adv-search:focus{border-color:var(--dsw-alias-brand-primary)}',
          '.adv-list{max-height:320px;overflow:auto;margin:0 -4px;padding:0 4px}',
          '.adv-group{margin:8px 0 2px;padding:0 4px;color:var(--dsw-alias-label-secondary);font-size:11px;',
          'letter-spacing:.04em;text-transform:uppercase}',
          '.adv-item{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;',
          'min-height:32px;padding:6px 8px;border:none;border-radius:8px;background:transparent;',
          'color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.3;cursor:pointer;',
          'text-align:left;font-family:inherit}',
          '.adv-item:disabled{opacity:.55;cursor:default}',
          '@media (hover:hover){.adv-item:not(:disabled):hover{background:var(--dsw-alias-bg-layer-2)}}',
          '.adv-item-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}',
          '.adv-item-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
          '.adv-item-detail{color:var(--dsw-alias-label-tertiary);font-size:11.5px;overflow:hidden;',
          'text-overflow:ellipsis;white-space:nowrap}',
          '.adv-check{flex:0 0 auto;color:var(--dsw-alias-brand-primary);font-size:12px}',
          '.adv-note{margin:10px 0 0;color:var(--dsw-alias-label-tertiary);font-size:11.5px}',
          '.adv-error{margin:10px 0 0;color:var(--dsw-alias-state-error-primary);font-size:12.5px}',
          '.adv-empty{margin:8px 0;color:var(--dsw-alias-label-tertiary);font-size:12.5px}',
          '.adv-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:14px}',
          '.adv-btn{height:30px;padding:0 12px;border-radius:8px;font-size:12.5px;cursor:pointer;',
          'border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);',
          'font-family:inherit}',
          '.adv-btn:disabled{opacity:.55;cursor:default}',
          '.adv-btn-ghost{border-color:transparent;color:var(--dsw-alias-label-secondary);padding:0 6px}',
          '@media (hover:hover){.adv-btn-ghost:not(:disabled):hover{color:var(--dsw-alias-label-primary)}}',
          // Transcript row for one advisor consultation.
          '.adv-tool{display:flex;flex-direction:column;gap:0;margin:2px 0}',
          '.adv-tool-head{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;',
          'padding:4px 6px;border:none;border-radius:8px;background:transparent;cursor:pointer;',
          'color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:18px;text-align:left;',
          'font-family:inherit;outline:none}',
          '.adv-tool-head:disabled{cursor:default}',
          '@media (hover:hover){.adv-tool-head:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}}',
          '.adv-tool-head:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}',
          '.adv-tool-icon{flex:0 0 auto;display:inline-flex;width:14px;height:14px;',
          'color:var(--dsw-alias-brand-primary)}',
          '.adv-tool-title{flex:0 0 auto;color:var(--dsw-alias-label-primary);font-weight:500}',
          '.adv-tool-dot{flex:0 0 auto;width:5px;height:5px;border-radius:50%;',
          'background:var(--dsw-alias-brand-primary);animation:adv-pulse 1.1s ease-in-out infinite}',
          '@keyframes adv-pulse{0%,100%{opacity:.25}50%{opacity:1}}',
          '.adv-tool-summary{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;',
          'white-space:nowrap;color:var(--dsw-alias-label-secondary)}',
          '.adv-tool-error{color:var(--dsw-alias-state-error-primary)}',
          '.adv-tool-chev{flex:0 0 auto;width:12px;height:12px;color:var(--dsw-alias-label-tertiary);',
          'transition:transform .15s ease}',
          '.adv-tool-chev.is-open{transform:rotate(90deg)}',
          '.adv-tool-body{margin:2px 0 6px 20px;padding:8px 10px;border-radius:8px;',
          'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);',
          'font-size:12.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;',
          'max-height:320px;overflow:auto}',
          '.adv-tool-focus{display:block;margin:0 0 6px;color:var(--dsw-alias-label-secondary);font-size:12px}',
        ].join('')

        function IconChevronRight(props) {
          return h('svg', {
            className: props.className === undefined ? 'adv-cell-chevron' : props.className,
            width: props.size,
            height: props.size,
            viewBox: '0 0 16 16',
            fill: 'none',
            'aria-hidden': 'true',
          }, h('path', {
            d: 'M6 3.5 10.5 8 6 12.5',
            stroke: 'currentColor',
            strokeWidth: 1.5,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }))
        }

        /** The model-menu row. */
        function AdvisorRow(props) {
          var snapshot = useAdvisorState()
          react.useEffect(function () {
            if (!snapshot.loaded) loadAdvisor()
          }, [snapshot.loaded])
          var value = snapshot.enabled && snapshot.model !== ''
            ? describeSelection(snapshot.groups, snapshot.provider, snapshot.model)
            : translate('off')
          var disabled = props !== null && props !== undefined && props.locked === true
          return h(react.Fragment, null,
            h('style', { key: 'style' }, CSS),
            h('button', {
              key: 'button',
              type: 'button',
              role: 'menuitem',
              className: 'adv-cell',
              title: translate('title'),
              'aria-label': translate('label') + ': ' + value,
              disabled: disabled,
              onClick: function () {
                if (props !== null && props !== undefined && typeof props.dismiss === 'function') props.dismiss()
                openPicker()
              },
            },
            h('span', { className: 'adv-cell-label' }, translate('label')),
            h('span', { className: 'adv-cell-value' }, value),
            h(IconChevronRight, { size: 12 })))
        }

        /** One selectable model row. */
        function ModelOption(props) {
          var active = props.active
          var detail = props.model.detail
          return h('button', {
            type: 'button',
            className: 'adv-item',
            disabled: props.busy,
            onClick: props.onPick,
          },
          h('span', { className: 'adv-item-main' },
            h('span', { className: 'adv-item-name' }, props.model.name),
            h('span', { className: 'adv-item-detail' }, detail === undefined ? props.groupName : props.groupName + ' · ' + detail)),
          active ? h('span', { className: 'adv-check', 'aria-hidden': 'true' }, '✓') : null)
        }

        /** The picker overlay. */
        function AdvisorPicker() {
          var snapshot = useAdvisorState()
          var inputRef = react.useRef(null)
          react.useEffect(function () {
            if (!snapshot.open) return undefined
            function onKey(event) {
              if (event.key !== 'Escape') return
              setState({ open: false, error: null })
            }
            window.addEventListener('keydown', onKey)
            return function () { window.removeEventListener('keydown', onKey) }
          }, [snapshot.open])
          react.useEffect(function () {
            if (snapshot.open && inputRef.current !== null) {
              try {
                inputRef.current.focus()
              } catch (error) {
                /* focus is a convenience only */
              }
            }
          }, [snapshot.open])
          if (!snapshot.open) return null

          var query = snapshot.query.trim().toLowerCase()
          var groups = []
          for (var index = 0; index < snapshot.groups.length; index += 1) {
            var group = snapshot.groups[index]
            var models = []
            for (var m = 0; m < group.models.length; m += 1) {
              var model = group.models[m]
              if (query === '') models.push(model)
              else if (
                String(model.name).toLowerCase().indexOf(query) >= 0
                || String(model.id).toLowerCase().indexOf(query) >= 0
                || String(group.name).toLowerCase().indexOf(query) >= 0
                || String(group.id).toLowerCase().indexOf(query) >= 0
              ) models.push(model)
            }
            if (models.length > 0) groups.push({ id: group.id, name: group.name, models: models })
          }

          var body = []
          if (snapshot.busy && !snapshot.loaded) {
            body.push(h('p', { key: 'loading', className: 'adv-empty' }, translate('loading')))
          } else if (groups.length === 0) {
            body.push(h('p', { key: 'empty', className: 'adv-empty' },
              snapshot.message !== null ? snapshot.message : translate('empty')))
          } else {
            for (var g = 0; g < groups.length; g += 1) {
              var current = groups[g]
              body.push(h('div', { key: 'g:' + current.id, className: 'adv-group' }, current.name))
              for (var k = 0; k < current.models.length; k += 1) {
                var entry = current.models[k]
                body.push(h(ModelOption, {
                  key: 'm:' + current.id + '/' + entry.id,
                  model: entry,
                  groupName: current.name,
                  active: snapshot.enabled && snapshot.provider === current.id && snapshot.model === entry.id,
                  busy: snapshot.busy,
                  onPick: function (provider, model) {
                    return function () { selectAdvisor(provider, model) }
                  }(current.id, entry.id),
                }))
              }
            }
          }

          return h('div', {
            className: 'adv-backdrop',
            onMouseDown: function (event) {
              if (event.target === event.currentTarget) setState({ open: false, error: null })
            },
          },
          h('div', {
            className: 'adv-card',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': translate('title'),
          },
          h('style', null, CSS),
          h('div', { className: 'adv-head' },
            h('h2', { className: 'adv-title' }, translate('title')),
            h('button', {
              type: 'button',
              className: 'adv-btn adv-btn-ghost',
              disabled: snapshot.busy,
              onClick: function () { loadAdvisor() },
            }, translate('reload'))),
          h('p', { className: 'adv-desc' }, translate('desc')),
          h('input', {
            ref: inputRef,
            className: 'adv-search',
            type: 'text',
            value: snapshot.query,
            placeholder: translate('search'),
            spellCheck: false,
            onChange: function (event) { setState({ query: event.target.value }) },
          }),
          h('div', { className: 'adv-list' }, body),
          snapshot.error === null ? null : h('p', { className: 'adv-error', role: 'alert' }, snapshot.error),
          h('p', { className: 'adv-note' }, translate('hint')),
          h('div', { className: 'adv-foot' },
            h('button', {
              type: 'button',
              className: 'adv-btn',
              disabled: snapshot.busy || !snapshot.enabled,
              onClick: function () { turnOff() },
            }, translate('offItem')),
            h('button', {
              type: 'button',
              className: 'adv-btn adv-btn-ghost',
              disabled: snapshot.busy,
              onClick: function () { setState({ open: false, error: null }) },
            }, '关闭'))))
        }

        /** The mark used by the transcript row: two consult bubbles. */
        function IconAdvisorBubbles() {
          return h('svg', {
            className: 'adv-tool-icon',
            width: 14,
            height: 14,
            viewBox: '0 0 16 16',
            fill: 'none',
            'aria-hidden': 'true',
          },
          h('rect', {
            x: 1.4, y: 2.4, width: 8.4, height: 6.2, rx: 1.8,
            stroke: 'currentColor', strokeWidth: 1.3,
          }),
          h('path', { d: 'M4.3 8.4 3.1 10.6l2.7-1.3', fill: 'currentColor' }),
          h('rect', { x: 7.2, y: 7.3, width: 7.4, height: 5.6, rx: 1.7, fill: 'currentColor' }))
        }

        /** @param {string} text @returns {string} */
        function firstLine(text) {
          var cut = text.indexOf('\n')
          return cut === -1 ? text : text.slice(0, cut)
        }

        /**
         * One `advisor` call in the transcript: a running row that says the
         * advisor is reading, then the settled row with the model it asked and
         * the advice behind a disclosure.
         * @param {any} props the `tool.call.toolview` owner props.
         * @returns {any} the row, or its row plus expanded advice.
         */
        function AdvisorToolView(props) {
          var block = props !== null && props !== undefined && props.block !== null && props.block !== undefined
            ? props.block
            : {}
          var settled = props !== null && props !== undefined && props.phase === 'result'
          var pair = react.useState(false)
          var open = pair[0]
          var setOpen = pair[1]

          var argsRaw = settled
            ? (block.call !== null && block.call !== undefined && typeof block.call.argsRaw === 'string' ? block.call.argsRaw : '')
            : (typeof block.argsRaw === 'string' ? block.argsRaw : '')
          var focus = ''
          if (argsRaw !== '') {
            try {
              var parsed = JSON.parse(argsRaw)
              if (parsed !== null && typeof parsed === 'object' && typeof parsed.focus === 'string') focus = parsed.focus.trim()
            } catch (error) {
              /* arguments still streaming */
            }
          }

          var meta = settled && block.meta !== null && typeof block.meta === 'object' ? block.meta : null
          var label = meta !== null && typeof meta.label === 'string' ? meta.label : ''
          var advice = ''
          if (settled && Array.isArray(block.content)) {
            var parts = []
            for (var index = 0; index < block.content.length; index += 1) {
              var part = block.content[index]
              if (part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
                parts.push(part.text)
              }
            }
            advice = parts.join('\n').trim()
          }
          var failed = settled && block.isError === true
          var errorCode = failed && block.error !== null && block.error !== undefined
            ? [block.error.name, block.error.code].filter(function (value) { return value !== undefined && value !== '' }).join(': ')
            : ''

          var summary
          if (failed) summary = firstLine(advice !== '' ? advice : (errorCode !== '' ? errorCode : '调用失败'))
          else if (!settled) summary = focus !== '' ? '正在复核 · ' + focus : '正在复核…'
          else summary = [label, focus].filter(function (value) { return value !== '' }).join(' · ') || '已复核'

          var canExpand = advice !== ''
          var head = h('button', {
            type: 'button',
            className: 'adv-tool-head',
            disabled: !canExpand,
            'aria-expanded': canExpand ? (open ? 'true' : 'false') : undefined,
            onClick: function () {
              if (canExpand) setOpen(!open)
            },
          },
          h(IconAdvisorBubbles),
          h('span', { className: 'adv-tool-title' }, translate('label')),
          settled ? null : h('span', { className: 'adv-tool-dot', 'aria-hidden': 'true' }),
          h('span', { className: failed ? 'adv-tool-summary adv-tool-error' : 'adv-tool-summary' }, summary),
          canExpand ? h(IconChevronRight, { size: 12, className: open ? 'adv-tool-chev is-open' : 'adv-tool-chev' }) : null)

          var body = open && canExpand
            ? h('div', { className: 'adv-tool-body' },
              focus !== '' ? h('span', { className: 'adv-tool-focus' }, '焦点：' + focus) : null,
              advice)
            : null

          return h(react.Fragment, null,
            h('style', { key: 'style' }, CSS),
            h('div', { className: 'adv-tool', key: 'row' }, head, body))
        }

        /**
         * Register both entries, each inside `slots.inject` so a declaration
         * that activates later still receives it.
         * @param {object} ctx client root Context.
         */
        function apply(ctx) {
          host = ctx
          try {
            // Cordis throws on `ctx.locale` unless `locale` is injected, so the
            // optional service is read through ctx.get() and the bundle stays
            // loadable in a profile whose locale plugin is absent.
            var locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
            if (locale !== undefined && locale !== null
              && typeof locale.register === 'function' && typeof locale.bind === 'function') {
              try {
                ctx.effect(function () {
                  var disposers = [
                    locale.register(LOCALE_NS, 'zh', ZH),
                    locale.register(LOCALE_NS, 'en', EN),
                  ]
                  return function () {
                    for (var index = 0; index < disposers.length; index += 1) {
                      try {
                        disposers[index]()
                      } catch (error) {
                        /* keep releasing the rest */
                      }
                    }
                  }
                }, 'advisor: locale dictionaries')
                translate = locale.bind(LOCALE_NS)
              } catch (error) {
                console.warn('[advisor] locale registration failed:', error)
              }
            }
            ctx.slots.inject('conversation.input.model.options', function () {
              return ctx.slots.register({
                name: 'conversation.input.model.options',
                id: 'advisor:model',
                order: 60,
              }, AdvisorRow)
            })
            ctx.slots.inject('shell.overlay', function () {
              return ctx.slots.register({
                name: 'shell.overlay',
                id: 'advisor:picker',
                order: 320,
              }, AdvisorPicker)
            })
            ctx.slots.inject('tool.call.toolview', function () {
              return ctx.slots.register({
                name: 'tool.call.toolview',
                key: 'advisor',
              }, AdvisorToolView)
            })
          } catch (error) {
            console.warn('[advisor] activation failed:', error)
            throw error
          }
        }

        exports.name = 'dsh-advisor'
        exports.inject = inject
        exports.apply = apply
        return module.exports
      },
    })
  } catch (error) {
    console.warn('[advisor] client runtime error:', error)
  }
})()