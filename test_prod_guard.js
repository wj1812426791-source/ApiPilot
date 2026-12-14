/* 环境确认（生产环境发送前二次确认）
   - 默认「测试环境」，不打扰日常
   - 标记「生产环境」后：发送请求 / 运行流程 都先弹窗确认 */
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

const ctx = {
  console, JSON, Math, Date, Array, Object, String, Number, Boolean, RegExp, Map, Set,
  parseInt, setTimeout, clearTimeout, document: {}, navigator: {},
  window: { api: {}, addEventListener() {} }
};
vm.createContext(ctx);

let confirmCalls = [];
let confirmAnswer = true;
ctx.UI = {
  confirm: async (msg, opts) => { confirmCalls.push({ msg, opts }); return confirmAnswer; },
  toast() {}, contextMenu() {}
};

vm.runInContext(loadSrc('util.js') + '\nthis.__U=U;', ctx); ctx.U = ctx.__U;
vm.runInContext(loadSrc('store.js') + '\nthis.__Store=Store;', ctx); ctx.Store = ctx.__Store;
vm.runInContext(loadSrc('editor.js') + '\nthis.__Editor=Editor;', ctx);
const Store = ctx.Store;
const Editor = ctx.__Editor;

(async () => {
  console.log('\n[1] 默认是测试环境');
  const fresh = Store.newEnvironment('新环境');
  check('新环境 kind = test', fresh.kind === 'test', String(fresh.kind));

  console.log('\n[2] 载入时迁移 kind');
  ctx.window.api.loadStore = async () => ({
    ok: true,
    data: {
      environments: [
        { id: 'a', name: '生产库', kind: 'prod' },
        { id: 'b', name: '测试库' },
        { id: 'c', name: '乱写的', kind: 'whatever' }
      ],
      collections: [], activeEnvId: 'a'
    }
  });
  await Store.load();
  check('kind=prod 保留', Store.state.environments[0].kind === 'prod', Store.state.environments[0].kind);
  check('没有 kind 的老数据 → test', Store.state.environments[1].kind === 'test', Store.state.environments[1].kind);
  check('非法 kind → test', Store.state.environments[2].kind === 'test', Store.state.environments[2].kind);

  console.log('\n[3] confirmProdSend');
  confirmCalls = [];
  check('测试环境直接放行、不弹窗',
    (await Editor.confirmProdSend({ name: '测试库', kind: 'test' }, '发送这个请求')) === true
    && confirmCalls.length === 0);
  check('老环境没有 kind 字段也放行（按测试处理）',
    (await Editor.confirmProdSend({ name: '老环境' }, '发送这个请求')) === true
    && confirmCalls.length === 0);
  check('没有环境时放行', (await Editor.confirmProdSend(null)) === true && confirmCalls.length === 0);

  confirmCalls = []; confirmAnswer = true;
  const r1 = await Editor.confirmProdSend({ name: '轻纺生产', kind: 'prod' }, '发送这个请求');
  check('生产环境会弹窗', confirmCalls.length === 1 && r1 === true);
  check('弹窗文案包含环境名', confirmCalls[0].msg.includes('轻纺生产'), confirmCalls[0].msg);
  check('弹窗文案标出「生产环境」', confirmCalls[0].msg.includes('生产环境'), confirmCalls[0].msg);
  check('走危险按钮样式', confirmCalls[0].opts && confirmCalls[0].opts.danger === true);

  confirmCalls = []; confirmAnswer = false;
  const r2 = await Editor.confirmProdSend({ name: '轻纺生产', kind: 'prod' }, '运行这条流程');
  check('点取消返回 false（调用方应中止）', r2 === false && confirmCalls.length === 1);
  check('文案按动作变化（运行流程）', confirmCalls[0].msg.includes('运行这条流程'), confirmCalls[0].msg);

  console.log('\n[4] 接线');
  const editorSrc = loadSrc('editor.js');
  const flowSrc = loadSrc('flow.js');
  const envSrc = loadSrc('env.js');
  const appSrc = loadSrc('app.js');

  check('send() 在发送前先确认',
    /async function send\(\)[\s\S]{0,600}confirmProdSend\(Store\.activeEnv\(\), '发送这个请求'\)/.test(editorSrc));
  check('确认在 Http.send 之前',
    editorSrc.indexOf("confirmProdSend(Store.activeEnv(), '发送这个请求')") < editorSrc.indexOf('await Http.send(req'));
  check('流程运行前也确认一次',
    /async function runFlow[\s\S]{0,900}confirmProdSend\(Store\.activeEnv\(\), '运行这条流程'\)/.test(flowSrc));
  check('确认在 flowRunning = true 之前（避免占用运行中状态）',
    flowSrc.indexOf("confirmProdSend(Store.activeEnv(), '运行这条流程')") < flowSrc.indexOf('flowRunning = true;'));

  check('环境详情有「环境确认」下拉', envSrc.includes("text: '环境确认'"));
  check('下拉含测试/生产两个选项',
    envSrc.includes("value: 'test', text: '测试环境'") && envSrc.includes("value: 'prod'"));
  check('切换时写入 env.kind 并持久化', /env\.kind = kindSel\.value === 'prod' \? 'prod' : 'test';[\s\S]{0,60}Store\.save\(\)/.test(envSrc));
  check('环境列表给生产环境加红标', /env\.kind === 'prod' \? U\.el\('span', \{ class: 'badge prod'/.test(envSrc));
  check('顶部下拉文本标出「（生产）」', appSrc.includes("'（生产）'"));
  check('顶部下拉加 is-prod 样式类', appSrc.includes("classList.toggle('is-prod'"));

  const css = fs.readFileSync(path.join(__dirname, 'src', 'css', 'app.css'), 'utf8');
  check('样式里有 .badge.prod', css.includes('.badge.prod'));
  check('样式里有 .env-select.is-prod', css.includes('.env-select.is-prod'));

  console.log('\n结果：' + passed + ' 通过 / ' + failed + ' 失败');
  process.exit(failed ? 1 : 0);
})();
