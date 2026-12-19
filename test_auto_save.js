/* 发送时自动保存：点「发送」不再需要先手动点「保存」
   规则：已入库且有改动的请求 → 草稿写回集合节点、dirty 清除；
        新建未归属 / 无改动 / 流程标签 → 不动 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const loadSrc = (f) => fs.readFileSync(path.join(__dirname, 'src', 'js', f), 'utf8');

let passed = 0;
let failed = 0;
const check = (name, cond, extra) => {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
};

const mkEl = () => ({
  tagName: 'DIV', className: '', textContent: '', innerHTML: '', hidden: false,
  value: '', checked: false, disabled: false, style: {}, dataset: {}, children: [],
  classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
  setAttribute() {}, removeAttribute() {}, getAttribute() { return null; },
  addEventListener() {}, removeEventListener() {}, remove() {},
  appendChild(c) { this.children.push(c); return c; },
  querySelectorAll: () => [], querySelector: () => null,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, bottom: 0, right: 0 })
});

const ctx = {
  console, JSON, Math, Date, Array, Object, String, Number, Boolean, RegExp, Map, Set,
  parseInt, setTimeout, clearTimeout,
  document: {
    createElement: mkEl, createTextNode: (t) => ({ text: t }),
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: mkEl()
  },
  navigator: {},
  window: { api: { saveStore: async () => ({ ok: true }) }, addEventListener() {} }
};
vm.createContext(ctx);
vm.runInContext(loadSrc('util.js') + '\nthis.__U=U;', ctx); ctx.U = ctx.__U;
vm.runInContext(loadSrc('store.js') + '\nthis.__Store=Store;', ctx); ctx.Store = ctx.__Store;

let treeRenders = 0;
ctx.Tree = { render: () => { treeRenders++; } };
ctx.UI = { toast() {}, confirm: async () => true };
ctx.App = { refreshEnvSelect() {}, refreshTokenChip() {} };
ctx.Editor = {};
ctx.Flow = null;
ctx.Http = { send: async () => ({ res: {}, meta: {}, config: {} }) };

vm.runInContext(loadSrc('editor.js') + '\nthis.__Editor=Editor;', ctx);
const Store = ctx.Store;
const U = ctx.U;
const Editor = ctx.__Editor;

/* 桩 DOM：U.$ 一律返回假元素即可（renderTabs 只重建 #tabs） */
const fakeRoot = mkEl();
U.$ = () => fakeRoot;
U.$$ = () => [];

const setup = () => {
  const col = Store.newCollection('集合A');
  const node = Store.newRequest('原请求');
  node.url = '{{baseUrl}}/old';
  node.params = [{ key: 'pageNum', value: '1', enabled: true }];
  col.items = [node];
  Store.state.collections = [col];

  const tab = { id: 'tab_draft', refId: node.id, flowId: null, dirty: true, draft: U.clone(node) };
  tab.draft.url = '{{baseUrl}}/new';
  tab.draft.name = '改过名的请求';
  tab.draft.params.push({ key: 'pageSize', value: '10', enabled: true });
  Store.state.tabs = [tab];
  Store.state.activeTabId = tab.id;
  return { col, node, tab };
};

(async () => {
  console.log('\n[1] 有改动 + 已在集合里 → 自动写回');
  let { node, tab } = setup();
  treeRenders = 0;
  const r1 = Editor.autoSaveForSend(tab);
  check('返回 true（确实保存了）', r1 === true);
  check('集合节点 url 已更新', node.url === '{{baseUrl}}/new', node.url);
  check('集合节点名字已更新', node.name === '改过名的请求', node.name);
  check('集合节点 params 已更新（新增的也在）', node.params.length === 2 && node.params[1].key === 'pageSize');
  check('节点 id 保持不变', node.id === tab.refId);
  check('标签 dirty 已清除（未保存圆点消失）', tab.dirty === false);
  check('集合树刷新了一次', treeRenders === 1, 'renders=' + treeRenders);
  check('草稿里不会混进节点的旧字段', !('dirty' in node));

  console.log('\n[2] 无改动 / 不适用 → 不动');
  treeRenders = 0;
  check('再调用一次（dirty=false）不重复保存', Editor.autoSaveForSend(tab) === false && treeRenders === 0);

  const fresh = { id: 't_new', refId: null, dirty: true, draft: Store.newRequest('新请求') };
  check('新建请求（还没归属集合）不自动保存（避免弹窗打断发送）', Editor.autoSaveForSend(fresh) === false);
  check('…仍保持 dirty，用户之后可手动保存', fresh.dirty === true);

  const flowTab = { id: 't_flow', refId: null, flowId: 'flow_1', dirty: true, draft: { type: 'flow', name: '流程' } };
  check('流程标签不走请求自动保存', Editor.autoSaveForSend(flowTab) === false);

  const ghost = { id: 't_ghost', refId: 'req_not_exist', dirty: true, draft: Store.newRequest('已删除的请求') };
  check('请求在集合里已不存在 → 跳过（不报错）', Editor.autoSaveForSend(ghost) === false);

  check('空 tab 不崩', Editor.autoSaveForSend(null) === false);

  console.log('\n[3] 发送流程里的位置');
  const src = loadSrc('editor.js');
  check('send() 在确认之后、发送之前自动保存',
    /if \(!confirmed \|\| sending\) return;[\s\S]{0,260}autoSaveForSend\(tab\)[\s\S]{0,120}sending = true;/.test(src));
  check('自动保存在 Http.send 之前',
    src.indexOf('autoSaveForSend(tab);', src.indexOf('async function send()'))
      < src.indexOf('await Http.send(req', src.indexOf('async function send()')));
  check('生产确认取消时不会跑到自动保存', 
    src.indexOf('if (!confirmed || sending) return;') < src.indexOf('autoSaveForSend(tab);', src.indexOf('async function send()')));
  check('只对 dirty 的保存（避免每次发送都重建树）', /if \(!tab\.dirty\) return false;/.test(src));
  check('只对 refId 存在的保存', /if \(!tab \|\| tab\.flowId \|\| !tab\.refId\) return false;/.test(src));
  check('导出 autoSaveForSend', src.includes('autoSaveForSend'));

  console.log('\n结果：' + passed + ' 通过 / ' + failed + ' 失败');
  process.exit(failed ? 1 : 0);
})();
