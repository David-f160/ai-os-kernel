const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { execSync, spawn } = require('child_process');
const Store = require('electron-store');

const store = new Store({
  name: 'ai-os-installer-settings',
  defaults: {
    username: '',
    password: '',
    rememberCredentials: false,
    lastImagePath: '',
    lastSelectedDrive: ''
  }
});

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 800,
    height: 650,
    minWidth: 700,
    minHeight: 600,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    },
    title: 'AI OS Kernel Installer',
    show: false
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

ipcMain.handle('get-usb-drives', async () => {
  try {
    // Use PowerShell to get USB drives - no external npm dependency
    const { execSync } = require('child_process');
    const psScript = `
      Get-Disk | Where-Object { $_.BusType -eq 'USB' -or $_.FriendlyName -like '*USB*' } |
      Select-Object Number, FriendlyName, Size, DevicePath |
      ConvertTo-Json -Compress
    `;
    const result = execSync(`powershell -NoProfile -Command "${psScript}"`, {
      encoding: 'utf8',
      timeout: 10000
    });

    let drives = [];
    try {
      drives = JSON.parse(result);
      if (!Array.isArray(drives)) drives = [drives];
    } catch (e) {
      return [];
    }

    return drives.map(drive => ({
      device: `\\\\.\\PhysicalDrive${drive.Number}`,
      displayName: drive.FriendlyName || `PhysicalDrive${drive.Number}`,
      size: formatBytes(drive.Size),
      sizeBytes: drive.Size,
      mountpoints: []
    }));
  } catch (error) {
    console.error('Error listing drives:', error);
    return [];
  }
});

ipcMain.handle('get-settings', async () => {
  return {
    username: store.get('username') || '',
    password: store.get('password') || '',
    rememberCredentials: store.get('rememberCredentials') || false,
    lastImagePath: store.get('lastImagePath') || '',
    lastSelectedDrive: store.get('lastSelectedDrive') || ''
  };
});

ipcMain.handle('save-settings', async (event, settings) => {
  if (settings.username !== undefined) store.set('username', settings.username);
  if (settings.password !== undefined) store.set('password', settings.password);
  if (settings.rememberCredentials !== undefined) store.set('rememberCredentials', settings.rememberCredentials);
  if (settings.lastImagePath !== undefined) store.set('lastImagePath', settings.lastImagePath);
  if (settings.lastSelectedDrive !== undefined) store.set('lastSelectedDrive', settings.lastSelectedDrive);
  return { success: true };
});

ipcMain.handle('select-image-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select AI OS Kernel Image',
    filters: [
      { name: 'Disk Images', extensions: ['img', 'iso', 'dd'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });

  if (!result.canceled && result.filePaths.length > 0) {
    const filePath = result.filePaths[0];
    store.set('lastImagePath', filePath);
    return { success: true, path: filePath };
  }
  return { success: false };
});

ipcMain.handle('write-image-to-usb', async (event, { imagePath, device, username, password }) => {
  return new Promise((resolve) => {
    if (!fs.existsSync(imagePath)) {
      resolve({ success: false, error: 'Image file not found' });
      return;
    }

    const scriptPath = path.join(__dirname, '..', 'scripts', 'write-usb.ps1');
    if (!fs.existsSync(scriptPath)) {
      resolve({ success: false, error: 'Write script not found' });
      return;
    }

    const args = [
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Device', device,
      '-Image', imagePath
    ];

    let credsPath = '';
    if (username && password) {
      credsPath = path.join(__dirname, '..', 'temp', 'ai-os-credentials.json');
      const tempDir = path.dirname(credsPath);
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }
      fs.writeFileSync(credsPath, JSON.stringify({ username, password }, null, 2));
      args.push('-Credentials', credsPath);
    }

    const psProcess = spawn('powershell.exe', args, {
      windowsVerbatimArguments: true,
      cwd: __dirname
    });

    let output = '';
    let errorOutput = '';

    psProcess.stdout.on('data', (data) => {
      const text = data.toString();
      output += text;
      mainWindow.webContents.send('write-progress', { type: 'stdout', data: text });
    });

    psProcess.stderr.on('data', (data) => {
      const text = data.toString();
      errorOutput += text;
      mainWindow.webContents.send('write-progress', { type: 'stderr', data: text });
    });

    psProcess.on('close', (code) => {
      // Cleanup temp credentials file
      if (credsPath && fs.existsSync(credsPath)) {
        try { fs.unlinkSync(credsPath); } catch (e) {}
      }

      if (code === 0) {
        resolve({ success: true, output });
      } else {
        resolve({ success: false, error: errorOutput || output || `Process exited with code ${code}` });
      }
    });

    psProcess.on('error', (err) => {
      if (credsPath && fs.existsSync(credsPath)) {
        try { fs.unlinkSync(credsPath); } catch (e) {}
      }
      resolve({ success: false, error: err.message });
    });
  });
});

ipcMain.handle('open-output-folder', async () => {
  const outputDir = path.join(__dirname, '..', 'output');
  if (fs.existsSync(outputDir)) {
    shell.openPath(outputDir);
  }
});

ipcMain.handle('download-latest-image', async () => {
  const { shell } = require('electron');
  await shell.openExternal('https://github.com/David-f160/ai-os-kernel/releases');
  return { success: true };
});

ipcMain.handle('list-output-images', async () => {
  const outputDir = path.join(__dirname, '..', 'output');
  const images = [];

  if (!fs.existsSync(outputDir)) {
    return images;
  }

  const files = fs.readdirSync(outputDir);
  for (const file of files) {
    const filePath = path.join(outputDir, file);
    if (fs.statSync(filePath).isFile()) {
      const ext = path.extname(file).toLowerCase();
      if (ext === '.iso' || ext === '.img' || ext === '.dd') {
        images.push({
          name: file,
          path: filePath
        });
      }
    }
  }

  // Sort by modification time, newest first
  images.sort((a, b) => {
    const aStat = fs.statSync(a.path);
    const bStat = fs.statSync(b.path);
    return bStat.mtimeMs - aStat.mtimeMs;
  });

  return images;
});

function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}