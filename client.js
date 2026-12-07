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

        /**
         * The shipped model menu portals its own card to `document.body`; ours
         * does the same so no ancestor of the frame (transform, filter, contain,
         * overflow, or a lower stacking context) can offset or clip it. A
         * profile without react-dom degrades to in-place rendering.
         */
        var createPortal = null
        try {
          var reactDom = require('react-dom')
          if (reactDom !== null && reactDom !== undefined && typeof reactDom.createPortal === 'function') {
            createPortal = reactDom.createPortal
          }
        } catch (error) {
          createPortal = null
        }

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
          loadFailed: '读不到顾问状态：{message}。插件可能没在运行，点右上角刷新重试。',
          loading: '读取中…',
          none: '这个环境没有可用的模型服务。',
          reload: '刷新列表',
          failed: '保存失败：{message}',
          effort: '推理等级',
          effortDefault: '默认',
          effortUnsupported: '这个模型不支持推理等级。',
          effortConfigOnly: '推理等级由插件的 reasoningEffort 配置决定，当前：{name}。',
          effortNoModel: '先选一个顾问模型。',
          effortModelDefault: '模型默认：{name}',          unavailable: '顾问当前不可用。',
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
          loadFailed: 'Could not read the advisor state: {message}. The plugin may not be running; use Reload above.',
          loading: 'Loading…',
          none: 'This environment has no model service.',
          reload: 'Reload list',
          failed: 'Could not save: {message}',
          effort: 'Reasoning effort',
          effortDefault: 'Default',
          effortUnsupported: 'This model takes no reasoning effort.',
          effortConfigOnly: 'Reasoning effort comes from the plugin config (reasoningEffort); now: {name}.',
          effortNoModel: 'Pick an advisor model first.',
          effortModelDefault: 'Model default: {name}',          unavailable: 'The advisor is unavailable.',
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
          effort: '',
          efforts: [],
          defaultEffort: '',
          groups: [],
          message: null,
          error: null,
          /** Which pane the picker shows: the model list or that model's efforts. */
          pane: 'models',
          /** Rect of the menu row that opened the picker; null centres the panel. */
          anchor: null,
        }

        /** @param {any[]} groups @param {string} provider @param {string} model @returns {object | undefined} */
        function modelOf(groups, provider, model) {
          var group = groupOf(groups, provider)
          if (group === undefined) return undefined
          for (var index = 0; index < group.models.length; index += 1) {
            if (group.models[index].id === model) return group.models[index]
          }
          return undefined
        }

        /** @param {object | undefined} model @returns {any[]} the efforts it offers. */
        function effortsFor(model) {
          return model !== undefined && Array.isArray(model.efforts) ? model.efforts : []
        }

        /** @param {string} effort @param {any[]} efforts @returns {string} the effort's display name. */
        function effortName(effort, efforts) {
          for (var index = 0; index < efforts.length; index += 1) {
            if (efforts[index].id === effort) return efforts[index].name
          }
          return effort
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
                effort: payload !== null && typeof payload.effort === 'string' ? payload.effort : '',
                efforts: payload !== null && Array.isArray(payload.efforts) ? payload.efforts : [],
                defaultEffort: payload !== null && typeof payload.defaultEffort === 'string' ? payload.defaultEffort : '',
                groups: payload !== null && Array.isArray(payload.groups) ? payload.groups : [],
                message: payload !== null && typeof payload.message === 'string' ? payload.message : null,
              })
            })
            .catch(function (error) {
              // A failed read must stay retryable: leaving `loaded` false makes
              // the next open ask again instead of caching an empty catalog.
              setState({
                loaded: false,
                busy: false,
                groups: [],
                error: translate('loadFailed', { message: messageOf(error) }),
              })
            })
        }

        /**
         * Save the selection. A model change and an effort change are the same
         * request: the Host keeps the effort only when that model offers it.
         * @param {string} provider @param {string} model @param {string} [effort]
         * @returns {void}
         */
        function selectAdvisor(provider, model, effort) {
          setState({ busy: true, error: null })
          postJson(SELECT_ROUTE, {
            provider: provider,
            model: model,
            ...(typeof effort === 'string' ? { effort: effort } : {}),
          })
            .then(function (payload) {
              setState({
                busy: false,
                open: false,
                pane: 'models',
                enabled: payload.enabled === true,
                provider: typeof payload.provider === 'string' ? payload.provider : provider,
                model: typeof payload.model === 'string' ? payload.model : model,
                effort: typeof payload.effort === 'string' ? payload.effort : '',
                efforts: Array.isArray(payload.efforts) ? payload.efforts : [],
                defaultEffort: typeof payload.defaultEffort === 'string' ? payload.defaultEffort : '',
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

        /**
         * Open the picker where the row was. The panel is positioned from the
         * row's own rectangle so it lands in the same place as the composer's
         * model menu and reads as that menu's second level.
         * @param {object | null} anchor `{ left, bottom, top, width }` in CSS pixels.
         * @returns {void}
         */
        function openPicker(anchor) {
          setState({ open: true, query: '', error: null, pane: 'models', anchor: anchor === undefined ? null : anchor })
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
          // The picker is the composer model menu's second level: same card, same rows.
          '.adv-scrim{position:fixed;inset:0;z-index:1099;pointer-events:auto;background:transparent;',
          'backdrop-filter:none;}',
          '.adv-menu{box-sizing:border-box;position:fixed;z-index:1100;pointer-events:auto;display:flex;flex-direction:column;',
          'overflow:hidden;padding:4px;border:0;border-radius:var(--dsw-radius-lg,12px);',
          'background:var(--dsw-alias-bg-layer-1);background-color:var(--dsw-alias-bg-layer-1);',
          'color:var(--dsw-alias-label-primary);backdrop-filter:none;',
          '--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);',
          'box-shadow:var(--dsw-elevation-prominent,0 18px 48px rgba(0,0,0,.32));',
          'font-family:inherit;font-size:13px}',
          '.adv-menu-cap{display:flex;align-items:center;justify-content:space-between;gap:6px;',
          'padding:6px 7px 2px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
          '.adv-menu-reload{padding:0;border:none;background:transparent;color:inherit;',
          'font:inherit;font-size:11px;cursor:pointer}',
          '.adv-menu-searchrow{position:relative;flex-shrink:0;margin:2px 0 3px}',
          '.adv-menu-search{box-sizing:border-box;width:100%;height:auto;padding:5px 7px;border:0;',
          'border-radius:var(--dsw-radius-md);background:transparent;color:inherit;',
          'font-family:inherit;font-size:12px;line-height:normal;outline:none}',
          '.adv-menu-search::placeholder{color:var(--dsw-alias-label-caption)}',
          '.adv-menu-list{min-height:0;overflow-x:hidden;overflow-y:auto}',
          '.adv-menu-group{padding:6px 7px 2px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
          '.adv-menu-row{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:auto;',
          'min-width:100%;min-height:34px;padding:5px 7px;border:none;border-radius:var(--dsw-radius-md);',
          'outline:none;background:transparent;color:inherit;font-family:inherit;font-size:13px;',
          'text-align:left;cursor:pointer}',
          '.adv-menu-row:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}',
          '.adv-menu-row:focus-visible,.adv-menu-row.is-active:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
          '@media (hover:hover){.adv-menu-row:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}}',
          '.adv-menu-copy{display:flex;flex:1;flex-direction:column;min-width:0}',
          '.adv-menu-name{overflow:hidden;font-size:13px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}',
          '.adv-menu-sub{overflow:hidden;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:15px;',
          'text-overflow:ellipsis;white-space:nowrap}',
          '.adv-menu-check{display:grid;place-items:center;flex:0 0 14px;color:var(--dsw-alias-label-primary)}',
          '.adv-menu-check svg{width:14px;height:14px}',
          '.adv-menu-note{padding:4px 7px 2px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}',
          '.adv-menu-error{margin:2px 3px 3px;padding:6px 7px;border-radius:var(--dsw-radius-md);',
          'background:var(--dsw-alias-interactive-bg-hover-danger,var(--dsw-alias-bg-layer-2));',
          'color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px}',
          '.adv-menu-empty{padding:8px 7px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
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
          var selected = modelOf(snapshot.groups, snapshot.provider, snapshot.model)
          var selectedEfforts = Array.isArray(snapshot.efforts) ? snapshot.efforts : []
          var value = snapshot.enabled && snapshot.model !== ''
            ? [
              describeSelection(snapshot.groups, snapshot.provider, snapshot.model),
              snapshot.effort !== '' ? effortName(snapshot.effort, selectedEfforts) : '',
            ].filter(function (part) { return part !== '' }).join(' · ')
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
              onClick: function (event) {
                var anchor = null
                try {
                  var rect = event.currentTarget.getBoundingClientRect()
                  anchor = { left: rect.left, bottom: rect.bottom, top: rect.top, width: rect.width }
                } catch (error) {
                  anchor = null
                }
                if (props !== null && props !== undefined && typeof props.dismiss === 'function') props.dismiss()
                openPicker(anchor)
              },
            },
            h('span', { className: 'adv-cell-label' }, translate('label')),
            h('span', { className: 'adv-cell-value' }, value),
            h(IconChevronRight, { size: 12 })))
        }

        /** One check mark, matching the model menu's trailing selection marker. */
        function IconCheck() {
          return h('svg', {
            width: 14,
            height: 14,
            viewBox: '0 0 16 16',
            fill: 'none',
            'aria-hidden': 'true',
          }, h('path', {
            d: 'M3.2 8.4 6.3 11.4 12.8 4.9',
            stroke: 'currentColor',
            strokeWidth: 1.6,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }))
        }

        /** One row of the picker; the same rhythm as the model menu's options. */
        function IconMenuRow(props) {
          return h('button', {
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': props.active ? 'true' : 'false',
            className: props.highlighted ? 'adv-menu-row is-active' : 'adv-menu-row',
            disabled: props.busy,
            title: props.model === undefined ? undefined : props.model.name,
            onMouseMove: props.onHover,
            onFocus: props.onHover,
            onClick: props.onPick,
          },
          h('span', { className: 'adv-menu-copy' },
            h('span', { className: 'adv-menu-name' }, props.label),
            props.sub === undefined ? null : h('span', { className: 'adv-menu-sub' }, props.sub)),
          h('span', { className: 'adv-menu-check' }, props.active ? h(IconCheck) : null))
        }

        /** The picker panel, drawn where the composer's model menu was. */
        function AdvisorPicker() {
          var snapshot = useAdvisorState()
          var inputRef = react.useRef(null)
          var cardRef = react.useRef(null)
          var pair = react.useState(-1)
          var highlight = pair[0]
          var setHighlight = pair[1]

          react.useEffect(function () {
            if (!snapshot.open) return undefined
            function onKey(event) {
              if (event.key === 'Escape') {
                event.preventDefault()
                setState({ open: false, error: null })
              }
            }
            window.addEventListener('keydown', onKey)
            return function () { window.removeEventListener('keydown', onKey) }
          }, [snapshot.open])

          react.useEffect(function () {
            if (!snapshot.open) return
            var target = inputRef.current !== null && inputRef.current !== undefined
              ? inputRef.current
              : (cardRef.current !== null && cardRef.current !== undefined ? cardRef.current : null)
            if (target === null) return
            try {
              target.focus()
            } catch (error) {
              /* focus is a convenience only */
            }
          }, [snapshot.open])

          if (!snapshot.open) return null

          var query = snapshot.query.trim().toLowerCase()
          var modelCount = 0
          for (var gi = 0; gi < snapshot.groups.length; gi += 1) modelCount += snapshot.groups[gi].models.length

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

          // A flat action list drives both rendering and arrow-key navigation.
          var actions = [{ kind: 'off' }]
          for (var g = 0; g < groups.length; g += 1) {
            for (var k = 0; k < groups[g].models.length; k += 1) {
              actions.push({ kind: 'model', provider: groups[g].id, model: groups[g].models[k], groupName: groups[g].name })
            }
          }

          function activate(actionIndex) {
            var action = actions[actionIndex]
            if (action === undefined) return
            if (action.kind === 'off') turnOff()
            else selectAdvisor(action.provider, action.model.id)
          }

          function onKeyDown(event) {
            if (snapshot.pane !== 'models') {
              if (event.key === 'Enter' && highlight >= 0) {
                event.preventDefault()
                if (highlight === 0) selectAdvisor(snapshot.provider, snapshot.model, '')
                else if (currentEfforts[highlight - 1] !== undefined) {
                  selectAdvisor(snapshot.provider, snapshot.model, currentEfforts[highlight - 1].id)
                }
              }
              return
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              var step = event.key === 'ArrowDown' ? 1 : -1
              var next = highlight < 0 ? (step > 0 ? 0 : actions.length - 1) : highlight + step
              if (next < 0) next = actions.length - 1
              if (next >= actions.length) next = 0
              setHighlight(next)
              return
            }
            if (event.key === 'Enter' && highlight >= 0) {
              event.preventDefault()
              activate(highlight)
            }
          }

          var anchor = snapshot.anchor
          var cardStyle
          if (anchor !== null && anchor !== undefined) {
            var viewportWidth = window.innerWidth || 1024
            var viewportHeight = window.innerHeight || 768
            var width = Math.min(Math.max(anchor.width + 8, 240), 420, viewportWidth - 24)
            var left = Math.min(Math.max(12, anchor.left - 4), Math.max(12, viewportWidth - width - 12))
            var bottom = Math.max(12, viewportHeight - anchor.bottom - 4)
            var maxHeight = Math.min(360, Math.max(180, anchor.bottom - 24))
            cardStyle = { left: left + 'px', bottom: bottom + 'px', width: width + 'px', maxHeight: maxHeight + 'px' }
          } else {
            cardStyle = {
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: '380px',
              maxWidth: 'calc(100vw - 32px)',
              maxHeight: '60vh',
            }
          }

          var body = []
          var currentModel = modelOf(snapshot.groups, snapshot.provider, snapshot.model)
          var currentEfforts = Array.isArray(snapshot.efforts) ? snapshot.efforts : []
          var currentEffortLabel = snapshot.effort === ''
            ? translate('effortDefault')
            : effortName(snapshot.effort, currentEfforts)

          body.push(h('div', { className: 'adv-menu-cap', key: 'cap' },
            snapshot.pane === 'effort'
              ? h('button', {
                type: 'button',
                className: 'adv-menu-reload',
                disabled: snapshot.busy,
                onClick: function () { setState({ pane: 'models', query: '' }) },
              }, '‹ ' + translate('effort'))
              : h('span', null, translate('title')),
            snapshot.pane === 'models' && !snapshot.busy
              ? h('button', {
                type: 'button',
                className: 'adv-menu-reload',
                disabled: snapshot.busy,
                onClick: function () { loadAdvisor() },
              }, translate('reload'))
              : null))

          if (snapshot.pane === 'models' && modelCount > 10) {
            body.push(h('div', { className: 'adv-menu-searchrow', key: 'search' },
              h('input', {
                ref: inputRef,
                className: 'adv-menu-search',
                type: 'text',
                role: 'searchbox',
                value: snapshot.query,
                placeholder: translate('search'),
                spellCheck: false,
                onChange: function (event) { setState({ query: event.target.value }); setHighlight(-1) },
              })))
          }

          if (snapshot.error !== null) {
            body.push(h('div', { className: 'adv-menu-error', key: 'err', role: 'alert' }, snapshot.error))
          }

          if (snapshot.pane === 'effort') {
            // The advisor's own reasoning level, mirroring the composer's row.
            var effortList = []
            if (currentModel === undefined) {
              effortList.push(h('div', { className: 'adv-menu-empty', key: 'nomodel' }, translate('effortNoModel')))
            } else if (currentEfforts.length === 0) {
              effortList.push(h('div', { className: 'adv-menu-empty', key: 'noeffort' }, snapshot.effort === ''
                ? translate('effortUnsupported')
                : translate('effortConfigOnly', { name: snapshot.effort })))
            } else {
              effortList.push(h(IconMenuRow, {
                key: 'default',
                label: translate('effortDefault'),
                sub: currentModel.defaultEffort === undefined
                  ? undefined
                  : translate('effortModelDefault', { name: effortName(currentModel.defaultEffort, currentEfforts) }),
                active: snapshot.effort === '',
                busy: snapshot.busy,
                highlighted: highlight === 0,
                onHover: function () { setHighlight(0) },
                onPick: function () { selectAdvisor(snapshot.provider, snapshot.model, '') },
              }))
              for (var e = 0; e < currentEfforts.length; e += 1) {
                var level = currentEfforts[e]
                var levelIndex = e + 1
                effortList.push(h(IconMenuRow, {
                  key: 'effort:' + level.id,
                  label: level.name,
                  active: snapshot.effort === level.id,
                  busy: snapshot.busy,
                  highlighted: highlight === levelIndex,
                  onHover: function (position) {
                    return function () { setHighlight(position) }
                  }(levelIndex),
                  onPick: function (id) {
                    return function () { selectAdvisor(snapshot.provider, snapshot.model, id) }
                  }(level.id),
                }))
              }
            }
            body.push(h('div', { className: 'adv-menu-list', key: 'efforts' }, effortList))

            var effortSurface = h(react.Fragment, null,
              h('style', { key: 'style' }, CSS),
              h('div', {
                key: 'scrim',
                className: 'adv-scrim',
                onMouseDown: function () { setState({ open: false, error: null }) },
              }),
              h('div', {
                key: 'menu',
                ref: cardRef,
                className: 'adv-menu',
                role: 'menu',
                tabIndex: -1,
                'aria-label': translate('effort'),
                style: cardStyle,
                onKeyDown: onKeyDown,
                onMouseDown: function (event) { event.stopPropagation() },
              }, body))
            if (createPortal !== null && typeof document !== 'undefined' && document.body !== null) {
              try {
                return createPortal(effortSurface, document.body)
              } catch (error) {
                /* fall through */
              }
            }
            return effortSurface
          }

          var list = []
          if (snapshot.busy && !snapshot.loaded) {
            list.push(h('div', { className: 'adv-menu-empty', key: 'loading' }, translate('loading')))
          } else {
            list.push(h(IconMenuRow, {
              key: 'off',
              label: translate('offItem'),
              active: !snapshot.enabled,
              busy: snapshot.busy,
              highlighted: highlight === 0,
              onHover: function () { setHighlight(0) },
              onPick: function () { turnOff() },
            }))
            // The advisor's reasoning level, offered only when its model has any.
            if (snapshot.enabled) {
              list.push(h('button', {
                key: 'effort-cell',
                type: 'button',
                role: 'menuitem',
                className: 'adv-menu-row',
                disabled: snapshot.busy,
                onClick: function () {
                  setHighlight(0)
                  setState({ pane: 'effort', error: null })
                },
              },
              h('span', { className: 'adv-menu-copy' },
                h('span', { className: 'adv-menu-name' }, translate('effort'))),
              h('span', { className: 'adv-menu-sub' }, currentEffortLabel),
              h(IconChevronRight, { size: 12 })))
            }
            if (groups.length === 0) {
              list.push(h('div', { className: 'adv-menu-empty', key: 'empty' },
                snapshot.message !== null ? snapshot.message : translate('empty')))
            }
            var actionIndex = 1
            for (var g2 = 0; g2 < groups.length; g2 += 1) {
              var current = groups[g2]
              list.push(h('div', { className: 'adv-menu-group', key: 'g:' + current.id }, current.name))
              for (var k2 = 0; k2 < current.models.length; k2 += 1) {
                var entry = current.models[k2]
                var thisIndex = actionIndex
                actionIndex += 1
                list.push(h(IconMenuRow, {
                  key: 'm:' + current.id + '/' + entry.id,
                  label: entry.name,
                  sub: entry.detail,
                  model: entry,
                  active: snapshot.enabled && snapshot.provider === current.id && snapshot.model === entry.id,
                  busy: snapshot.busy,
                  highlighted: highlight === thisIndex,
                  onHover: function (position) {
                    return function () { setHighlight(position) }
                  }(thisIndex),
                  onPick: function (position) {
                    return function () { activate(position) }
                  }(thisIndex),
                }))
              }
            }
          }

          body.push(h('div', { className: 'adv-menu-list', key: 'list' }, list))

          var surface = h(react.Fragment, null,
            h('style', { key: 'style' }, CSS),
            h('div', {
              key: 'scrim',
              className: 'adv-scrim',
              onMouseDown: function () { setState({ open: false, error: null }) },
            }),
            h('div', {
              key: 'menu',
              ref: cardRef,
              className: 'adv-menu',
              role: 'menu',
              tabIndex: -1,
              'aria-label': translate('title'),
              style: cardStyle,
              onKeyDown: onKeyDown,
              onMouseDown: function (event) { event.stopPropagation() },
            }, body))

          if (createPortal !== null && typeof document !== 'undefined' && document.body !== null) {
            try {
              return createPortal(surface, document.body)
            } catch (error) {
              /* fall through to in-place rendering */
            }
          }
          return surface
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