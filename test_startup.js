/* 启动相关的健壮性
   1) 单实例：避免两个进程同时写 workspace.json 互相覆盖
   2) 记住窗口大小/位置/最大化
   3) 等界面数据渲染完再显示窗口（不再先空壳后突然填充） */
const fs = require('fs');
const path = require('path');

const loadRoot = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

let passed = 0;
let failed = 0;
const check = (name, cond, extra) => {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
};

const main = loadRoot('main.js');
const preload = loadRoot('preload.js');
const app = fs.readFileSync(path.join(__dirname, 'src', 'js', 'app.js'), 'utf8');

console.log('\n[1] 单实例锁');
check('申请了单实例锁', main.includes('app.requestSingleInstanceLock()'));
check('拿不到锁就退出', /if \(!hasSingleInstanceLock\) app\.quit\(\)/.test(main));
check('第二个实例会聚焦已有窗口', /app\.on\('second-instance'[\s\S]{0,260}mainWindow\.focus\(\)/.test(main));
check('窗口最小化时先还原', /isMinimized\(\)\) mainWindow\.restore\(\)/.test(main));
check('自检模式不抢锁（否则机器上有实例时自检起不来）',
  /const hasSingleInstanceLock = IS_SELFTEST \? true : app\.requestSingleInstanceLock\(\)/.test(main));
check('没拿到锁就不创建窗口', /whenReady[\s\S]{0,80}if \(!hasSingleInstanceLock\) return;/.test(main));

console.log('\n[2] 窗口状态记忆');
check('有 window.json 路径', main.includes("path.join(DATA_DIR, 'window.json')"));
check('读取窗口状态', /function readWindowState\(\)/.test(main));
check('用 getNormalBounds（最大化时也能记住还原尺寸）', main.includes('mainWindow.getNormalBounds()'));
check('保存最大化状态', /maximized: mainWindow\.isMaximized\(\)/.test(main));
check('关闭时保存（close 事件，而非 closed）', /mainWindow\.on\('close', \(\) => saveWindowState\(\)\)/.test(main));
check('启动时应用记住的宽高', /const winW = ws \? Math\.max\(1080/.test(main));
check('最小尺寸兜底（1080×640）', main.includes('Math.max(1080, Math.min(5000') && main.includes('Math.max(640, Math.min(3000'));
check('位置越界检测（拔掉外接屏不会跑到屏幕外）', /function isVisibleOnSomeDisplay\(b\)/.test(main));
check('只有坐标落在屏幕内才套用', /&& isVisibleOnSomeDisplay\(\{ x: ws\.x/.test(main));
check('最大化在 show 之后恢复', /mainWindow\.show\(\);[\s\S]{0,80}if \(ws && ws\.maximized\) mainWindow\.maximize\(\)/.test(main));
check('自检模式不读窗口状态（不污染真实布局）', main.includes('const ws = IS_SELFTEST ? null : readWindowState()'));

console.log('\n[3] 渲染完成后再显示');
check('主进程监听 app:ready', main.includes("ipcMain.on('app:ready', showOnce)"));
check('有 2.5 秒兜底（渲染失败也能看到界面）', /setTimeout\(showOnce, 2500\)/.test(main));
check('不会重复显示（shown 标志）', /if \(shown \|\| IS_SELFTEST \|\| !mainWindow/.test(main));
check('自检模式仍然不显示窗口', /IS_SELFTEST \|\| !mainWindow/.test(main));
check('窗口重复创建时清掉旧监听', main.includes("ipcMain.removeAllListeners('app:ready')"));
check('preload 暴露 ready', preload.includes('ready: () => ipcRenderer.send') && preload.includes("'app:ready'"));
check('init 完成后发 ready', /init\(\)\.then\(\(\) => \{[\s\S]{0,160}window\.api\.ready/.test(app));
check('init 失败不会发 ready（走兜底 + 显示错误页）',
  app.indexOf('window.api.ready') < app.indexOf('\u542f\u52a8\u5931\u8d25'));

console.log('\n[4] 清理保存中断的临时文件');
check('启动时清理残留 tmp', /function cleanupStaleTmp\(\)/.test(main));
check('只删 1 小时前的（不误删正在写的）', /Date\.now\(\) - 60 \* 60 \* 1000/.test(main));
check('只删 workspace.json.tmp- 前缀', main.includes("startsWith('workspace.json.tmp-')"));
check('自检模式不清理（保护测试数据）', /function cleanupStaleTmp\(\) \{\s*if \(IS_SELFTEST\) return;/.test(main));
check('启动时调用（创建窗口前）',
  main.indexOf('cleanupStaleTmp();') < main.indexOf('createWindow();', main.indexOf('cleanupStaleTmp();')));

console.log('\n[5] 没有把旧逻辑改坏');
check('不再用 ready-to-show 直接 show', !main.includes("once('ready-to-show'"));
check('窗口仍然 show:false 起始（避免闪白）', /show: false/.test(main));
check('原有关闭清理保留', main.includes("mainWindow.on('closed', () => { mainWindow = null; })"));
check('无语法残留（花括号配对检查）',
  (main.match(/\{/g) || []).length === (main.match(/\}/g) || []).length);

console.log('\n结果：' + passed + ' 通过 / ' + failed + ' 失败');
process.exit(failed ? 1 : 0);
