/* 全量 Bug 修复回归测试 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const loadSrc = (f) => fs.readFileSync(path.join(__dirname, 'src', 'js', f), 'utf8');
const loadRoot = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

let passed = 0;
let failed = 0;
const check = (name, cond, extra) => {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
};

function makeEl(tag, attrs = {}, children = []) {
  const listeners = {};
  const cls = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    className: String(attrs.class || ''),
    id: attrs.id || '',
    value: attrs.value !== undefined ? String(attrs.value) : '',
    textContent: attrs.text || '',
    innerHTML: attrs.html || '',
    hidden: !!attrs.hidden,
    disabled: !!attrs.disabled,
    checked: !!attrs.checked,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    classList: {
      add: (...a) => a.forEach((c) => cls.add(c)),
      remove: (...a) => a.forEach((c) => cls.delete(c)),
      toggle: (c, f) => (f === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : (f ? cls.add(c) : cls.delete(c))),
      contains: (c) => cls.has(c)
    },
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener: () => {},
    dispatch: (ev, e = {}) => (listeners[ev] || []).forEach((fn) => fn(e)),
    appendChild: (c) => { if (c) { c.parentNode = node; node.children.push(c); } return c; },
    remove: () => { if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((x) => x !== node); },
    querySelector: () => null,
    querySelectorAll: () => [],
    focus: () => {},
    select: () => {},
    contains: () => false
  };
  if (attrs.onClick) node.addEventListener('click', attrs.onClick);
  (children || []).forEach((c) => node.appendChild(c));
  return node;
}

const ctx = {
  console, JSON, Math, Date, Array, Object, String, Number, Boolean, RegExp, Map, Set,
  parseInt, parseFloat, isFinite, encodeURIComponent, decodeURIComponent, escape, unescape,
  btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  setTimeout, clearTimeout, setInterval, clearInterval,
  document: {
    body: makeEl('body'),
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    getElementById: () => null
  },
  navigator: {},
  window: { api: { saveStore: async () => ({ ok: true }), saveStoreSync: () => ({ ok: true }) }, addEventListener() {} }
};
vm.createContext(ctx);

vm.runInContext(loadSrc('util.js') + '\nthis.__U=U;', ctx); ctx.U = ctx.__U;
vm.runInContext(loadSrc('store.js') + '\nthis.__Store=Store;', ctx); ctx.Store = ctx.__Store;
vm.runInContext(loadSrc('vars.js') + '\nthis.__Vars=Vars;', ctx); ctx.Vars = ctx.__Vars;
vm.runInContext(loadSrc('auth.js') + '\nthis.__Auth=Auth;', ctx); ctx.Auth = ctx.__Auth;
vm.runInContext(loadSrc('http.js') + '\nthis.__Http=Http;', ctx); ctx.Http = ctx.__Http;
vm.runInContext(loadSrc('importer.js') + '\nthis.__Importer=Importer;', ctx); ctx.Importer = ctx.__Importer;

const U = ctx.U;
const Store = ctx.Store;
const Vars = ctx.Vars;
const Http = ctx.Http;
const Importer = ctx.Importer;

(async () => {
  console.log('\n[1] util.js：highlightJSON / splitUrl / formatXML');
  const hl = U.highlightJSON({ key: "it's true 123", flag: true, n: 42, x: null });
  check('JSON key 正确标上 tok-key', hl.includes('<span class="tok-key">&quot;key&quot;:</span>'), hl);
  check('JSON 字符串正确标上 tok-str 且单引号不被拆成 tok-num',
    hl.includes('<span class="tok-str">&quot;it&#39;s true 123&quot;</span>'), hl);
  check('JSON 布尔/数字/null 高亮正常',
    hl.includes('<span class="tok-bool">true</span>')
    && hl.includes('<span class="tok-num">42</span>')
    && hl.includes('<span class="tok-null">null</span>'));

  const sp1 = U.splitUrl('https://example.com/a#frag');
  check('无 ? 有 # 时 hash 正确拆分', sp1.base === 'https://example.com/a' && sp1.query === '' && sp1.hash === '#frag');
  const sp2 = U.splitUrl('https://example.com/a#frag?notQuery=1');
  check('# 在 ? 之前时不把 fragment 当 query', sp2.base === 'https://example.com/a' && sp2.query === '' && sp2.hash === '#frag?notQuery=1');

  const xml = U.formatXML('<root><a>1</a><b>2</b></root>');
  check('formatXML 行内标签不产生阶梯缩进且支持单字符标签',
    xml === '<root>\n  <a>1</a>\n  <b>2</b>\n</root>', JSON.stringify(xml));

  console.log('\n[2] vars.js：resolveItems 透传 ctx & highlightHtml 不误标红动态变量');
  const stepCtx = { stepResults: [{ response: { parsedBody: { data: { id: '999' } } } }] };
  const items = Vars.resolveItems([{ key: 'k', value: '{{$1.data.id}}', enabled: true }], null, stepCtx);
  check('resolveItems 解析流程步骤变量 $1.data.id', items[0] && items[0].value === '999', JSON.stringify(items));

  const hlUrl = Vars.highlightHtml('https://a.com?t={{$timestamp}}&id={{$1.data.id}}', null, stepCtx);
  check('流程中 {{$timestamp}} 高亮为 var-ok', hlUrl.includes('<span class="var-ok">{{$timestamp}}</span>'), hlUrl);
  check('流程中 {{$1.data.id}} 高亮为 var-ok', hlUrl.includes('<span class="var-ok">{{$1.data.id}}</span>'), hlUrl);

  console.log('\n[3] http.js & auth.js：query 注入保持在 #hash 之前');
  const reqHash = Store.newRequest('hash');
  reqHash.url = 'https://example.com/p#sec';
  reqHash.auth = { type: 'apikey', apiKey: 'k', apiValue: 'v', apiIn: 'query' };
  const built = Http.build(reqHash, null);
  check('apikey query 注入在 #hash 之前', built.config.url === 'https://example.com/p?k=v#sec', built.config.url);

  const envQ = Store.newEnvironment('q');
  envQ.login.enabled = true;
  envQ.login.injectTo = 'query';
  envQ.login.queryName = 'tk';
  envQ.token.value = 'ABC';
  const holder = { url: 'https://example.com/p#sec' };
  ctx.Auth.injectInto(envQ, {}, holder);
  check('token query 注入在 #hash 之前', holder.url === 'https://example.com/p?tk=ABC#sec', holder.url);

  console.log('\n[4] importer.js：cURL 转义 / pathVars 导出 / prod kind 保留 / globals 不清空');
  const origReq = Store.newRequest('curl-test');
  origReq.method = 'POST';
  origReq.url = 'https://api.example.com/users/:id';
  origReq.pathVars = [{ key: 'id', value: '42', desc: '用户ID', enabled: true }];
  origReq.headers = [{ key: 'Content-Type', value: 'application/json', desc: '', enabled: true }];
  origReq.body = { mode: 'raw', raw: '{"name":"O\'Brien","note":"line1\\nline2"}', rawType: 'application/json', formdata: [], urlencoded: [] };
  const curlStr = Importer.toCurl(origReq, null);
  const parsedCurl = Importer.fromCurl(curlStr);
  check('fromCurl 正确往返单引号转义', parsedCurl && parsedCurl.body.raw === origReq.body.raw, parsedCurl && parsedCurl.body.raw);
  check('fromCurl URL 未被污染', parsedCurl && parsedCurl.url === 'https://api.example.com/users/42', parsedCurl && parsedCurl.url);

  const dqCurl = Importer.fromCurl('curl -X POST "https://a.com/x" -d "{\\"a\\":\\"b\\\\nc\\"}"');
  check('fromCurl 双引号保留 \\n 转义', dqCurl && dqCurl.body.raw === '{"a":"b\\nc"}', dqCurl && dqCurl.body.raw);

  const col = Store.newCollection('c');
  col.items.push(origReq);
  const pm = Importer.toPostman(col);
  const reCol = Importer.fromPostman(pm);
  check('toPostman 保留 pathVars（url.variable）',
    reCol.items[0].pathVars && reCol.items[0].pathVars[0] && reCol.items[0].pathVars[0].key === 'id' && reCol.items[0].pathVars[0].value === '42');

  Store.state.globals = [{ key: 'g1', value: 'keep', desc: '', enabled: true }];
  const okBundle = Importer.tryImportApiPilotBundle({
    _apipilot: true,
    collections: [],
    environments: [{ name: '生产', kind: 'prod', variables: [], headers: [] }],
    globals: []
  });
  check('导入空 globals 的打包文件不清空已有全局变量',
    okBundle && Store.state.globals.length === 1 && Store.state.globals[0].key === 'g1');
  const importedEnv = Store.state.environments[Store.state.environments.length - 1];
  check('导入环境保留 kind=prod', importedEnv && importedEnv.kind === 'prod');

  console.log('\n[5] modal.js：confirm / prompt 关闭 × 或 Esc 也能 settle');
  const modalSrc = loadSrc('modal.js');
  check('confirm 传了 onClose: () => done(false)', modalSrc.includes('onClose: () => done(false)'));
  check('prompt 传了 onClose: () => finish(null)', modalSrc.includes('onClose: () => finish(null)'));

  console.log('\n[6] main.js / scheduler.js / flow.js / editor.js / app.js 关键修复点');
  const mainSrc = loadRoot('main.js');
  check('main.js 在 setPath(userData) 之后申请单实例锁',
    mainSrc.indexOf("app.setPath('userData'") < mainSrc.indexOf('app.requestSingleInstanceLock()'));
  check('main.js 50MB 保护传 Error 避免 Promise 挂起',
    mainSrc.includes("req.destroy(new Error('响应体超过 50MB 上限'))"));
  check('main.js store:save 使用串行队列', mainSrc.includes('saveQueue = next.catch'));

  const schedSrc = loadSrc('scheduler.js');
  check('scheduler.js 永久任务不再依赖全局 isFinite(null)',
    schedSrc.includes("typeof s.durationMs === 'number' && Number.isFinite(s.durationMs) && s.durationMs > 0"));
  check('scheduler.js tick 校验节点是否仍存在',
    /for \(const \[reqId\] of \[\.\.\.active\]\)[\s\S]{0,160}Store\.findRequest\(reqId\)/.test(schedSrc));

  const flowSrc = loadSrc('flow.js');
  check('flow.js buildStepIterations 读取 step.body.urlencoded 和 formdata',
    flowSrc.includes('step.body.urlencoded') && flowSrc.includes('step.body.formdata'));
  check('flow.js renameFlow 同步更新 tab.draft.name',
    flowSrc.includes('t.flowId === flow.id && t.draft) t.draft.name = name'));

  const editorSrc = loadSrc('editor.js');
  check('editor.js currentReq 排除流程标签', editorSrc.includes('(t && !t.flowId) ? t.draft : null'));
  check('editor.js renderAuth / renderAutoHeaders 判空',
    /function renderAuth\(\) \{\s*const req = currentReq\(\);\s*if \(!req\) return;/.test(editorSrc)
    && /function renderAutoHeaders\(\) \{\s*const req = currentReq\(\);[\s\S]{0,60}if \(!req \|\| !box\) return;/.test(editorSrc));

  const appSrc = loadSrc('app.js');
  check('app.js 环境切换刷新生产红框',
    /U\.\$\('#envSelect'\)\.addEventListener\('change'[\s\S]{0,140}refreshEnvSelect\(\);/.test(appSrc));

  console.log('\n结果：' + passed + ' 通过 / ' + failed + ' 失败');
  process.exit(failed ? 1 : 0);
})();
