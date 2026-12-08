const { app, BrowserWindow, ipcMain, shell, session, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

// 显卡驱动异常导致白屏/崩溃时的兜底开关（设置环境变量 JOBPILOT_NO_GPU=1 再启动）
if (process.env.JOBPILOT_NO_GPU === '1') {
  app.disableHardwareAcceleration();
}

if (!app.isPackaged) {
  const devProfile = path.join(app.getPath('appData'), 'JobPilot-dev');
  fs.mkdirSync(devProfile, { recursive: true });
  app.setPath('userData', devProfile);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;

/** 数据目录：优先放在程序目录下的 data/，整包拷到另一台电脑时能带上记录；不可写则退回用户目录 */
function resolveDataDir() {
  const base = app.isPackaged ? path.dirname(process.execPath) : __dirname;
  const preferred = path.join(base, 'data');
  try {
    fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch (_) {
    const fallback = path.join(app.getPath('userData'), 'data');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

const DATA_DIR = resolveDataDir();
const STORE_FILE = path.join(DATA_DIR, 'store.json');

const DEFAULT_CONFIG = {
  greeting: '您好，我是应届毕业生，专业方向与岗位高度匹配，简历已附上，期待与您进一步沟通，谢谢！',
  sendGreeting: true,
  includeTitle: ['实习', '校招', '应届'],
  excludeTitle: ['销售', '外包', '中介', '讲师', '兼职'],
  cityKeywords: [],
  salaryMinK: 0,
  companyBlacklist: [],
  maxPerRound: 40,
  maxPerDay: 80,
  skipChated: true,
  skipSameCompany: true,
  autoNextPage: true,
  maxPages: 8,
  paceLevel: 'normal',
  dryRun: true
};

function emptyStore() {
  return {
    version: 1,
    config: { ...DEFAULT_CONFIG },
    delivered: [],
    runtime: { date: '', deliveredToday: 0, lastRunAt: 0 }
  };
}

let storeCache = null;

function loadStore() {
  if (storeCache) return storeCache;
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
  } catch (_) {
    raw = null;
  }
  const base = emptyStore();
  if (raw && typeof raw === 'object') {
    storeCache = {
      version: 1,
      config: { ...base.config, ...(raw.config || {}) },
      delivered: Array.isArray(raw.delivered) ? raw.delivered : [],
      runtime: { ...base.runtime, ...(raw.runtime || {}) }
    };
  } else {
    storeCache = base;
  }
  return storeCache;
}

let saveTimer = null;

function persistStore(immediate) {
  const write = () => {
    saveTimer = null;
    const tmp = `${STORE_FILE}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(storeCache, null, 2), 'utf8');
      fs.renameSync(tmp, STORE_FILE);
    } catch (err) {
      console.error('保存数据失败', err);
    }
  };
  if (immediate) {
    if (saveTimer) clearTimeout(saveTimer);
    write();
    return;
  }
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(write, 400);
}

function todayKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#f5f6f8',
    title: 'JobPilot 求职助手',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  bindFullscreenKeys(mainWindow.webContents);

  mainWindow.on('enter-full-screen', () => mainWindow.webContents.send('app:fullscreen', true));
  mainWindow.on('leave-full-screen', () => mainWindow.webContents.send('app:fullscreen', false));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function bindFullscreenKeys(contents) {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !mainWindow || mainWindow.isDestroyed()) return;
    const active = mainWindow.isFullScreen();
    if (input.key !== 'F11' && !(input.key === 'Escape' && active)) return;
    event.preventDefault();
    if (!input.isAutoRepeat) mainWindow.setFullScreen(!active);
  });
}

/** webview 挂载前统一加固：只允许 https，去掉 Electron 痕迹 */
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'webview') {
    bindFullscreenKeys(contents);
    // 站内 window.open（比如「立即沟通」新开聊天窗）不在外部浏览器打开，改由宿主页面接管，避免打断投递流程
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url) && mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.webContents.send('webview-open-url', url);
        } catch (_) { /* ignore */ }
      }
      return { action: 'deny' };
    });
  }
});

app.whenReady().then(() => {
  const bossSession = session.fromPartition('persist:boss');
  bossSession.setUserAgent(CHROME_UA);
  // 页面里的 navigator.userAgentData 也保持一致，避免版本号对不上
  bossSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'clipboard-read' || permission === 'notifications');
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (storeCache) persistStore(true);
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  chrome: process.versions.chrome,
  electron: process.versions.electron,
  dataDir: DATA_DIR,
  ua: CHROME_UA
}));

ipcMain.handle('app:toggle-fullscreen', (event) => {
  if (mainWindow && event.sender === mainWindow.webContents) {
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
  }
});

ipcMain.handle('store:get', () => {
  const s = loadStore();
  const today = todayKey();
  if (s.runtime.date !== today) {
    s.runtime.date = today;
    s.runtime.deliveredToday = 0;
    persistStore();
  }
  return JSON.parse(JSON.stringify(s));
});

ipcMain.handle('store:save-config', (_e, config) => {
  const s = loadStore();
  s.config = { ...s.config, ...(config || {}) };
  persistStore(true);
  return { ok: true, config: s.config };
});

ipcMain.handle('store:add-delivered', (_e, rows) => {
  const s = loadStore();
  const list = Array.isArray(rows) ? rows : [rows];
  const known = new Set(s.delivered.map((r) => r.jobId));
  for (const row of list) {
    if (!row || !row.jobId || known.has(row.jobId)) continue;
    known.add(row.jobId);
    s.delivered.push(row);
    s.runtime.deliveredToday = (s.runtime.deliveredToday || 0) + 1;
  }
  s.runtime.date = todayKey();
  persistStore(true);
  return { ok: true, count: s.delivered.length, today: s.runtime.deliveredToday };
});

ipcMain.handle('store:clear-delivered', () => {
  const s = loadStore();
  s.delivered = [];
  persistStore(true);
  return { ok: true };
});

ipcMain.handle('store:set-runtime', (_e, patch) => {
  const s = loadStore();
  s.runtime = { ...s.runtime, ...(patch || {}) };
  persistStore();
  return { ok: true };
});

ipcMain.handle('open-external', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
  return { ok: true };
});

ipcMain.handle('export-log', async (_e, text) => {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const res = await dialog.showSaveDialog(mainWindow, {
    title: '导出运行日志',
    defaultPath: path.join(DATA_DIR, `log-${stamp}.txt`),
    filters: [{ name: '文本', extensions: ['txt'] }]
  });
  if (res.canceled || !res.filePath) return { ok: false };
  try {
    fs.writeFileSync(res.filePath, String(text || ''), 'utf8');
    return { ok: true, filePath: res.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
