/* =========================================================================
   editor.js - 请求编辑器 + 标签页管理
   ========================================================================= */
const Editor = (() => {

  let suppressSync = false;

  /* ==================================================================
     标签页
     ================================================================== */
  function current() {
    return Store.state.tabs.find((t) => t.id === Store.state.activeTabId) || null;
  }
  const currentReq = () => { const t = current(); return (t && !t.flowId) ? t.draft : null; };
  const currentRefId = () => { const t = current(); return t ? t.refId : null; };

  /**
   * 取请求的「最新数据」：
   * 编辑器改的是标签页里的草稿（tab.draft），集合节点只有在点「保存」后才会同步。
   * 所以右键菜单（复制为 cURL / 导出请求 / 定时任务 / 创建副本）必须走这里，
   * 否则拿到的是没同步的旧节点，看起来就是「空的」。
   */
  function liveReq(idOrNode) {
    const id = typeof idOrNode === 'string' ? idOrNode : (idOrNode && idOrNode.id);
    const node = typeof idOrNode === 'string' ? (Store.findRequest(id) || null) : (idOrNode || null);
    if (id) {
      const tab = Store.state.tabs.find((t) => t.refId === id);
      if (tab && tab.draft && tab.draft.type !== 'flow') return tab.draft;
    }
    return node;
  }

  /** 该请求是否有编辑区里未保存的修改 */
  function isDirty(idOrNode) {
    const id = typeof idOrNode === 'string' ? idOrNode : (idOrNode && idOrNode.id);
    if (!id) return false;
    const tab = Store.state.tabs.find((t) => t.refId === id);
    return !!(tab && tab.dirty);
  }

  function openRequest(refId) {
    const node = Store.findRequest(refId);
    if (!node) return;
    const exist = Store.state.tabs.find((t) => t.refId === refId);
    if (exist) {
      Store.state.activeTabId = exist.id;
    } else {
      const tab = { id: U.uid('tab'), refId, draft: U.clone(node), dirty: false };
      Store.state.tabs.push(tab);
      Store.state.activeTabId = tab.id;
    }
    Store.save();
    renderTabs();
    renderCurrent();
    Tree.render();
  }

  function newTab(seed) {
    const draft = seed || Store.newRequest('未命名请求');
    const tab = { id: U.uid('tab'), refId: null, draft, dirty: true };
    Store.state.tabs.push(tab);
    Store.state.activeTabId = tab.id;
    Store.save();
    renderTabs();
    renderCurrent();
    if (typeof Flow !== 'undefined' && Flow.renderCurrent) Flow.renderCurrent();
  }

  function openFromHistory(h) {
    const req = Store.newRequest(h.name || h.url);
    req.method = h.method;
    const parts = U.splitUrl(h.url || '');
    req.url = parts.base;
    req.params = U.parseQuery(parts.query);
    if (h.snapshot) Object.assign(req, U.clone(h.snapshot), { id: req.id });
    newTab(req);
  }

  async function closeTab(tabId, { silent = false } = {}) {
    const idx = Store.state.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const tab = Store.state.tabs[idx];
    if (tab.dirty && !silent) {
      const ok = await UI.confirm(`「${tab.draft.name}」还没保存，确定关闭吗？`,
        { title: '未保存的修改', okText: '直接关闭', danger: true });
      if (!ok) return;
    }
    const curIdx = Store.state.tabs.findIndex((t) => t.id === tabId);
    if (curIdx < 0) return;
    Store.state.tabs.splice(curIdx, 1);
    if (Store.state.activeTabId === tabId) {
      const next = Store.state.tabs[curIdx] || Store.state.tabs[curIdx - 1];
      Store.state.activeTabId = next ? next.id : null;
    }
    Store.save();
    renderTabs();
    renderCurrent();
    if (Flow && Flow.renderCurrent) Flow.renderCurrent();
    Tree.render();
  }

  function closeTabsByRef(rootId, ids) {
    const set = new Set(ids || [rootId]);
    Store.state.tabs = Store.state.tabs.filter((t) => !t.refId || !set.has(t.refId));
    if (!Store.state.tabs.some((t) => t.id === Store.state.activeTabId)) {
      Store.state.activeTabId = Store.state.tabs.length ? Store.state.tabs[0].id : null;
    }
    renderTabs();
    renderCurrent();
    if (typeof Flow !== 'undefined' && Flow.renderCurrent) Flow.renderCurrent();
  }

  /* ------------------------------------------------------------------
     标签页右键菜单：关闭 / 关闭其他 / 关闭左侧 / 关闭右侧 / 关闭全部
     ------------------------------------------------------------------ */
  function showTabMenu(e, tab) {
    if (e && e.preventDefault) e.preventDefault();
    // 必须阻止冒泡：modal.js 在 document 上监听 contextmenu 会立刻把菜单藏掉
    if (e && e.stopPropagation) e.stopPropagation();

    const tabs = Store.state.tabs.slice();
    const idx = tabs.findIndex((t) => t.id === tab.id);
    if (idx < 0) return;
    const leftIds = new Set(tabs.slice(0, idx).map((t) => t.id));
    const rightIds = new Set(tabs.slice(idx + 1).map((t) => t.id));

    UI.contextMenu(e.clientX, e.clientY, [
      { label: '关闭', shortcut: 'Ctrl+W', action: () => closeTab(tab.id) },
      {
        label: '关闭其他标签', disabled: tabs.length <= 1,
        action: () => closeTabsWhere((t) => t.id !== tab.id, '关闭其他')
      },
      {
        label: '关闭左侧标签', disabled: leftIds.size === 0,
        action: () => closeTabsWhere((t) => leftIds.has(t.id), '关闭左侧')
      },
      {
        label: '关闭右侧标签', disabled: rightIds.size === 0,
        action: () => closeTabsWhere((t) => rightIds.has(t.id), '关闭右侧')
      },
      '-',
      { label: '关闭全部标签', action: () => closeTabsWhere(() => true, '关闭全部') }
    ]);
  }

  /** 批量关闭后该激活谁：优先右邻，其次左邻；当前没被关就保持不变 */
  function pickActiveAfterClose(before, closedIds, activeId) {
    const closed = closedIds instanceof Set ? closedIds : new Set(closedIds || []);
    const remain = before.filter((t) => !closed.has(t.id));
    if (!remain.length) return null;
    if (remain.some((t) => t.id === activeId)) return activeId;
    const idx = before.findIndex((t) => t.id === activeId);
    if (idx >= 0) {
      for (let i = idx + 1; i < before.length; i++) if (!closed.has(before[i].id)) return before[i].id;
      for (let i = idx - 1; i >= 0; i--) if (!closed.has(before[i].id)) return before[i].id;
    }
    return remain[0].id;
  }

  /**
   * 纯数据操作：按条件删除标签（不渲染、不弹窗）。
   * 返回 { removed, activeId }，调用方负责写回 activeTabId 并重绘。
   */
  function removeTabsWhere(pred, activeId) {
    const before = Store.state.tabs.slice();
    const targets = before.filter(pred);
    if (!targets.length) return { removed: 0, activeId };
    const closed = new Set(targets.map((t) => t.id));
    for (let i = Store.state.tabs.length - 1; i >= 0; i--) {
      if (closed.has(Store.state.tabs[i].id)) Store.state.tabs.splice(i, 1);
    }
    return { removed: targets.length, activeId: pickActiveAfterClose(before, closed, activeId) };
  }

  /**
   * 批量关闭标签：未保存的只确认一次（不是每个都弹一个框）。
   * 关完若当前标签被关掉，优先激活右侧最近的幸存者，没有则激活左侧。
   */
  async function closeTabsWhere(pred, label) {
    const targets = Store.state.tabs.filter(pred);
    if (!targets.length) {
      UI.toast('没有可关闭的标签', 'warn', 1600);
      return 0;
    }

    const dirty = targets.filter((t) => t.dirty);
    if (dirty.length) {
      const names = dirty.slice(0, 3).map((t) => (t.draft && t.draft.name) || '未命名').join('、');
      const ok = await UI.confirm(
        `将关闭 ${targets.length} 个标签，其中 ${dirty.length} 个有未保存的修改` +
        `（${names}${dirty.length > 3 ? ' 等' : ''}）。确定直接关闭吗？`,
        { title: '未保存的修改', okText: '直接关闭', danger: true }
      );
      if (!ok) return 0;
    }

    const { removed, activeId } = removeTabsWhere(pred, Store.state.activeTabId);
    Store.state.activeTabId = activeId;

    Store.save();
    renderTabs();
    renderCurrent();
    if (Flow && Flow.renderCurrent) Flow.renderCurrent();
    Tree.render();
    UI.toast(`已关闭 ${targets.length} 个标签（${label}）`, 'ok', 1800);
    return targets.length;
  }

  function renderTabs() {
    const box = U.$('#tabs');
    box.innerHTML = '';
    for (const tab of Store.state.tabs) {
      const active = tab.id === Store.state.activeTabId;
      const isFlow = !!tab.flowId;
      const title = isFlow ? tab.draft.name : (tab.draft.name || tab.draft.url || '未命名请求');
      const node = U.el('div', {
        class: 'tab' + (active ? ' active' : ''),
        title: title,
        onClick: () => { Store.state.activeTabId = tab.id; Store.save(); renderTabs(); renderCurrent(); Flow && Flow.renderCurrent && Flow.renderCurrent(); Tree.render(); },
        onMousedown: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(tab.id); } },
        onContextMenu: (e) => showTabMenu(e, tab)
      }, [
        isFlow
          ? U.el('span', { class: 'tab-method flow-icon', text: '流程' })
          : U.el('span', { class: 'tab-method ' + U.methodClass(tab.draft.method), text: tab.draft.method }),
        U.el('span', { class: 'tab-title', text: tab.draft.name || '未命名' }),
        tab.dirty ? U.el('span', { class: 'tab-dirty', title: '未保存' }) : null,
        U.el('button', {
          class: 'tab-close', text: '×',
          onClick: (e) => { e.stopPropagation(); closeTab(tab.id); }
        })
      ]);
      box.appendChild(node);
    }
  }

  function markDirty() {
    const t = current();
    if (!t) return;
    if (!t.dirty) { t.dirty = true; renderTabs(); }
    Store.save();
  }

  /* ==================================================================
     KV 表格
     ================================================================== */
  function renderKV(container, list, opts, onChange) {
    const o = Object.assign({ desc: true, fileType: false, kPlaceholder: '键', vPlaceholder: '值' }, opts || {});
    container.innerHTML = '';

    const head = U.el('div', { class: 'kv-head' }, [
      U.el('div', { class: 'kv-check' }),
      U.el('div', { class: 'kv-k', text: 'KEY' }),
      U.el('div', { class: 'kv-v', text: 'VALUE' }),
      o.desc ? U.el('div', { class: 'kv-d', text: '说明' }) : null,
      U.el('div', { class: 'kv-x' })
    ]);
    container.appendChild(head);

    const commit = () => { onChange(list); };

    const buildRow = (item, index, isPlaceholder) => {
      const row = U.el('div', { class: 'kv-row' + (isPlaceholder ? ' placeholder' : '') });

      const chk = U.el('input', { type: 'checkbox' });
      chk.checked = item.enabled !== false;
      chk.disabled = isPlaceholder;
      chk.addEventListener('change', () => { item.enabled = chk.checked; commit(); });
      row.appendChild(U.el('div', { class: 'kv-check' }, [chk]));

      const mkInput = (field, ph) => {
        const inp = U.el('input', { type: 'text', value: item[field] ?? '', placeholder: ph, spellcheck: 'false' });
        inp.addEventListener('input', () => {
          item[field] = inp.value;
          if (isPlaceholder && (item.key || item.value)) {
            item.enabled = true;
            list.push(item);
            commit();
            rerender(true, field, inp.selectionStart);
          } else {
            commit();
          }
        });
        return inp;
      };

      row.appendChild(U.el('div', { class: 'kv-k' }, [mkInput('key', o.kPlaceholder)]));

      const vCell = U.el('div', { class: 'kv-v', style: 'display:flex;align-items:center' });
      if (o.fileType && item.type === 'file') {
        vCell.appendChild(U.el('span', {
          style: 'flex:1;padding:0 9px;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#5c5c5c',
          text: item.src || '未选择文件', title: item.src || ''
        }));
        vCell.appendChild(U.el('button', {
          class: 'kv-file-btn', text: '选择文件',
          onClick: async () => {
            const r = await window.api.openDialog({ properties: ['openFile'] });
            if (r.ok) { item.src = r.path; commit(); rerender(); }
          }
        }));
      } else {
        vCell.appendChild(mkInput('value', o.vPlaceholder));
      }
      if (o.fileType) {
        const sel = U.el('select', { class: 'kv-type-select' }, [
          U.el('option', { value: 'text', text: 'Text' }),
          U.el('option', { value: 'file', text: 'File' })
        ]);
        sel.value = item.type || 'text';
        sel.addEventListener('change', () => {
          item.type = sel.value;
          if (isPlaceholder) { item.enabled = true; list.push(item); }
          commit();
          rerender();
        });
        vCell.appendChild(sel);
      }
      row.appendChild(vCell);

      if (o.desc) row.appendChild(U.el('div', { class: 'kv-d' }, [mkInput('desc', '说明')]));

      row.appendChild(U.el('div', { class: 'kv-x' }, [
        isPlaceholder ? U.el('span') : U.el('button', {
          class: 'kv-del', text: '×', title: '删除这一行',
          onClick: () => { list.splice(index, 1); commit(); rerender(); }
        })
      ]));

      return row;
    };

    list.forEach((item, i) => container.appendChild(buildRow(item, i, false)));
    const ph = { key: '', value: '', desc: '', enabled: true, type: 'text' };
    container.appendChild(buildRow(ph, -1, true));

    function rerender(focusLast, field, caret) {
      renderKV(container, list, o, onChange);
      if (focusLast) {
        const rows = container.querySelectorAll('.kv-row');
        const target = rows[list.length - 1];
        if (target) {
          const sel = field === 'value' ? '.kv-v input' : field === 'desc' ? '.kv-d input' : '.kv-k input';
          const inp = target.querySelector(sel);
          if (inp) { inp.focus(); if (caret != null) inp.setSelectionRange(caret, caret); }
        }
      }
    }
  }

  /* ==================================================================
     渲染当前请求
     ================================================================== */
  function renderCurrent() {
    const tab = current();
    const isFlowTab = tab && tab.flowId;
    const req = currentReq();
    U.$('#welcome').hidden = !!(req || isFlowTab);
    U.$('#reqArea').hidden = !req;
    U.$('#flowArea').hidden = !isFlowTab;
    if (isFlowTab) { if (typeof Scheduler !== 'undefined') Scheduler.showLog(null); return; }
    if (!req) { if (typeof Scheduler !== 'undefined') Scheduler.showLog(null); return; }

    suppressSync = true;
    U.$('#methodSelect').value = req.method || 'GET';
    U.$('#urlInput').value = req.url || '';
    U.$('#reqName').value = req.name || '';
    syncUrlHighlight();
    suppressSync = false;

    renderParams();
    renderHeaders();
    renderAuth();
    renderBody();
    renderSettings();
    updateCounts();
    Response.restore(current());
    if (typeof Scheduler !== 'undefined') Scheduler.showLog(req);
  }

  function updateCounts() {
    const req = currentReq();
    if (!req) return;
    const n = (arr) => (arr || []).filter((i) => i.enabled !== false && i.key).length;
    const set = (id, v) => { U.$(id).textContent = v ? String(v) : ''; };
    set('#cntParams', n(req.params) + n(req.pathVars));
    set('#cntHeaders', n(req.headers));
    const b = req.body || {};
    set('#cntBody', b.mode && b.mode !== 'none' ? '●' : '');
    const authOn = req.auth && req.auth.type !== 'none';
    set('#cntAuth', authOn ? '●' : '');
  }

  /* --------------------------- URL ↔ Params --------------------------- */
  function syncUrlHighlight() {
    const input = U.$('#urlInput');
    const hl = U.$('#urlHighlight');
    hl.innerHTML = Vars.highlightHtml(input.value, Store.activeEnv());
    hl.scrollLeft = input.scrollLeft;
  }

  function onUrlInput() {
    if (suppressSync) return;
    const req = currentReq();
    if (!req) return;
    const raw = U.$('#urlInput').value;
    const parts = U.splitUrl(raw);
    req.url = parts.base + (parts.hash || '');

    // query → params 表（保留已有行的说明与勾选状态）
    const parsed = U.parseQuery(parts.query);
    const old = req.params || [];
    req.params = parsed.map((p) => {
      const prev = old.find((x) => x.key === p.key);
      return { key: p.key, value: p.value, desc: prev ? prev.desc : '', enabled: prev ? prev.enabled !== false : true };
    });
    // 保留被禁用的旧参数（它们不在 URL 里）
    for (const o of old) {
      if (o.enabled === false && o.key && !req.params.some((p) => p.key === o.key)) req.params.push(o);
    }

    detectPathVars(req);
    renderParams();
    updateCounts();
    syncUrlHighlight();
    markDirty();
  }

  /* --------------------------- URL 变量补全 --------------------------- */
  const suggestState = { open: false, items: [], tokenStart: -1, activeIdx: 0 };

  function updateUrlSuggest() {
    const input = U.$('#urlInput');
    const box = U.$('#urlSuggest');
    if (!input || !box) return;
    const pos = input.selectionStart;
    const before = input.value.slice(0, pos);
    const m = /\{\{([^{}]*)$/.exec(before);
    if (!m) { closeUrlSuggest(); return; }
    const filter = m[1].toLowerCase();
    const vars = Vars.list(Store.activeEnv()).filter((v) => v.enabled !== false && v.key.toLowerCase().includes(filter));
    if (!vars.length) { closeUrlSuggest(); return; }
    suggestState.open = true;
    suggestState.items = vars;
    suggestState.tokenStart = m.index;
    suggestState.activeIdx = 0;
    renderUrlSuggest(box, vars);
  }

  function renderUrlSuggest(box, vars) {
    box.innerHTML = '';
    box.hidden = false;
    vars.forEach((v, i) => {
      const item = U.el('div', { class: 'url-suggest-item' + (i === 0 ? ' active' : '') }, [
        U.el('span', { class: 'us-scope', text: v.scope }),
        U.el('span', { class: 'us-key', text: v.key }),
        U.el('span', { class: 'us-val', text: String(v.value != null ? v.value : '') })
      ]);
      item.addEventListener('mousedown', (e) => { e.preventDefault(); });
      item.addEventListener('mouseenter', () => { suggestState.activeIdx = i; highlightSuggest(box); });
      item.addEventListener('click', () => chooseUrlSuggest(i));
      box.appendChild(item);
    });
  }

  function highlightSuggest(box) {
    Array.prototype.forEach.call(box.children, (c, i) => c.classList.toggle('active', i === suggestState.activeIdx));
  }

  function closeUrlSuggest() {
    const box = U.$('#urlSuggest');
    if (box) { box.hidden = true; box.innerHTML = ''; }
    suggestState.open = false;
    suggestState.items = [];
    suggestState.tokenStart = -1;
    suggestState.activeIdx = 0;
  }

  function chooseUrlSuggest(i) {
    const v = suggestState.items[i];
    if (!v) { closeUrlSuggest(); return; }
    const input = U.$('#urlInput');
    const pos = input.selectionStart;
    const before = input.value.slice(0, suggestState.tokenStart);
    const after = input.value.slice(pos);
    const insert = '{{' + v.key + '}}';
    input.value = before + insert + after;
    const caret = (before + insert).length;
    input.setSelectionRange(caret, caret);
    closeUrlSuggest();
    input.dispatchEvent(new Event('input'));
  }

  /** 完整 URL：含启用中的 Params（变量已解析），用于「地址栏全选复制」；出错则退回原 URL */
  function fullUrlOf(req) {
    if (!req) return '';
    const raw = req.url || '';
    try {
      const built = Http.build(req, Store.activeEnv());
      const u = built && built.config && built.config.url;
      if (u) return u;
    } catch (_) { /* 下面手工拼一份兜底 */ }
    const q = U.buildQuery((req.params || []).filter((p) => p.enabled !== false && p.key));
    if (!q) return raw;
    return U.splitUrl(raw).base + '?' + q;
  }

  function onUrlKeydown(e) {
    if (suggestState.open && suggestState.items.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); suggestState.activeIdx = (suggestState.activeIdx + 1) % suggestState.items.length; highlightSuggest(U.$('#urlSuggest')); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); suggestState.activeIdx = (suggestState.activeIdx - 1 + suggestState.items.length) % suggestState.items.length; highlightSuggest(U.$('#urlSuggest')); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); chooseUrlSuggest(suggestState.activeIdx); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeUrlSuggest(); return; }
    }
    // Ctrl+C：地址栏只显示 base，参数在下面的表格里 —— 全选复制时补成完整 URL
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      const input = U.$('#urlInput');
      const wholeSelected = input.selectionStart === 0 && input.selectionEnd === input.value.length;
      if (wholeSelected && input.value) {
        const full = fullUrlOf(currentReq());
        if (full && full !== input.value) {
          e.preventDefault();
          U.copy(full).catch(() => { /* 剪贴板不可用时静默 */ });
          UI.toast('已复制完整 URL（含查询参数）', 'ok', 1800);
        }
      }
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); send(); }
  }

  function syncParamsToUrl() {
    const req = currentReq();
    if (!req) return;
    const q = U.buildQuery(req.params);
    const parts = U.splitUrl(req.url || '');
    const full = parts.base + (q ? '?' + q : '') + (parts.hash || '');
    suppressSync = true;
    U.$('#urlInput').value = full;
    suppressSync = false;
    syncUrlHighlight();
  }

  function detectPathVars(req) {
    const found = [...(req.url || '').matchAll(/:([A-Za-z_]\w*)/g)].map((m) => m[1]);
    const uniq = [...new Set(found)];
    const old = req.pathVars || [];
    req.pathVars = uniq.map((k) => {
      const prev = old.find((x) => x.key === k);
      return { key: k, value: prev ? prev.value : '', desc: prev ? prev.desc : '', enabled: true };
    });
  }

  function renderParams() {
    const req = currentReq();
    renderKV(U.$('#kvParams'), req.params, { kPlaceholder: '参数名', vPlaceholder: '参数值' }, () => {
      syncParamsToUrl();
      updateCounts();
      markDirty();
    });
    renderKV(U.$('#kvPathVars'), req.pathVars, { kPlaceholder: '变量名', vPlaceholder: '值' }, () => {
      updateCounts();
      markDirty();
    });
  }

  function renderHeaders() {
    const req = currentReq();
    renderKV(U.$('#kvHeaders'), req.headers, { kPlaceholder: 'Header 名', vPlaceholder: 'Header 值' }, () => {
      updateCounts();
      renderAutoHeaders();
      markDirty();
    });
    renderAutoHeaders();
  }

  function renderAutoHeaders() {
    const req = currentReq();
    const box = U.$('#autoHeaders');
    if (!req || !box) return;
    const env = Store.activeEnv();
    box.innerHTML = '';
    const rows = [];

    if (req.auth && req.auth.type === 'inherit' && env && env.login && env.login.enabled) {
      const st = Auth.status(env);
      const name = env.login.headerName || 'token';
      const preview = st.token
        ? (env.login.prefix || '') + st.token.slice(0, 24) + (st.token.length > 24 ? '…' : '')
        : '（发送时自动登录获取）';
      if (env.login.injectTo === 'query') {
        rows.push({ k: `?${env.login.queryName || 'token'}`, v: preview, injected: true });
      } else {
        rows.push({ k: name, v: preview, injected: true });
      }
    }
    // 环境 Header：该环境的所有请求自动携带（如 x-current-project）
    if (env && Array.isArray(env.headers)) {
      for (const h of env.headers) {
        if (h.enabled === false || !h.key) continue;
        const k = Vars.resolve(h.key, env);
        if (!k) continue;
        rows.push({ k, v: Vars.resolve(h.value ?? '', env), injected: true });
      }
    }
    rows.push({ k: 'User-Agent', v: 'ApiPilot/1.0.0' });
    rows.push({ k: 'Accept', v: '*/*' });
    rows.push({ k: 'Accept-Encoding', v: 'gzip, deflate, br' });
    if ((req.settings || {}).useCookieJar !== false) rows.push({ k: 'Cookie', v: '（自动带上已保存的 Cookie）' });
    const b = req.body || {};
    if (b.mode === 'raw') rows.push({ k: 'Content-Type', v: b.rawType || 'application/json' });
    else if (b.mode === 'urlencoded') rows.push({ k: 'Content-Type', v: 'application/x-www-form-urlencoded' });
    else if (b.mode === 'formdata') rows.push({ k: 'Content-Type', v: 'multipart/form-data; boundary=…' });

    for (const r of rows) {
      box.appendChild(U.el('div', { class: 'auto-h-row' + (r.injected ? ' injected' : '') }, [
        U.el('b', { text: r.k }),
        U.el('span', { text: r.v })
      ]));
    }
  }

  /* --------------------------- Auth --------------------------- */
  function renderAuth() {
    const req = currentReq();
    if (!req) return;
    const auth = req.auth || (req.auth = { type: 'inherit' });
    U.$('#authType').value = auth.type || 'inherit';

    const box = U.$('#authFields');
    const note = U.$('#authNote');
    box.innerHTML = '';
    note.innerHTML = '';

    const field = (label, key, type = 'text', full = false, placeholder = '') => {
      const inp = U.el('input', { class: 'input mono', type, value: auth[key] || '', placeholder, spellcheck: 'false' });
      inp.addEventListener('input', () => { auth[key] = inp.value; markDirty(); renderAutoHeaders(); });
      return U.el('label', { class: 'field' + (full ? ' full' : '') }, [
        U.el('span', { class: 'field-label', text: label }), inp
      ]);
    };

    if (auth.type === 'inherit') {
      const env = Store.activeEnv();
      if (!env) {
        note.innerHTML = '当前没有选中环境。';
      } else if (!env.login || !env.login.enabled) {
        note.innerHTML = `环境「${U.escapeHtml(env.name)}」还没有开启登录动作。<br>
          点右上角齿轮 → 选中环境 → <b>登录与 Token</b> 标签页，配好登录接口后，这里就会自动带上 Token。`;
      } else {
        const st = Auth.status(env);
        const inject = env.login.injectTo === 'query'
          ? `URL 参数 <code>${U.escapeHtml(env.login.queryName || 'token')}</code>`
          : `请求头 <code>${U.escapeHtml(env.login.headerName || 'token')}</code>`;
        note.innerHTML = `发送时会自动把环境「${U.escapeHtml(env.name)}」的 Token 注入到 ${inject}，
          前缀 <code>${U.escapeHtml(env.login.prefix || '(无)')}</code>。<br>
          当前状态：<b>${U.escapeHtml(st.text)}</b>。Token 不存在或已过期时会先自动登录，
          请求返回 <code>${U.escapeHtml(env.login.reloginStatus || '401,403')}</code> 时会重登并自动重发一次。`;
      }
    } else if (auth.type === 'bearer') {
      box.appendChild(field('Token', 'bearer', 'text', true, '可直接写 {{token}} 引用环境 Token'));
      note.innerHTML = '会生成请求头 <code>Authorization: Bearer &lt;Token&gt;</code>。';
    } else if (auth.type === 'basic') {
      box.appendChild(field('用户名', 'username'));
      box.appendChild(field('密码', 'password', 'password'));
      note.innerHTML = '会生成请求头 <code>Authorization: Basic base64(用户名:密码)</code>。';
    } else if (auth.type === 'apikey') {
      box.appendChild(field('Key', 'apiKey', 'text', false, '如 X-Api-Key'));
      box.appendChild(field('Value', 'apiValue'));
      const sel = U.el('select', { class: 'input' }, [
        U.el('option', { value: 'header', text: '放在 Header' }),
        U.el('option', { value: 'query', text: '放在 URL 参数' })
      ]);
      sel.value = auth.apiIn || 'header';
      sel.addEventListener('change', () => { auth.apiIn = sel.value; markDirty(); renderAutoHeaders(); });
      box.appendChild(U.el('label', { class: 'field' }, [U.el('span', { class: 'field-label', text: '位置' }), sel]));
    } else {
      note.innerHTML = '这个请求不带任何认证信息。';
    }
  }

  /* --------------------------- Body --------------------------- */
  function renderBody() {
    const req = currentReq();
    const b = req.body || (req.body = { mode: 'none', raw: '', rawType: 'application/json', formdata: [], urlencoded: [] });

    U.$$('input[name=bodyMode]').forEach((r) => { r.checked = r.value === (b.mode || 'none'); });
    U.$('#rawType').value = b.rawType || 'application/json';
    U.$('#rawBody').value = b.raw || '';

    U.$('#bodyNone').hidden = b.mode !== 'none';
    U.$('#bodyFormData').hidden = b.mode !== 'formdata';
    U.$('#bodyUrlEncoded').hidden = b.mode !== 'urlencoded';
    U.$('#bodyRaw').hidden = b.mode !== 'raw';
    U.$('#rawType').style.display = b.mode === 'raw' ? '' : 'none';
    U.$('#btnFormatBody').style.display = b.mode === 'raw' ? '' : 'none';

    if (b.mode === 'formdata') {
      renderKV(U.$('#kvFormData'), b.formdata, { fileType: true, desc: false }, () => { updateCounts(); markDirty(); });
    } else if (b.mode === 'urlencoded') {
      renderKV(U.$('#kvUrlEncoded'), b.urlencoded, { desc: false }, () => { updateCounts(); markDirty(); });
    }
    renderAutoHeaders();
  }

  function renderSettings() {
    const req = currentReq();
    const s = req.settings || (req.settings = { followRedirect: true, ignoreSSL: true, useCookieJar: true, timeout: 60000 });
    U.$('#setFollowRedirect').checked = s.followRedirect !== false;
    U.$('#setIgnoreSSL').checked = s.ignoreSSL !== false;
    U.$('#setUseCookie').checked = s.useCookieJar !== false;
    U.$('#setTimeout').value = s.timeout || 60000;
  }

  /* ==================================================================
     保存
     ================================================================== */
  async function save() {
    const tab = current();
    if (!tab) return;

    if (tab.flowId) {
      const flow = Store.findFlow(tab.flowId);
      if (flow) {
        const keep = flow.id;
        Object.assign(flow, U.clone(tab.draft), { id: keep });
        tab.dirty = false;
        Store.save();
        renderTabs();
        Flow && Flow.renderList && Flow.renderList();
        UI.toast('已保存测试流程', 'ok', 1400);
        return;
      }
    }

    if (tab.refId) {
      const node = Store.findRequest(tab.refId);
      if (node) {
        const keep = node.id;
        Object.assign(node, U.clone(tab.draft), { id: keep });
        tab.dirty = false;
        Store.save();
        renderTabs();
        Tree.render();
        UI.toast('已保存', 'ok', 1400);
        return;
      }
    }
    await saveAs();
  }

  async function saveAs() {
    const tab = current();
    if (!tab) return;
    if (!Store.state.collections.length) {
      const name = await UI.prompt('先建一个集合来放这个请求', '我的集合', { title: '新建集合' });
      if (!name) return;
      Store.state.collections.push(Store.newCollection(name));
    }

    // 目标选择弹窗
    const targets = [];
    for (const col of Store.state.collections) {
      targets.push({ id: col.id, label: col.name, depth: 0, node: col });
      Store.walk(col.items || [], (n, s, i, parent) => {
        if (n.type === 'folder') {
          targets.push({ id: n.id, label: n.name, depth: 1, node: n });
        }
      });
    }

    const nameInput = U.el('input', { class: 'input', type: 'text', value: tab.draft.name || '未命名请求' });
    const sel = U.el('select', { class: 'input' },
      targets.map((t) => U.el('option', { value: t.id, text: '　'.repeat(t.depth) + t.label })));

    const body = U.el('div', {}, [
      U.el('label', { class: 'field' }, [U.el('span', { class: 'field-label', text: '请求名称' }), nameInput]),
      U.el('label', { class: 'field' }, [U.el('span', { class: 'field-label', text: '保存到' }), sel])
    ]);

    const doSave = () => {
      const target = targets.find((t) => t.id === sel.value);
      if (!target) return;
      tab.draft.name = nameInput.value.trim() || '未命名请求';
      const node = U.clone(tab.draft);
      node.id = U.uid('req');
      node.type = 'request';
      target.node.items = target.node.items || [];
      target.node.items.push(node);
      target.node.expanded = true;
      tab.refId = node.id;
      tab.dirty = false;
      UI.close();
      Store.save();
      renderTabs();
      Tree.render();
      UI.toast('已保存到「' + target.label + '」', 'ok', 1600);
    };

    UI.open({
      title: '保存请求', size: 'sm', body,
      footer: U.el('div', { style: 'display:flex;gap:9px' }, [
        U.el('button', { class: 'btn', text: '取消', onClick: () => UI.close() }),
        U.el('button', { class: 'btn primary', text: '保存', onClick: doSave })
      ]),
      onMount: () => setTimeout(() => { nameInput.focus(); nameInput.select(); }, 30)
    });
  }

  /* ==================================================================
     请求 Body 内查找（Ctrl+F）
     响应区那套是"过滤响应"，这里是在你正在编辑的 Body 里找字符串
     ================================================================== */
  let bodyFindBar = null;
  let bodyFindHits = [];
  let bodyFindIdx = -1;
  let bodyFindQuery = '';

  /** 纯函数：返回所有命中位置（不区分大小写），便于单测 */
  function findHitsInText(text, q) {
    const src = String(text == null ? '' : text);
    const needle = String(q || '');
    if (!needle) return [];
    const lower = src.toLowerCase();
    const n = needle.toLowerCase();
    const hits = [];
    let i = 0;
    while (true) {
      const idx = lower.indexOf(n, i);
      if (idx < 0) break;
      hits.push(idx);
      i = idx + n.length;
    }
    return hits;
  }

  function snippetOf(text, start, len) {
    const s = Math.max(0, start - 24);
    const e = Math.min(text.length, start + len + 36);
    return (s > 0 ? '…' : '') + text.slice(s, e).replace(/\s*\n\s*/g, ' ⏎ ') + (e < text.length ? '…' : '');
  }

  function ensureBodyFindBar() {
    if (bodyFindBar && bodyFindBar.isConnected !== false) return bodyFindBar;
    const input = U.el('input', {
      class: 'input mono body-find-input', type: 'text', spellcheck: 'false',
      placeholder: '在请求 Body 里查找'
    });
    const info = U.el('span', { class: 'body-find-info', text: '' });
    const preview = U.el('span', { class: 'body-find-preview', text: '' });
    const prev = U.el('button', { class: 'mini-btn', type: 'button', text: '↑', title: '上一个（Shift+Enter）' });
    const next = U.el('button', { class: 'mini-btn', type: 'button', text: '↓', title: '下一个（Enter）' });
    const close = U.el('button', { class: 'body-find-close', type: 'button', text: '×', title: '关闭（Esc）' });
    const bar = U.el('div', { class: 'body-find', id: 'bodyFindBar', hidden: true },
      [input, info, preview, prev, next, close]);

    input.addEventListener('input', () => runBodyFind(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); stepBodyFind(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeBodyFind(); }
    });
    prev.addEventListener('click', () => stepBodyFind(-1));
    next.addEventListener('click', () => stepBodyFind(1));
    close.addEventListener('click', () => closeBodyFind());

    const host = U.$('#bodyRaw');
    if (host) host.insertBefore(bar, host.firstChild);
    bodyFindBar = bar;
    return bar;
  }

  function applyBodyFindHighlight() {
    const raw = U.$('#rawBody');
    const bar = bodyFindBar;
    if (!raw || !bar || !bodyFindHits.length) return;
    const start = bodyFindHits[bodyFindIdx];
    try { raw.setSelectionRange(start, start + bodyFindQuery.length); } catch (_) { /* 忽略 */ }
    // 不抢焦点（用户还要继续在搜索框里打字），只把大致位置滚到视野里
    const line = raw.value.slice(0, start).split('\n').length;
    raw.scrollTop = Math.max(0, (line - 3) * 18);
    const info = bar.querySelector('.body-find-info');
    const preview = bar.querySelector('.body-find-preview');
    if (info) info.textContent = `${bodyFindIdx + 1}/${bodyFindHits.length}`;
    if (preview) preview.textContent = snippetOf(raw.value, start, bodyFindQuery.length);
  }

  function runBodyFind(q) {
    const raw = U.$('#rawBody');
    if (!raw) return;
    bodyFindQuery = String(q || '');
    bodyFindHits = findHitsInText(raw.value, bodyFindQuery);
    const bar = bodyFindBar;
    const info = bar && bar.querySelector('.body-find-info');
    const preview = bar && bar.querySelector('.body-find-preview');
    if (!bodyFindQuery) {
      bodyFindIdx = -1;
      if (info) info.textContent = '';
      if (preview) preview.textContent = '';
      return;
    }
    if (!bodyFindHits.length) {
      bodyFindIdx = -1;
      if (info) info.textContent = '无匹配';
      if (preview) preview.textContent = '';
      return;
    }
    bodyFindIdx = 0;
    applyBodyFindHighlight();
  }

  function stepBodyFind(dir) {
    if (!bodyFindHits.length) return;
    bodyFindIdx = (bodyFindIdx + dir + bodyFindHits.length) % bodyFindHits.length;
    applyBodyFindHighlight();
  }

  /** 唤出请求 Body 查找条；当前不是 raw 模式（文本域不可见）时返回 false */
  function openBodyFind() {
    const raw = U.$('#rawBody');
    const host = U.$('#bodyRaw');
    // 用 hidden 属性判断（窗口不显示时 offsetParent 不可靠）
    if (!raw || !host || host.hidden) return false;
    const bar = ensureBodyFindBar();
    if (!bar) return false;
    bar.hidden = false;
    const input = bar.querySelector('.body-find-input');
    if (input) { input.focus(); input.select(); }
    runBodyFind(input ? input.value : '');
    return true;
  }

  function closeBodyFind() {
    if (bodyFindBar) bodyFindBar.hidden = true;
    bodyFindHits = [];
    bodyFindIdx = -1;
    const raw = U.$('#rawBody');
    if (raw) raw.focus();   // 焦点还给文本域，选区还在，可直接 Ctrl+C
  }

  /* ==================================================================
     发送
     ================================================================== */
  let sending = false;
  let sendingReqId = null;
  let canceling = false;

  const stageLabel = {
    'logging-in': '登录中',
    'sending': '发送中',
    'relogin': '重新登录'
  };

  // 发送中把按钮变成「取消」按钮，点击可中止卡住的请求
  function renderSendBusy(stage) {
    const btn = U.$('#btnSend');
    if (!btn) return;
    btn.classList.add('sending');
    btn.disabled = false;
    btn.title = '点击取消本次请求';
    btn.innerHTML = '<span class="spin"></span> 取消' + (stageLabel[stage] ? ' · ' + stageLabel[stage] : '');
  }

  function resetSendButton() {
    const btn = U.$('#btnSend');
    if (!btn) return;
    btn.classList.remove('sending');
    btn.disabled = false;
    btn.title = '';
    btn.textContent = '发送';
  }

  /**
   * 展示响应：结果始终存进发起请求的那个标签；
   * 若响应回来时用户已经切到别的标签，就不能把 A 的响应画到 B 上 ——
   * 此时把当前标签自己的（旧）响应恢复回来。
   */
  function showResponse(res, meta, tab) {
    Response.show(res, meta, tab);
    const now = current();
    if (now && now !== tab) Response.restore(now);
  }

  /**
   * 生产环境二次确认：标记为「生产环境」的环境，发送/运行流程前先问一句。
   * 测试环境（默认）直接放行，不影响日常速度。
   * @returns {Promise<boolean>} true = 继续执行
   */
  async function confirmProdSend(env, actionText = '发送这个请求') {
    if (!env || env.kind !== 'prod') return true;
    return await UI.confirm(
      `当前环境「${env.name}」是【生产环境】，确定要${actionText}吗？`,
      { title: '生产环境确认', okText: '确认执行', danger: true }
    );
  }

  let sendConfirming = false;

  /**
   * 发送时自动保存：把当前草稿写回它在集合树里的节点（省掉手动点「保存」）。
   * 只对「已经在集合里且有改动」的请求生效；
   * 新建还没选集合的请求没有归属，保持原来的手动保存流程。
   * @returns {boolean} true = 这次真的保存了
   */
  function autoSaveForSend(tab) {
    if (!tab || tab.flowId || !tab.refId) return false;
    const node = Store.findRequest(tab.refId);
    if (!node) return false;            // 请求可能已被删掉
    if (!tab.dirty) return false;       // 没改动不用写
    const keep = node.id;
    Object.assign(node, U.clone(tab.draft), { id: keep });
    tab.dirty = false;
    Store.save();
    renderTabs();
    Tree.render();
    return true;
  }

  async function send() {
    const tab = current();
    const req = currentReq();
    if (!req) return;
    if (sending || sendConfirming) {
      UI.toast('上一次请求还在进行中，可先点「取消」再发', 'warn', 2400);
      return;
    }
    // 生产环境：先确认再发
    sendConfirming = true;
    let confirmed = false;
    try {
      confirmed = await confirmProdSend(Store.activeEnv(), '发送这个请求');
    } finally {
      sendConfirming = false;
    }
    if (!confirmed || sending) return;

    // 发送即自动保存：草稿写回集合节点，标签上的「未保存」圆点自动消失
    autoSaveForSend(tab);

    sending = true;
    canceling = false;
    sendingReqId = U.uid('rsent');
    renderSendBusy();

    const started = Date.now();
    try {
      const { res, meta, config } = await Http.send(req, {
        reqId: sendingReqId,
        onStage: (s) => renderSendBusy(s),
        // build 完成（变量已解析）就先把「实际发出」展示出来，而不是等响应回来
        onBuilt: (built) => {
          if (current() === tab) Response.showSending(tab, built);
          else if (tab && built && built.config) tab.lastSent = built;
        }
      });

      if (res && res.canceled) {
        showResponse({ error: '请求已取消', canceled: true, timeMs: Date.now() - started }, {}, tab);
        UI.toast('已取消本次请求', 'warn', 1800);
        return;
      }

      showResponse(res, meta, tab);

      if (meta.loginError) {
        UI.toast('自动登录失败：' + meta.loginError, 'err', 5000);
      } else if (meta.reloggedIn) {
        UI.toast('Token 已自动刷新', 'ok', 2000);
      }

      Store.pushHistory({
        name: req.name,
        method: req.method,
        url: (config && config.url) || req.url,
        status: res.status || 0,
        timeMs: res.timeMs || (Date.now() - started),
        snapshot: {
          method: req.method, url: req.url, params: req.params, headers: req.headers,
          body: req.body, auth: req.auth, settings: req.settings, name: req.name
        }
      });
      Tree.renderHistory();
      App.refreshTokenChip();
    } catch (e) {
      showResponse({ error: e.message || String(e) }, {}, tab);
    } finally {
      sending = false;
      sendingReqId = null;
      canceling = false;
      Response.endSending();
      resetSendButton();
    }
  }

  /** 取消进行中的请求 */
  async function cancelSend() {
    if (!sending || !sendingReqId || canceling) return;
    canceling = true;
    const btn = U.$('#btnSend');
    if (btn) btn.innerHTML = '<span class="spin"></span> 取消中…';
    let r = null;
    try { r = await window.api.cancel(sendingReqId); } catch (_) { /* 忽略取消异常 */ }

    // 主进程没找到这条请求（已经结束 / 当时处在不可取消的阶段）：
    // 不能把按钮永远留在「取消中…」，恢复成可再点的状态并说明原因
    if (!r || !r.ok) {
      canceling = false;
      if (sending) renderSendBusy();
      else resetSendButton();
      UI.toast('没能取消：这条请求可能已经结束，或正在自动登录（登录阶段已支持取消，可再点一次）',
        'warn', 3200);
    }
  }

  /* ==================================================================
     事件绑定
     ================================================================== */
  function bind() {
    U.$('#methodSelect').addEventListener('change', (e) => {
      const req = currentReq();
      if (!req) return;
      req.method = e.target.value;
      markDirty();
      renderTabs();
      renderAutoHeaders();
    });

    const urlInput = U.$('#urlInput');
    urlInput.addEventListener('input', () => { onUrlInput(); updateUrlSuggest(); });
    urlInput.addEventListener('scroll', () => { U.$('#urlHighlight').scrollLeft = urlInput.scrollLeft; });
    urlInput.addEventListener('keydown', onUrlKeydown);
    urlInput.addEventListener('blur', () => { setTimeout(closeUrlSuggest, 150); });

    U.$('#reqName').addEventListener('input', (e) => {
      const req = currentReq();
      if (!req) return;
      req.name = e.target.value;
      markDirty();
      renderTabs();
    });

    U.$('#btnSend').addEventListener('click', () => { if (sending) cancelSend(); else send(); });
    U.$('#btnSave').addEventListener('click', save);

    U.$$('.req-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        U.$$('.req-tab').forEach((b) => b.classList.toggle('active', b === btn));
        U.$$('.req-panel').forEach((p) => p.classList.toggle('active', p.dataset.rp === btn.dataset.rt));
        if (btn.dataset.rt === 'headers') renderAutoHeaders();
        if (btn.dataset.rt === 'auth') renderAuth();
      });
    });

    U.$$('input[name=bodyMode]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const req = currentReq();
        if (!req) return;
        req.body.mode = radio.value;
        renderBody();
        updateCounts();
        markDirty();
      });
    });

    U.$('#rawType').addEventListener('change', (e) => {
      const req = currentReq();
      if (!req) return;
      req.body.rawType = e.target.value;
      renderAutoHeaders();
      markDirty();
    });

    U.$('#rawBody').addEventListener('input', (e) => {
      const req = currentReq();
      if (!req) return;
      req.body.raw = e.target.value;
      updateCounts();
      markDirty();
    });

    U.$('#rawBody').addEventListener('keydown', (e) => {
      // Ctrl+A 只全选 Body 内容，不要选中整个页面
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        e.stopPropagation();
        e.target.select();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const ta = e.target;
        const s = ta.selectionStart;
        ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(ta.selectionEnd);
        ta.selectionStart = ta.selectionEnd = s + 2;
        ta.dispatchEvent(new Event('input'));
      }
    });

    // 请求 Body 面板的「Ctrl+A 只全选 Body」已统一到 app.js 的全局快捷键
    // （App.textZoneFor → selectAllInZone），这里不再重复注册，避免双重处理。

    U.$('#btnFormatBody').addEventListener('click', () => {
      const req = currentReq();
      if (!req) return;
      const b = req.body || {};
      const mode = b.mode || 'none';

      if (mode === 'urlencoded' || mode === 'formdata') {
        UI.toast('参数表本身就是美化后的形式；要压缩回一行可切到 raw', 'warn', 3200);
        return;
      }
      if (mode !== 'raw') {
        UI.toast('这个请求没有 Body 可美化', 'warn', 2200);
        return;
      }

      const raw = b.raw || '';
      if (!raw.trim()) { UI.toast('Body 是空的，没什么可美化', 'warn', 2200); return; }

      // 1) 表单 / 查询串（k=v&k=v）→ 转成 x-www-form-urlencoded 参数表
      //    多行表单在部分服务端会被当成一个值，所以这里不写回 raw，而是切成参数表（原始 raw 保留，可切回 raw 还原）
      if (U.looksLikeForm(raw)) {
        const items = U.parseForm(raw).map((i) => ({ key: i.key, value: i.value, desc: '', enabled: true }));
        if (items.length >= 2) {
          b.urlencoded = items;
          b.mode = 'urlencoded';
          renderBody();
          markDirty();
          UI.toast(`已按表单美化：转为参数表（${items.length} 项）；原始内容仍保留在 raw 里`, 'ok', 4000);
          return;
        }
      }

      // 2) 智能美化：JSON（容错 BOM/JSONP/防劫持前缀，支持含 {{变量}} 的 JSON）、XML
      const fmt = U.smartFormat(raw);
      if (!fmt.ok) {
        UI.toast('无法美化：' + (fmt.error || '不能识别的格式'), 'warn', 3600);
        return;
      }
      b.raw = fmt.text;
      U.$('#rawBody').value = fmt.text;
      markDirty();

      const label = { json: 'JSON', xml: 'XML', form: '表单参数' }[fmt.kind] || fmt.kind;
      const extra = (fmt.notes && fmt.notes.length) ? '（' + fmt.notes.join('、') + '）' : '';
      UI.toast(`已按 ${label} 美化${extra}`, 'ok', 2400);
    });

    const bindSetting = (id, key, isNum) => {
      U.$(id).addEventListener('change', (e) => {
        const req = currentReq();
        if (!req) return;
        req.settings[key] = isNum ? Number(e.target.value) : e.target.checked;
        renderAutoHeaders();
        markDirty();
      });
    };
    bindSetting('#setFollowRedirect', 'followRedirect');
    bindSetting('#setIgnoreSSL', 'ignoreSSL');
    bindSetting('#setUseCookie', 'useCookieJar');
    bindSetting('#setTimeout', 'timeout', true);

    U.$('#btnNewTab').addEventListener('click', () => newTab());
    U.$('#btnWelcomeNew').addEventListener('click', () => newTab());
  }

  return {
    liveReq, isDirty,
    bind, renderKV, renderTabs, renderCurrent, renderAuth, renderAutoHeaders, syncUrlHighlight,
    openRequest, openFromHistory, newTab, closeTab, closeTabsByRef,
    current, currentReq, currentRefId, save, saveAs, send, markDirty, updateCounts,
    openBodyFind, closeBodyFind, findHitsInText,
    fullUrlOf, confirmProdSend, autoSaveForSend,
    closeTabsWhere, showTabMenu, pickActiveAfterClose, removeTabsWhere
  };
})();
