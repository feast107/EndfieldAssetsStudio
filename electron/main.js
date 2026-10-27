'use strict';
const { app, BrowserWindow, Menu, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { startStaticServer } = require('./server');

// 资源根目录：
//  - 打包后：<resources>/studio（electron-builder extraResources 拷进来的）
//  - 开发态：优先用 build/studio（prepare-assets 生成），否则直接用 mirror 里的原始目录
function resolveRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'studio');
  }
  const prepared = path.join(__dirname, '..', 'build', 'studio');
  if (fs.existsSync(path.join(prepared, 'viewer.html'))) return prepared;
  return path.join(__dirname, '..', 'mirror', 'assets.warfarin.wiki', 'studio',
    '37a37a191b0bc238e4e2db4867069bae');
}

let win = null;
let srv = null;

async function createWindow() {
  const root = resolveRoot();
  srv = await startStaticServer(root);
  const url = `http://127.0.0.1:${srv.port}/viewer.html`;
  console.log('[endfield] serving', root, '->', url);

  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#11141a',
    title: 'Endfield 本地模型预览',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // 关掉后台节流：窗口失焦时 VTS 面捕/眨眼仍保持流畅
      backgroundThrottling: false,
    },
  });

  win.loadURL(url);

  // 外部链接交给系统浏览器；禁止页面把窗口导航到别处
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:/i.test(u) && !/127\.0\.0\.1/.test(u)) shell.openExternal(u);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, u) => {
    if (!u.startsWith(`http://127.0.0.1:${srv.port}`)) e.preventDefault();
  });

  // 快捷键：F11 全屏，F12 开发者工具，F5 重新加载
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); }
    else if (input.key === 'F12') { win.webContents.toggleDevTools(); }
    else if (input.key === 'F5') { win.webContents.reload(); }
  });

  win.on('closed', () => { win = null; });
}

// 便携版不需要菜单栏
Menu.setApplicationMenu(null);

app.whenReady().then(createWindow);

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
  if (srv && srv.server) { try { srv.server.close(); } catch (_) {} }
  app.quit();
});
