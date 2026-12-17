/* =========================================================================
   store.js - 全局状态与持久化
   ========================================================================= */
const Store = (() => {

  const DEFAULT_LOGIN = () => ({
    enabled: false,
    method: 'POST',
    url: '{{baseUrl}}/login',
    headers: [{ key: 'Content-Type', value: 'application/json', desc: '', enabled: true }],
    bodyMode: 'raw',
    bodyRaw: '{\n  "account": "{{account}}",\n  "password": "{{password}}"\n}',
    bodyItems: [],
    tokenPath: 'data.token',
    injectTo: 'header',
    // 默认按多数 Java/learun 系后端习惯：请求头名 token，不带前缀（如 `token: <值>`）
    headerName: 'token',
    prefix: '',
    queryName: 'token',
    ttlSeconds: 7200,
    // 过期方式：daily=每天固定时刻（多数内部系统按自然日失效，默认 0 点）；ttl=固定秒数
    expiryMode: 'daily',
    dailyExpireAt: '00:00',
    expirePath: '',
    expireUnit: 'seconds',
    autoRelogin: true,
    reloginStatus: '401,403',
    reloginBodyMatch: '',
    ignoreSSL: true,
    useCookieJar: true
  });

  const DEFAULT_TOKEN = () => ({ value: '', acquiredAt: 0, expiresAt: 0, raw: '' });

  function newEnvironment(name = '新环境') {
    return {
      id: U.uid('env'),
      name,
      // 预置几个常用变量，用不到可以删掉或取消勾选
      variables: [
        { key: 'baseUrl', value: 'http://localhost:8080', desc: '服务地址', enabled: true },
        { key: 'account', value: '', desc: '登录账号', enabled: true },
        { key: 'password', value: '', desc: '登录密码', enabled: true }
      ],
      // 环境 Header：该环境下的所有请求都会自动携带（如 x-current-project），用不到可删/取消勾选
      headers: [
        { key: 'x-current-project', value: '', desc: '项目标识（按需填写）', enabled: true }
      ],
      // 绑定集合（可选）：点击这个集合（或其下任意请求）时，自动切换到这个环境
      boundCollectionId: null,
      // 环境类别：test=测试环境（默认），prod=生产环境（每次发送前弹窗确认）
      kind: 'test',
      login: DEFAULT_LOGIN(),
      token: DEFAULT_TOKEN()
    };
  }

  function newRequest(name = '新建请求') {
    return {
      id: U.uid('req'),
      type: 'request',
      name,
      method: 'GET',
      url: '',
      params: [],
      pathVars: [],
      headers: [],
      body: { mode: 'none', raw: '', rawType: 'application/json', formdata: [], urlencoded: [] },
      auth: { type: 'inherit', bearer: '', username: '', password: '', apiKey: '', apiValue: '', apiIn: 'header' },
      settings: { followRedirect: true, ignoreSSL: true, useCookieJar: true, timeout: 60000 }
    };
  }

  function newFolder(name = '新建文件夹') {
    return { id: U.uid('fld'), type: 'folder', name, items: [], expanded: true };
  }

  function newCollection(name = '新建集合') {
    return { id: U.uid('col'), type: 'collection', name, items: [], expanded: true, description: '' };
  }

  function newFlow(name = '新建测试流程') {
    return { id: U.uid('flow'), type: 'flow', name, steps: [] };
  }

  function newFlowFolder(name = '新建流程文件夹') {
    return { id: U.uid('flowf'), type: 'flowFolder', name, expanded: true, items: [] };
  }

  function newFlowStep(seed) {
    const step = {
      id: U.uid('step'),
      name: seed && seed.name ? seed.name : '未命名步骤',
      method: seed && seed.method ? seed.method : 'GET',
      url: seed && seed.url ? seed.url : '',
      params: U.clone(seed && seed.params) || [],
      pathVars: U.clone(seed && seed.pathVars) || [],
      headers: U.clone(seed && seed.headers) || [],
      body: U.clone(seed && seed.body) || { mode: 'none', raw: '', rawType: 'application/json', formdata: [], urlencoded: [] },
      auth: U.clone(seed && seed.auth) || { type: 'inherit', bearer: '', username: '', password: '', apiKey: '', apiValue: '', apiIn: 'header' },
      settings: U.clone(seed && seed.settings) || { followRedirect: true, ignoreSSL: true, useCookieJar: true, timeout: 60000 }
    };
    return step;
  }

  const state = {
    collections: [],
    environments: [],
    globals: [],
    flows: [],
    activeEnvId: null,
    history: [],
    tabs: [],
    activeTabId: null,
    ui: { sidebarWidth: 264, resHeight: 42, sideTab: 'collections' },
    loaded: false
  };

  let saveTimer = null;
  let saveInFlight = false;

  function serialize() {
    return {
      version: 1,
      collections: state.collections,
      environments: state.environments,
      globals: state.globals,
      flows: state.flows,
      activeEnvId: state.activeEnvId,
      history: state.history.slice(0, 200),
      ui: state.ui,
      openTabs: state.tabs.map((t) => ({
        id: t.id, refId: t.refId, flowId: t.flowId, draft: t.draft, dirty: t.dirty
      })),
      activeTabId: state.activeTabId
    };
  }

  let saveSeq = 0;
  let savedSeq = 0;

  function save() {
    saveSeq++;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      if (saveInFlight) { save(); return; }
      const targetSeq = saveSeq;
      saveInFlight = true;
      try {
        const res = await window.api.saveStore(serialize());
        if (res && res.ok) savedSeq = Math.max(savedSeq, targetSeq);
        else console.error('保存失败:', res && res.error);
      } catch (e) {
        console.error('保存异常:', e);
      } finally {
        saveInFlight = false;
        // 保存飞行期间又有新改动：立即补存一次，不等用户再次操作
        if (saveSeq > savedSeq) save();
      }
    }, 400);
  }

  /** 退出前同步落盘：保存有 400ms 防抖，改完立刻关窗会丢掉最后那点改动 */
  function flushSync() {
    if (savedSeq >= saveSeq) return true;
    clearTimeout(saveTimer);
    const targetSeq = saveSeq;
    try {
      if (window.api && window.api.saveStoreSync) {
        const res = window.api.saveStoreSync(serialize());
        if (res && res.ok) { savedSeq = Math.max(savedSeq, targetSeq); return true; }
      }
    } catch (e) {
      console.error('退出前保存失败:', e);
    }
    return false;
  }

  async function load() {
    const res = await window.api.loadStore();
    const data = res && res.ok ? res.data : null;

    if (data) {
      state.collections = data.collections || [];
      state.environments = (data.environments || []).map((e) => ({
        ...e,
        headers: Array.isArray(e.headers) ? e.headers : [],
        boundCollectionId: e.boundCollectionId || null,
        kind: e.kind === 'prod' ? 'prod' : 'test',
        login: { ...DEFAULT_LOGIN(), ...(e.login || {}) },
        token: { ...DEFAULT_TOKEN(), ...(e.token || {}) }
      }));
      state.globals = data.globals || [];
      state.flows = data.flows || [];
      state.activeEnvId = data.activeEnvId || null;
      state.history = data.history || [];
      state.ui = { ...state.ui, ...(data.ui || {}) };
      state.tabs = (data.openTabs || []).map((t) => ({
        id: t.id || U.uid('tab'),
        refId: t.refId || null,
        flowId: t.flowId || null,
        draft: t.draft,
        dirty: !!t.dirty
      }));
      state.activeTabId = data.activeTabId || (state.tabs[0] ? state.tabs[0].id : null);
    } else {
      seedDemo();
    }

    if (!state.environments.length) {
      const env = newEnvironment('本地开发');
      state.environments.push(env);
      state.activeEnvId = env.id;
    }
    if (!state.activeEnvId || !state.environments.some((e) => e.id === state.activeEnvId)) {
      state.activeEnvId = state.environments[0].id;
    }
    state.loaded = true;
  }

  function seedDemo() {
    const env = newEnvironment('本地开发');
    env.variables = [
      { key: 'baseUrl', value: 'http://localhost:8080', desc: '服务地址', enabled: true },
      { key: 'username', value: 'admin', desc: '登录账号', enabled: true },
      { key: 'password', value: '123456', desc: '登录密码', enabled: true }
    ];
    env.login = {
      ...DEFAULT_LOGIN(),
      enabled: false,
      url: '{{baseUrl}}/login',
      bodyRaw: '{\n  "username": "{{username}}",\n  "password": "{{password}}"\n}'
    };
    state.environments = [env];
    state.activeEnvId = env.id;

    const col = newCollection('示例集合');
    const req = newRequest('获取用户列表');
    req.method = 'GET';
    req.url = '{{baseUrl}}/api/user/list';
    req.params = [{ key: 'pageNum', value: '1', desc: '页码', enabled: true },
      { key: 'pageSize', value: '10', desc: '每页条数', enabled: true }];
    col.items.push(req);
    state.collections = [col];
  }

  /* ------------------------------------------------------------------
     树查找工具
     ------------------------------------------------------------------ */
  function walk(items, fn, parent = null) {
    for (let i = 0; i < items.length; i++) {
      const node = items[i];
      if (fn(node, items, i, parent) === false) return false;
      if (node.items && walk(node.items, fn, node) === false) return false;
    }
    return true;
  }

  function findNode(id) {
    let found = null;
    walk(state.collections, (node, siblings, index, parent) => {
      if (node.id === id) { found = { node, siblings, index, parent }; return false; }
    });
    return found;
  }

  function findRequest(id) {
    const hit = findNode(id);
    return hit && hit.node.type === 'request' ? hit.node : null;
  }

  function findFlow(id, items = state.flows) {
    for (const f of items || []) {
      if (f.id === id) return f;
      if (f.type === 'flowFolder') {
        const hit = findFlow(id, f.items);
        if (hit) return hit;
      }
    }
    return null;
  }

  function findFlowParent(id, items = state.flows, parent = null) {
    for (let i = 0; i < (items || []).length; i++) {
      const f = items[i];
      if (f.id === id) return { parent, items, index: i };
      if (f.type === 'flowFolder') {
        const hit = findFlowParent(id, f.items, f);
        if (hit) return hit;
      }
    }
    return null;
  }

  /** 把流程/文件夹移动到目标文件夹（targetFolderId 为空表示根目录）。不能移动到自身或自己的后代。 */
  function moveFlow(id, targetFolderId) {
    if (!targetFolderId) targetFolderId = null;
    if (id === targetFolderId) return false;
    if (targetFolderId) {
      const target = findFlow(targetFolderId);
      if (!target || target.type !== 'flowFolder') return false;
      // 不能移动到自己的子树内（会产生循环引用）。只有文件夹才可能是祖先，流程无需检查。
      const moving = findFlow(id);
      if (moving && moving.type === 'flowFolder' && findFlow(targetFolderId, moving.items || [])) return false;
    }
    const loc = findFlowParent(id);
    if (!loc) return false;
    const [node] = loc.items.splice(loc.index, 1);
    if (targetFolderId) {
      const target = findFlow(targetFolderId);
      target.items = target.items || [];
      target.items.push(node);
      target.expanded = true;
    } else {
      state.flows.push(node);
    }
    return true;
  }

  /** 找到某个请求所属的集合 */
  function findOwnerCollection(id) {
    for (const col of state.collections) {
      let hit = false;
      walk([col], (node) => { if (node.id === id) { hit = true; return false; } });
      if (hit) return col;
    }
    return null;
  }

  function removeNode(id) {
    // 被删掉的集合如果被环境绑定了，顺手解除，避免留下指向不存在集合的脏数据
    for (const e of state.environments) {
      if (e.boundCollectionId === id) e.boundCollectionId = null;
    }
    // 顶层集合
    const ci = state.collections.findIndex((c) => c.id === id);
    if (ci >= 0) return state.collections.splice(ci, 1)[0];
    const hit = findNode(id);
    if (!hit) return null;
    return hit.siblings.splice(hit.index, 1)[0];
  }

  function activeEnv() {
    return state.environments.find((e) => e.id === state.activeEnvId) || null;
  }

  function pushHistory(entry) {
    state.history.unshift({ id: U.uid('h'), at: Date.now(), ...entry });
    if (state.history.length > 200) state.history.length = 200;
    save();
  }

  // 关窗前把还没落盘的改动同步写掉（防抖 400ms 内关窗不会丢）
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', () => {
      try { flushSync(); } catch (_) { /* 退出路径上尽力而为 */ }
    });
  }

  return {
    state, save, load, flushSync,
    newRequest, newFolder, newCollection, newEnvironment, newFlow, newFlowFolder, newFlowStep,
    DEFAULT_LOGIN, DEFAULT_TOKEN,
    walk, findNode, findRequest, findFlow, findFlowParent, moveFlow, findOwnerCollection, removeNode,
    activeEnv, pushHistory
  };
})();
