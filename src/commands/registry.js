/**
 * Command registry + execution service — the ONLY things the AI
 * may do to this PC, by voice, chat or dashboard command button.
 *
 * Safety shape (this is the whole point of the module):
 * - Fixed allowlist. A command id names one entry below; there is
 *   no way to supply a binary, a path, a URL or shell text. Every
 *   OS program runs through execFile with a fixed argument array
 *   (shell: false, always), chosen per platform in code.
 * - Every attempt is permission-checked server-side against
 *   configs/permissions.json categories, and confirmation-required
 *   categories (network-connect, system-actions, power) only run
 *   after a single-use, expiring confirmation token is presented.
 *   Permission is re-checked at confirm time, so turning a category
 *   off also cancels anything already waiting for confirmation.
 * - Arguments are validated strictly: unknown keys are refused,
 *   and any password/secret-shaped key is refused outright.
 *   WiFi passwords never travel through this API — secured
 *   networks stay in the WiFi widget flow.
 * - Model output never selects commands. Chat/voice intents are
 *   mapped deterministically from the user's own words in
 *   intent.js; this service only executes ids it is handed by
 *   that mapper or by an authenticated button press.
 * - Every outcome (executed / confirmation-required / refused) is
 *   written to the audit log with no arguments or prompt text.
 *
 * Testability: execFile, platform, clock, confirmation TTL and
 * the live OS pieces (theme/layout managers, WiFi manager, games)
 * are all injectable via options / context, so tests assert exact
 * argv without launching or shutting down anything real.
 */

import { execFile as nodeExecFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { validateSsid } from '../network/manager.js';
import { WIDGETS } from '../ui/layout.js';
import { PermissionsStore, PERMISSION_CATEGORIES } from './permissions.js';
import { AuditLog } from './audit.js';

export const COMMAND_SOURCES = ['voice', 'chat', 'button'];
export const CONFIRMATION_TTL_MS = 2 * 60 * 1000;

const SECRET_ARG_KEY = /pass(word|phrase)?|secret|token|api[-_]?key|credential|private/i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Default execFile runner: fixed argv, no shell. GUI apps
 * (calculator, file manager) stay open, so success means "the
 * process spawned and did not immediately fail" — we wait briefly
 * for an early exit/error, then leave the app running detached
 * from our bookkeeping (unref). A missing binary (ENOENT) or a
 * fast non-zero exit rejects, so callers can try the next
 * allowlisted binary or report honestly.
 */
export function defaultExecFile(file, args, options = {}) {
  const waitMs = options.waitMs ?? 1500;
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = nodeExecFile(file, args, {
      shell: false,
      windowsHide: true,
      timeout: options.timeoutMs ?? 15000,
      maxBuffer: 256 * 1024
    }, (error, stdout, stderr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr, exited: true });
      }
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      // Still running after the grace period = a GUI app that
      // opened fine. Do not kill it; just stop waiting on it.
      try { child.unref(); } catch { /* already gone */ }
      resolve({ stdout: '', stderr: '', exited: false, spawned: true });
    }, waitMs);
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

/**
 * Fixed per-platform program tables. Each entry is a list of
 * [file, args] candidates tried in order; the first that spawns
 * wins, and if every candidate is missing the command is refused
 * honestly. Nothing here is ever built from user input — the only
 * interpolated value is the owner's home directory (server-side)
 * for "open file manager at home" fallbacks.
 */
export function platformPrograms(commandId, platform, home = homedir()) {
  const table = {
    'open-calculator': {
      win32: [['calc.exe', []]],
      linux: [['gnome-calculator', []], ['kcalc', []], ['xcalc', []]],
      darwin: [['open', ['-a', 'Calculator']]]
    },
    'open-file-manager': {
      win32: [['explorer.exe', [home]]],
      linux: [['nautilus', [home]], ['dolphin', [home]], ['thunar', [home]], ['xdg-open', [home]]],
      darwin: [['open', ['-a', 'Finder', home]]]
    },
    'open-browser': {
      win32: [['rundll32.exe', ['url.dll,FileProtocolHandler', 'about:blank']]],
      linux: [['xdg-open', ['about:blank']]],
      darwin: [['open', ['about:blank']]]
    },
    'open-terminal': {
      win32: [['wt.exe', []], ['cmd.exe', []]],
      linux: [['gnome-terminal', []], ['konsole', []], ['xfce4-terminal', []], ['xterm', []]],
      darwin: [['open', ['-a', 'Terminal']]]
    },
    'lock-screen': {
      win32: [['rundll32.exe', ['user32.dll,LockWorkStation']]],
      linux: [['xdg-screensaver', ['lock']], ['loginctl', ['lock-session']]],
      darwin: [['pmset', ['displaysleep']]]
    },
    'power-shutdown': {
      win32: [['shutdown.exe', ['/s', '/t', '0']]],
      linux: [['systemctl', ['poweroff']]],
      darwin: [['osascript', ['-e', 'tell application "System Events" to shut down']]]
    },
    'power-restart': {
      win32: [['shutdown.exe', ['/r', '/t', '0']]],
      linux: [['systemctl', ['reboot']]],
      darwin: [['osascript', ['-e', 'tell application "System Events" to restart']]]
    },
    'power-sleep': {
      win32: [['rundll32.exe', ['powrprof.dll,SetSuspendState', '0', '1', '0']]],
      linux: [['systemctl', ['suspend']]],
      darwin: [['osascript', ['-e', 'tell application "System Events" to sleep']]]
    }
  };
  return table[commandId]?.[platform] || null;
}

const SYSTEM_ACTION_LABELS = {
  'open-calculator': 'calculator',
  'open-file-manager': 'file manager',
  'open-browser': 'browser',
  'open-terminal': 'terminal',
  'lock-screen': 'lock screen'
};

const POWER_LABELS = {
  'power-shutdown': 'Shutting down',
  'power-restart': 'Restarting',
  'power-sleep': 'Putting this computer to sleep'
};

/** Run the first allowlisted candidate that spawns. */
async function runPlatformProgram(commandId, ctx) {
  const platform = ctx.platform || process.platform;
  const candidates = platformPrograms(commandId, platform, ctx.homeDir || homedir());
  if (!candidates) {
    return {
      ok: false,
      message: `That is not supported on this platform (${platform}) yet — nothing was run.`
    };
  }
  const exec = ctx.execFile || defaultExecFile;
  let lastError = null;
  for (const [file, args] of candidates) {
    try {
      await exec(file, [...args], { shell: false });
      return { ok: true, file };
    } catch (error) {
      // explorer.exe famously exits 1 even when it opened the
      // folder fine — that is success, not failure.
      if (file === 'explorer.exe' && error?.code === 1) return { ok: true, file };
      lastError = error;
      // Only a missing binary falls through to the next candidate;
      // a program that ran and failed is reported, not retried
      // with a different tool behind the user's back.
      if (error?.code !== 'ENOENT') break;
    }
  }
  const label = SYSTEM_ACTION_LABELS[commandId] || POWER_LABELS[commandId] || commandId;
  if (lastError?.code === 'ENOENT') {
    return {
      ok: false,
      message: `No ${label} program was found on this machine — nothing was run.`
    };
  }
  return {
    ok: false,
    message: `The ${label} command failed on this machine (${lastError?.code || 'error'}) — it may need permission this app does not have.`
  };
}

// ---- Argument validation helpers -------------------------------------
// Each validator returns { args } (normalized, safe to store in a
// confirmation token) or { error } (plain-words refusal).

function noArgs(args) {
  const keys = Object.keys(args);
  if (keys.length) return { error: `That command takes no arguments (got: ${keys.join(', ')}).` };
  return { args: {} };
}

function stringArg(args, key, { required = false, max = 200 } = {}) {
  const value = args[key];
  if (value === undefined || value === null || value === '') {
    return required ? { error: `${key} is required.` } : { value: undefined };
  }
  if (typeof value !== 'string' || value.length > max || CONTROL_CHARS.test(value)) {
    return { error: `${key} must be a short string.` };
  }
  return { value };
}

function onlyKeys(args, allowed) {
  const extra = Object.keys(args).filter((k) => !allowed.includes(k));
  return extra.length ? `Unknown argument(s): ${extra.join(', ')}.` : null;
}

/**
 * The allowlist. `requiresConfirmation` on a command is OR-ed with
 * its category's flag; today the category flags carry the policy
 * (network-connect / system-actions / power always confirm).
 */
export const COMMANDS = [
  {
    id: 'dashboard-apply-theme',
    category: 'dashboard',
    label: 'Apply a dashboard theme',
    description: 'Switch the dashboard to a theme by its id.',
    validate(args) {
      const bad = onlyKeys(args, ['themeId']);
      if (bad) return { error: bad };
      const themeId = stringArg(args, 'themeId', { required: true, max: 64 });
      if (themeId.error) return themeId;
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(themeId.value)) {
        return { error: 'themeId must be a theme id like "minimal-dark".' };
      }
      return { args: { themeId: themeId.value } };
    },
    async execute(args, ctx) {
      if (!ctx.themeManager) return { ok: false, message: 'Themes are not available right now.' };
      try {
        const theme = ctx.themeManager.applyTheme(args.themeId);
        return {
          ok: true,
          message: `Switched to the ${theme.name} theme.`,
          result: { themeId: theme.id, clientAction: 'refresh-dashboard' }
        };
      } catch {
        return { ok: false, message: `There is no theme called "${args.themeId}".` };
      }
    }
  },
  {
    id: 'dashboard-reset-layout',
    category: 'dashboard',
    label: 'Reset dashboard layout',
    description: 'Reset the dashboard to the default look and layout (custom panels stay).',
    validate: noArgs,
    async execute(_args, ctx) {
      if (!ctx.themeManager || !ctx.layoutManager) {
        return { ok: false, message: 'Customization is not available right now.' };
      }
      ctx.themeManager.applyTheme('minimal-dark');
      const panelWidgets = ctx.layoutManager.getLayout().widgets
        .filter((w) => w.id.startsWith('panel-'));
      let layout = ctx.layoutManager.reset();
      if (panelWidgets.length) {
        layout = ctx.layoutManager.save({ ...layout, widgets: [...layout.widgets, ...panelWidgets] });
      }
      return {
        ok: true,
        message: 'Reset the dashboard to the default look and layout.',
        result: { layout, clientAction: 'refresh-dashboard' }
      };
    }
  },
  {
    id: 'dashboard-games-first',
    category: 'dashboard',
    label: 'Put games first',
    description: 'Move the games widget to the front of the dashboard.',
    validate: noArgs,
    async execute(_args, ctx) {
      if (!ctx.layoutManager) return { ok: false, message: 'Layout is not available right now.' };
      const layout = ctx.layoutManager.getLayout();
      if (!layout.widgets.some((w) => w.id === 'games')) ctx.layoutManager.addWidget('games', 'wide');
      ctx.layoutManager.moveWidget('games', 0);
      return {
        ok: true,
        message: 'Moved your games to the front of the screen.',
        result: { layout: ctx.layoutManager.getLayout(), clientAction: 'refresh-dashboard' }
      };
    }
  },
  {
    id: 'dashboard-show-widget',
    category: 'dashboard',
    label: 'Show a dashboard widget',
    description: 'Put a named widget back on the dashboard.',
    validate(args) {
      const bad = onlyKeys(args, ['widget']);
      if (bad) return { error: bad };
      const widget = stringArg(args, 'widget', { required: true, max: 32 });
      if (widget.error) return widget;
      if (!Object.hasOwn(WIDGETS, widget.value)) {
        return { error: `widget must be one of: ${Object.keys(WIDGETS).join(', ')}.` };
      }
      return { args: { widget: widget.value } };
    },
    async execute(args, ctx) {
      if (!ctx.layoutManager) return { ok: false, message: 'Layout is not available right now.' };
      if (ctx.layoutManager.getLayout().widgets.some((w) => w.id === args.widget)) {
        return { ok: true, message: `The ${args.widget} widget is already on screen.`, result: { clientAction: 'refresh-dashboard' } };
      }
      ctx.layoutManager.addWidget(args.widget);
      return {
        ok: true,
        message: `Put the ${args.widget} widget back on the screen.`,
        result: { layout: ctx.layoutManager.getLayout(), clientAction: 'refresh-dashboard' }
      };
    }
  },
  {
    id: 'dashboard-hide-widget',
    category: 'dashboard',
    label: 'Hide a dashboard widget',
    description: 'Take a named widget off the dashboard.',
    validate(args) {
      const bad = onlyKeys(args, ['widget']);
      if (bad) return { error: bad };
      const widget = stringArg(args, 'widget', { required: true, max: 32 });
      if (widget.error) return widget;
      if (!Object.hasOwn(WIDGETS, widget.value)) {
        return { error: `widget must be one of: ${Object.keys(WIDGETS).join(', ')}.` };
      }
      return { args: { widget: widget.value } };
    },
    async execute(args, ctx) {
      if (!ctx.layoutManager) return { ok: false, message: 'Layout is not available right now.' };
      if (!ctx.layoutManager.getLayout().widgets.some((w) => w.id === args.widget)) {
        return { ok: false, message: `The ${args.widget} widget is not on screen right now.` };
      }
      ctx.layoutManager.removeWidget(args.widget);
      return {
        ok: true,
        message: `Hid the ${args.widget} widget.`,
        result: { layout: ctx.layoutManager.getLayout(), clientAction: 'refresh-dashboard' }
      };
    }
  },
  {
    id: 'dashboard-create-panel',
    category: 'dashboard',
    label: 'Create a custom panel',
    description: 'Make a dashboard panel from a plain-words request (allowlisted buttons only).',
    validate(args) {
      const bad = onlyKeys(args, ['request']);
      if (bad) return { error: bad };
      const request = stringArg(args, 'request', { required: true, max: 500 });
      if (request.error) return request;
      return { args: { request: request.value } };
    },
    async execute(args, ctx) {
      // The API layer supplies this so panel building stays in one
      // place (panel-intent + PanelManager). The request text is
      // never audited — only the outcome message below is.
      if (typeof ctx.createPanelFromRequest !== 'function') {
        return { ok: false, message: 'Panels are not available right now.' };
      }
      const outcome = ctx.createPanelFromRequest(args.request);
      return outcome.ok
        ? { ok: true, message: outcome.message, result: { panel: outcome.panel, clientAction: 'refresh-dashboard' } }
        : { ok: false, message: outcome.message };
    }
  },
  {
    id: 'music-play',
    category: 'media',
    label: 'Play music',
    description: 'Play music in the dashboard player (optionally a scanned track id).',
    validate(args) {
      const bad = onlyKeys(args, ['trackId']);
      if (bad) return { error: bad };
      const trackId = stringArg(args, 'trackId', { max: 128 });
      if (trackId.error) return trackId;
      return { args: trackId.value ? { trackId: trackId.value } : {} };
    },
    async execute(args) {
      // Playback is browser-side (the dashboard <audio> element);
      // the command hands the dashboard a clientAction to perform.
      return {
        ok: true,
        message: 'Playing music in the dashboard player.',
        result: { clientAction: 'music-play', ...(args.trackId ? { trackId: args.trackId } : {}) }
      };
    }
  },
  {
    id: 'music-pause',
    category: 'media',
    label: 'Pause music',
    description: 'Pause music in the dashboard player.',
    validate: noArgs,
    async execute() {
      return { ok: true, message: 'Paused the music.', result: { clientAction: 'music-pause' } };
    }
  },
  {
    id: 'music-next',
    category: 'media',
    label: 'Next track',
    description: 'Skip to the next track in the dashboard player.',
    validate: noArgs,
    async execute() {
      return { ok: true, message: 'Skipping to the next track.', result: { clientAction: 'music-next' } };
    }
  },
  {
    id: 'music-previous',
    category: 'media',
    label: 'Previous track',
    description: 'Go back to the previous track in the dashboard player.',
    validate: noArgs,
    async execute() {
      return { ok: true, message: 'Going back to the previous track.', result: { clientAction: 'music-previous' } };
    }
  },
  {
    id: 'wifi-scan',
    category: 'network-scan',
    label: 'Scan for WiFi networks',
    description: 'Scan for nearby WiFi networks and report what is around.',
    validate: noArgs,
    async execute(_args, ctx) {
      if (!ctx.network?.scan) return { ok: false, message: 'WiFi is not available right now.' };
      const scan = await ctx.network.scan();
      if (!scan.available) {
        return { ok: false, message: scan.reason || 'WiFi scan is not available on this machine.', result: scan };
      }
      const names = scan.networks.map((n) => n.ssid);
      return {
        ok: true,
        message: names.length
          ? `Found ${names.length} WiFi network${names.length === 1 ? '' : 's'}: ${names.join(', ')}.`
          : 'No WiFi networks found nearby.',
        result: scan
      };
    }
  },
  {
    id: 'wifi-status',
    category: 'network-scan',
    label: 'WiFi status',
    description: 'Report the current WiFi connection.',
    validate: noArgs,
    async execute(_args, ctx) {
      if (!ctx.network?.getStatus) return { ok: false, message: 'WiFi is not available right now.' };
      const status = await ctx.network.getStatus();
      if (!status.available) {
        return { ok: false, message: status.reason || 'WiFi status is not available on this machine.', result: status };
      }
      return {
        ok: true,
        message: status.connected
          ? `Connected to "${status.ssid}"${status.signal != null ? ` (${status.signal}% signal)` : ''}.`
          : 'Not connected to WiFi right now.',
        result: status
      };
    }
  },
  {
    id: 'wifi-connect',
    category: 'network-connect',
    label: 'Connect to WiFi',
    description: 'Connect to an open WiFi network by name. Secured networks need the WiFi widget — passwords are never taken here.',
    validate(args) {
      const bad = onlyKeys(args, ['ssid']);
      if (bad) return { error: bad };
      const ssidError = validateSsid(args.ssid);
      if (ssidError) return { error: ssidError };
      return { args: { ssid: args.ssid } };
    },
    // Runs before a confirmation token is issued AND again at
    // execute time: a secured or vanished network is refused with
    // guidance instead of asking the owner to confirm something
    // that cannot work. The WiFi manager's connect() cannot safely
    // reuse a saved password (on Windows it would overwrite the
    // saved profile with an open one), so only open networks are
    // connected here — honestly, not hopefully.
    async precheck(args, ctx) {
      if (!ctx.network?.scan || !ctx.network?.connect) {
        return { error: 'WiFi is not available right now.' };
      }
      const scan = await ctx.network.scan();
      if (!scan.available) {
        return { error: scan.reason || 'WiFi scan is not available on this machine.' };
      }
      // Voice transcripts lose SSID capitalisation, so match
      // case-insensitively and connect using the scanned spelling.
      const network = scan.networks.find((n) =>
        n.ssid === args.ssid || n.ssid.toLowerCase() === args.ssid.toLowerCase());
      if (!network) {
        return { error: `I cannot see a WiFi network called "${args.ssid}" right now — scan again or check the name.` };
      }
      if (network.secured) {
        return {
          error: `"${network.ssid}" needs a password, and passwords are never taken by voice or chat. ` +
            'Use the WiFi widget on the dashboard to connect to it.'
        };
      }
      return { ssid: network.ssid };
    },
    async execute(args, ctx) {
      const checked = await this.precheck(args, ctx);
      if (checked?.error) return { ok: false, message: checked.error };
      const ssid = checked?.ssid || args.ssid;
      const result = await ctx.network.connect(ssid, '');
      if (!result.success) {
        return { ok: false, message: result.message || `Could not connect to "${ssid}".`, result };
      }
      return { ok: true, message: `Connected to "${ssid}".`, result };
    }
  },
  {
    id: 'launch-game',
    category: 'apps',
    label: 'Launch a game or app',
    description: 'Launch a game/app from the last scan, by its scanned id only.',
    validate(args) {
      const bad = onlyKeys(args, ['gameId', 'id']);
      if (bad) return { error: bad };
      const gameId = stringArg(args, 'gameId', { max: 128 }).value ??
        stringArg(args, 'id', { max: 128 }).value;
      if (!gameId) return { error: 'gameId is required (an id from the games scan).' };
      if (!/^[a-z0-9][a-z0-9_-]{0,127}$/.test(gameId)) {
        return { error: 'gameId must be an id from the games scan, not a path.' };
      }
      return { args: { gameId } };
    },
    async execute(args, ctx) {
      if (typeof ctx.launchGame !== 'function') {
        return { ok: false, message: 'Game launching is not available right now.' };
      }
      const result = await ctx.launchGame(args.gameId);
      if (!result.success) return { ok: false, message: result.error || 'That game could not be launched.' };
      return { ok: true, message: result.message || `Launched ${result.game || args.gameId}.`, result };
    }
  },
  {
    id: 'scan-games',
    category: 'apps',
    label: 'Scan for games',
    description: 'Re-scan this computer for installed games.',
    validate: noArgs,
    async execute(_args, ctx) {
      if (typeof ctx.refreshGames !== 'function') {
        return { ok: false, message: 'Game scanning is not available right now.' };
      }
      const result = ctx.refreshGames();
      const games = (result.games || []).map(({ id, name, source }) => ({ id, name, source }));
      return {
        ok: true,
        message: games.length
          ? `Found ${games.length} game${games.length === 1 ? '' : 's'}: ${games.map((g) => g.name).join(', ')}.`
          : 'No games found on this computer yet.',
        result: { games, note: result.note || null, clientAction: 'refresh-dashboard' }
      };
    }
  },
  {
    id: 'system-status',
    category: 'system-info',
    label: 'System status',
    description: 'Report a short status summary of this computer.',
    validate: noArgs,
    async execute(_args, ctx) {
      const hardware = ctx.hardware || null;
      const ai = ctx.aiInfo || null;
      const parts = [];
      if (hardware?.cpu) parts.push(`CPU: ${hardware.cpu}${hardware.cores ? ` (${hardware.cores} cores)` : ''}`);
      if (hardware?.ram) parts.push(`RAM: ${hardware.ram} GB`);
      if (hardware?.gpu) parts.push(`GPU: ${hardware.gpu}`);
      if (hardware?.os) parts.push(`OS: ${hardware.os}`);
      if (ai?.backend) parts.push(`AI backend: ${ai.backend}${ai.model ? ` (${ai.model})` : ''}`);
      const summary = parts.length
        ? parts.join('. ') + '.'
        : 'The computer is running, but detailed hardware info is not available right now.';
      return {
        ok: true,
        message: summary,
        result: {
          platform: ctx.platform || process.platform,
          hardware: hardware
            ? {
              cpu: hardware.cpu || null,
              cores: hardware.cores || null,
              ram: hardware.ram || null,
              gpu: hardware.gpu || null,
              os: hardware.os || null,
              estimated: hardware.estimated === true
            }
            : null,
          ai: ai ? { backend: ai.backend || null, model: ai.model || null } : null
        }
      };
    }
  },
  ...['open-calculator', 'open-file-manager', 'open-browser', 'open-terminal', 'lock-screen'].map((id) => ({
    id,
    category: 'system-actions',
    label: {
      'open-calculator': 'Open calculator',
      'open-file-manager': 'Open file manager',
      'open-browser': 'Open browser',
      'open-terminal': 'Open terminal',
      'lock-screen': 'Lock the screen'
    }[id],
    description: {
      'open-calculator': 'Open the calculator app on this computer.',
      'open-file-manager': 'Open the file manager at your home folder.',
      'open-browser': 'Open the default web browser.',
      'open-terminal': 'Open a terminal window.',
      'lock-screen': 'Lock the screen (on macOS this sleeps the display, which locks if your settings say so).'
    }[id],
    validate: noArgs,
    async execute(_args, ctx) {
      const outcome = await runPlatformProgram(id, ctx);
      if (!outcome.ok) return outcome;
      const message = id === 'lock-screen'
        ? ((ctx.platform || process.platform) === 'darwin'
          ? 'Putting the display to sleep — it locks if your macOS settings require a password on wake.'
          : 'Locking the screen.')
        : `Opening the ${SYSTEM_ACTION_LABELS[id]}.`;
      return { ok: true, message };
    }
  })),
  ...['power-shutdown', 'power-restart', 'power-sleep'].map((id) => ({
    id,
    category: 'power',
    label: {
      'power-shutdown': 'Shut down',
      'power-restart': 'Restart',
      'power-sleep': 'Sleep'
    }[id],
    description: {
      'power-shutdown': 'Shut this computer down.',
      'power-restart': 'Restart this computer.',
      'power-sleep': 'Put this computer to sleep.'
    }[id],
    requiresConfirmation: true,
    validate: noArgs,
    async execute(_args, ctx) {
      const outcome = await runPlatformProgram(id, ctx);
      if (!outcome.ok) return outcome;
      return { ok: true, message: `${POWER_LABELS[id]} now.` };
    }
  }))
];

const COMMAND_BY_ID = new Map(COMMANDS.map((c) => [c.id, c]));

export function getCommand(commandId) {
  return COMMAND_BY_ID.get(commandId) || null;
}

function categoryOf(command) {
  return PERMISSION_CATEGORIES.find((c) => c.id === command.category);
}

export function commandRequiresConfirmation(command) {
  return Boolean(command.requiresConfirmation || categoryOf(command)?.requiresConfirmation);
}

/** Public command list for GET /api/permissions (no functions). */
export function listCommands() {
  return COMMANDS.map((c) => ({
    id: c.id,
    category: c.category,
    label: c.label,
    description: c.description,
    requiresConfirmation: commandRequiresConfirmation(c)
  }));
}

function allowedSummary() {
  const byCategory = PERMISSION_CATEGORIES.map((category) => {
    const ids = COMMANDS.filter((c) => c.category === category.id).map((c) => c.id);
    return `${category.id} (${ids.join(', ')})`;
  });
  return `Allowed commands by category: ${byCategory.join('; ')}.`;
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * The execution service. `options.context` is a function returning
 * the live OS pieces per call (managers, network, games, execFile,
 * platform, hardware, aiInfo, launchGame, refreshGames,
 * createPanelFromRequest) so the API layer can wire real state and
 * tests can stub every effect.
 */
export class CommandService {
  constructor(options = {}) {
    this.permissions = options.permissions || new PermissionsStore(options.permissionsOptions);
    this.audit = options.audit || new AuditLog(options.auditOptions);
    this._now = options.now || (() => Date.now());
    this._confirmationTtlMs = options.confirmationTtlMs ?? CONFIRMATION_TTL_MS;
    this._context = options.context || (() => ({}));
    this._execFile = options.execFile;
    this._platform = options.platform;
    // hash(token) -> { commandId, args, source, expiresAt }
    this._pending = new Map();
  }

  _ctx() {
    const ctx = { ...this._context() };
    if (this._execFile && !ctx.execFile) ctx.execFile = this._execFile;
    if (this._platform && !ctx.platform) ctx.platform = this._platform;
    return ctx;
  }

  _record(commandId, source, result, message) {
    this.audit.append({ commandId, source, result, message });
  }

  _refused(commandId, source, message) {
    this._record(commandId, source, 'refused', message);
    return { status: 'refused', commandId, message };
  }

  _prunePending() {
    const now = this._now();
    for (const [hash, pending] of this._pending) {
      if (pending.expiresAt <= now) this._pending.delete(hash);
    }
  }

  /**
   * Ask to run a command. Returns one of:
   * { status:'executed', commandId, message, result? }
   * { status:'confirmation-required', commandId, message, confirmationToken, expiresAt }
   * { status:'refused', commandId, message }
   */
  async execute({ commandId, args, source } = {}) {
    const safeSource = COMMAND_SOURCES.includes(source) ? source : null;
    if (!safeSource) {
      return this._refused(
        typeof commandId === 'string' ? commandId : 'unknown',
        'unknown',
        `source must be one of: ${COMMAND_SOURCES.join(', ')}.`
      );
    }
    const command = typeof commandId === 'string' ? getCommand(commandId) : null;
    if (!command) {
      return this._refused(
        'unknown',
        safeSource,
        `I do not have a command called "${String(commandId ?? '').slice(0, 64)}" — ` +
          'I can only run the allowlisted commands. ' + allowedSummary()
      );
    }
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
      return this._refused(command.id, safeSource, 'args must be an object.');
    }
    const rawArgs = args || {};
    const secretKey = Object.keys(rawArgs).find((k) => SECRET_ARG_KEY.test(k));
    if (secretKey) {
      return this._refused(
        command.id,
        safeSource,
        'Passwords and secrets are never accepted through commands — nothing was run.'
      );
    }
    if (!this.permissions.isEnabled(command.category)) {
      const category = categoryOf(command);
      return this._refused(
        command.id,
        safeSource,
        `"${category.label}" is turned off in Permissions, so I cannot do that. ` +
          'You can turn it on in the dashboard Permissions panel.'
      );
    }
    const validated = command.validate({ ...rawArgs });
    if (validated.error) return this._refused(command.id, safeSource, validated.error);
    const cleanArgs = validated.args;

    const ctx = this._ctx();
    if (typeof command.precheck === 'function') {
      const precheck = await command.precheck(cleanArgs, ctx).catch(() => ({ error: 'That check failed on this machine.' }));
      if (precheck?.error) return this._refused(command.id, safeSource, precheck.error);
    }

    if (commandRequiresConfirmation(command)) {
      this._prunePending();
      const confirmationToken = randomBytes(32).toString('base64url');
      const expiresAtMs = this._now() + this._confirmationTtlMs;
      this._pending.set(tokenHash(confirmationToken), {
        commandId: command.id,
        args: cleanArgs,
        source: safeSource,
        expiresAt: expiresAtMs
      });
      const message = confirmationMessage(command, cleanArgs);
      this._record(command.id, safeSource, 'confirmation-required', message);
      return {
        status: 'confirmation-required',
        commandId: command.id,
        message,
        confirmationToken,
        expiresAt: new Date(expiresAtMs).toISOString()
      };
    }

    return this._run(command, cleanArgs, safeSource, ctx);
  }

  /**
   * Confirm a pending command by token. Single-use: the token is
   * consumed whatever happens next. Permission and expiry are
   * re-checked here, so disabling a category cancels its pending
   * confirmations.
   */
  async confirm({ confirmationToken, commandId } = {}) {
    if (typeof confirmationToken !== 'string' || !confirmationToken) {
      return this._refused('unknown', 'unknown', 'A confirmation token is required.');
    }
    const hash = tokenHash(confirmationToken);
    const pending = this._pending.get(hash);
    if (!pending) {
      return this._refused(
        'unknown',
        'unknown',
        'That confirmation is not valid anymore — it may have expired or already been used. Ask again if you still want it.'
      );
    }
    this._pending.delete(hash); // single-use, even on refusal below
    if (commandId !== undefined && commandId !== pending.commandId) {
      return this._refused(
        pending.commandId,
        pending.source,
        'That confirmation was for a different command — nothing was run.'
      );
    }
    if (pending.expiresAt <= this._now()) {
      return this._refused(
        pending.commandId,
        pending.source,
        'That confirmation expired — ask again if you still want it.'
      );
    }
    const command = getCommand(pending.commandId);
    if (!command || !this.permissions.isEnabled(command.category)) {
      const category = command ? categoryOf(command) : null;
      return this._refused(
        pending.commandId,
        pending.source,
        category
          ? `"${category.label}" was turned off in Permissions, so that was cancelled — nothing was run.`
          : 'That command is no longer available — nothing was run.'
      );
    }
    return this._run(command, pending.args, pending.source, this._ctx());
  }

  async _run(command, args, source, ctx) {
    let outcome;
    try {
      outcome = await command.execute(args, ctx);
    } catch {
      outcome = { ok: false, message: 'That command failed on this machine — nothing more was run.' };
    }
    if (!outcome?.ok) {
      return this._refused(command.id, source, outcome?.message || 'That command could not be done.');
    }
    this._record(command.id, source, 'executed', outcome.message);
    return {
      status: 'executed',
      commandId: command.id,
      message: outcome.message,
      ...(outcome.result !== undefined ? { result: outcome.result } : {})
    };
  }

  /**
   * Gate for chat actions that predate the registry (restyle /
   * panel creation): when the dashboard category is off, the AI
   * must not apply them. Records the refusal and returns it in
   * command shape; returns null when allowed.
   */
  dashboardGate(commandId, source) {
    if (this.permissions.isEnabled('dashboard')) return null;
    return this._refused(
      commandId,
      COMMAND_SOURCES.includes(source) ? source : 'chat',
      '"Dashboard look & panels" is turned off in Permissions, so I cannot change the dashboard. ' +
        'You can turn it on in the dashboard Permissions panel.'
    );
  }

  /** Record a chat-originated refusal that never reached execute(). */
  recordRefusal(commandId, source, message) {
    return this._refused(commandId, COMMAND_SOURCES.includes(source) ? source : 'chat', message);
  }

  /** Record a chat action (restyle/panel) that already ran locally. */
  recordExecuted(commandId, source, message) {
    const safeSource = COMMAND_SOURCES.includes(source) ? source : 'chat';
    this._record(commandId, safeSource, 'executed', message);
    return { status: 'executed', commandId, message };
  }
}

function confirmationMessage(command, args) {
  if (command.id === 'wifi-connect') {
    return `Connect to the open WiFi network "${args.ssid}"? Confirm in the dashboard to go ahead.`;
  }
  if (command.category === 'power') {
    return `${command.label} this computer? This needs your confirmation in the dashboard first.`;
  }
  return `${command.label}? Confirm in the dashboard to go ahead.`;
}

export function createCommandService(options = {}) {
  return new CommandService(options);
}

export default createCommandService;
