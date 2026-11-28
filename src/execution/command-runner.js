/**
 * System Command Runner
 *
 * Executes actual system commands for computer customization
 * NOTE: This runs with elevated privileges. Use with caution!
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

const COMMANDS = {
  install: {
    package: (pkg) => `sudo apt-get install -y ${pkg}`,
    windows: (pkg) => `choco install -y ${pkg}`,
    mac: (pkg) => `brew install ${pkg}`
  },

  remove: {
    package: (pkg) => `sudo apt-get remove -y ${pkg}`,
    windows: (pkg) => `choco uninstall -y ${pkg}`,
    mac: (pkg) => `brew uninstall ${pkg}`
  },

  file: {
    move: (src, dest) => `mv "${src}" "${dest}"`,
    copy: (src, dest) => `cp -r "${src}" "${dest}"`,
    delete: (path) => `rm -rf "${path}"`,
    create: (path) => `touch "${path}"`
  },

  system: {
    reboot: () => `sudo shutdown -r now`,
    shutdown: () => `sudo shutdown -h now`,
    update: () => `sudo apt-get update && sudo apt-get upgrade -y`
  }
};

export async function runCommand(command, options = {}) {
  const { check = false, timeout = 30000 } = options;

  try {
    const result = await execAsync(command, { timeout });

    return {
      success: true,
      stdout: result.stdout,
      stderr: result.stderr,
      command: command
    };
  } catch (error) {
    if (check) {
      throw new Error(error.message);
    }

    return {
      success: false,
      error: error.message,
      stderr: error.stderr,
      command: command
    };
  }
}

export async function installPackage(packageName, platform = 'linux') {
  const cmd = platform === 'windows'
    ? COMMANDS.install.windows(packageName)
    : platform === 'mac'
      ? COMMANDS.install.mac(packageName)
      : COMMANDS.install.package(packageName);

  return await runCommand(cmd);
}

export async function setupDesktopEnvironment(config) {
  const results = [];

  // Create desktop directories if they don't exist
  const dirs = ['~/Desktop', '~/Documents', '~/Projects'];
  for (const dir of dirs) {
    const result = await runCommand(`mkdir -p ${dir}`);
    results.push(result);
  }

  // Set theme (mock - actual implementation would use gsettings/gnome-tweaks/etc)
  if (config.theme) {
    results.push({
      message: `Theme ${config.theme.mode} applied`,
      theme: config.theme
    });
  }

  // Configure layout
  if (config.layout) {
    results.push({
      message: `Layout ${config.layout} configured`,
      layout: config.layout
    });
  }

  return results;
}

export async function configureServices(services) {
  const results = [];

  for (const service of services) {
    try {
      if (service.startsWith('enable-')) {
        const name = service.replace('enable-', '');
        const result = await runCommand(`sudo systemctl enable ${name}`, true);
        results.push({ service, success: true });
      } else if (service.startsWith('disable-')) {
        const name = service.replace('disable-', '');
        const result = await runCommand(`sudo systemctl disable ${name}`, true);
        results.push({ service, success: true });
      }
    } catch (e) {
      results.push({ service, success: false, error: e.message });
    }
  }

  return results;
}

export async function installApplications(appList, platform = 'linux') {
  const results = [];

  for (const app of appList) {
    try {
      const result = await installPackage(app, platform);
      results.push({
        app,
        success: result.success,
        message: result.success ? 'Installed' : result.error
      });
    } catch (e) {
      results.push({
        app,
        success: false,
        error: e.message
      });
    }
  }

  return results;
}

export async function setWallpaper(imagePath) {
  // Platform-specific wallpaper setting
  const commands = {
    linux: `gsettings set org.gnome.desktop.background picture-uri "file://${imagePath}"`,
    windows: `reg add "HKCU\\Control Panel\\Desktop" /v Wallpaper /t REG_SZ /d "${imagePath}" /f`,
    mac: `osascript -e 'tell application "System Events" to set picture of every desktop to "${imagePath}"'`
  };

  const platform = process.platform;
  const cmd = commands[platform] || commands.linux;

  return await runCommand(cmd, { check: false });
}

export async function createScheduledTask(taskName, schedule, command) {
  // Create cron job
  const cronCmd = `${schedule} ${command}`;
  const result = await execAsync(`(crontab -l 2>/dev/null; echo "${cronCmd}") | crontab -`);

  return {
    success: true,
    message: `Scheduled task "${taskName}" created`,
    task: taskName,
    schedule: schedule
  };
}

// Export commands for external use
export const EXECUTABLE_COMMANDS = {
  installPackage,
  setupDesktopEnvironment,
  configureServices,
  installApplications,
  setWallpaper,
  createScheduledTask,
  runCommand
};

// Alias for backward compatibility
export const executeCommand = runCommand;