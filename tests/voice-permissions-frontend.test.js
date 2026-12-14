/**
 * Voice AI + command permissions frontend (2026-12-14).
 *
 * David asked to "set up the voice ai with command permissions and
 * everything, and give the ai command permissions also". The backend
 * is built in parallel against this contract:
 *   GET  /api/permissions -> {categories, commands, recentActivity}
 *   POST /api/permissions {category, enabled, apiKey}
 *   POST /api/commands/confirm {confirmationToken, apiKey}
 *   POST /api/chat may carry source:'voice'; response.command may
 *   carry {status, commandId, message, confirmationToken?, expiresAt?}
 *
 * These tests pin the frontend's safety shape (same style as the
 * API Keys panel tests: read dashboard.html / layout.js):
 * - Permissions widget registered, last in default + fallback layout
 * - server strings rendered via textContent, toggles revert on failure
 * - confirmation only via the dialog's Confirm button — chat "yes"
 *   has no path to /api/commands/confirm
 * - mic uses Web Speech API with an honest unsupported state, final
 *   transcript sent with source:'voice'
 * - read-replies (TTS) defaults off; the only new localStorage entry
 *   is that on/off preference, never a key
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LayoutManager, defaultLayout, validateLayout, WIDGETS } from '../src/ui/layout.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'src', 'ui', 'dashboard.html'), 'utf8');
// The permissions/voice/confirmation code block.
const voiceCode = html.slice(
  html.indexOf('--- Permissions widget + voice chat + confirmation'),
  html.indexOf('function escapeHtml')
);

describe('Permissions widget registration + layout', () => {
  it('is registered as a large widget with a plain-language description', () => {
    assert.ok(WIDGETS.permissions, 'permissions widget registered');
    assert.equal(WIDGETS.permissions.name, 'Permissions');
    assert.equal(WIDGETS.permissions.defaultSize, 'large');
    assert.match(WIDGETS.permissions.description, /off by default/);
    assert.deepEqual(validateLayout(defaultLayout()), []);
  });

  it('is last in the default layout, after API Keys, removable/re-addable', () => {
    const ids = defaultLayout().widgets.map((w) => w.id);
    assert.equal(ids.at(-1), 'permissions');
    assert.equal(ids.at(-2), 'apikeys');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-os-permissions-layout-'));
    const manager = new LayoutManager({ filePath: join(dir, 'layout.json') });
    manager.removeWidget('permissions');
    assert.ok(manager.availableWidgets().some((w) => w.id === 'permissions'));
    manager.addWidget('permissions');
    assert.equal(manager.getLayout().widgets.at(-1).id, 'permissions');
    assert.equal(manager.getLayout().widgets.at(-1).size, 'large');
  });

  it('is last in the dashboard fallback layout too', () => {
    const fallback = html.slice(html.indexOf('Mirror defaultLayout()'));
    const apikeysAt = fallback.indexOf("{ id: 'apikeys', size: 'large' }");
    const permissionsAt = fallback.indexOf("{ id: 'permissions', size: 'large' }");
    assert.ok(apikeysAt >= 0, 'fallback has apikeys');
    assert.ok(permissionsAt > apikeysAt, 'fallback has permissions after apikeys');
    assert.match(html, /case 'permissions':/);
    assert.match(html, /void loadPermissions\(\)/);
  });
});

describe('Permissions widget UI', () => {
  it('explains power is off by default and asks-first in plain language', () => {
    assert.match(html, /Power is off by default\./);
    assert.match(html, /asks first/);
    assert.match(html, /Saying “yes” in chat never counts as confirmation\./);
    assert.match(html, /id="permCategories"/);
    assert.match(html, /id="permCommands"/);
    assert.match(html, /id="permActivity"/);
    assert.match(html, /Recent activity/);
  });

  it('loads from GET /api/permissions and toggles via POST with the existing auth pattern', () => {
    assert.match(voiceCode, /authedApi\('\/permissions'\)/);
    assert.match(voiceCode, /authedApi\('\/permissions', \{\s*method: 'POST',\s*body: JSON\.stringify\(\{ category: cat\.id, enabled, apiKey: authApiKey\(\) \}\)/);
    // authApiKey reuses the stored/unlocked key, no new secret store.
    assert.match(voiceCode, /return keysAuthKey \|\| API_KEY;/);
  });

  it('reverts the toggle and says so honestly on failure, including 401', () => {
    assert.match(voiceCode, /checkbox\.checked = !enabled;/);
    assert.match(voiceCode, /Nothing was changed\./);
    assert.match(voiceCode, /e\.status === 401/);
    assert.match(voiceCode, /unlock it in the API Keys widget/);
  });

  it('renders categories, commands and activity with textContent only', () => {
    assert.match(voiceCode, /name\.textContent = label;/);
    assert.match(voiceCode, /desc\.textContent = cat\.description;/);
    assert.match(voiceCode, /title\.textContent = cmd\.label/);
    assert.match(voiceCode, /desc\.textContent = cmd\.description;/);
    assert.match(voiceCode, /summary\.textContent = /);
    assert.match(voiceCode, /msg\.textContent = entry\.message;/);
    assert.match(voiceCode, /badge\.textContent = 'asks first';/);
    // No server string is interpolated into innerHTML in this block:
    // innerHTML is only ever used to clear a container.
    for (const line of voiceCode.split('\n')) {
      if (line.includes('innerHTML')) assert.match(line, /innerHTML = '';/, line);
    }
    // Honest loading/empty states.
    assert.match(html, /Loading permissions…/);
    assert.match(voiceCode, /No command activity yet/);
    assert.match(voiceCode, /No commands were reported/);
  });

  it('groups commands by category', () => {
    assert.match(voiceCode, /groups\.get\(cmd\.category\)\.items\.push\(cmd\)/);
    assert.match(voiceCode, /heading\.textContent = group\.label;/);
  });
});

describe('Confirmation dialog', () => {
  it('is a native dialog with Confirm/Cancel, expiry note and focus on Cancel', () => {
    assert.match(html, /<dialog id="confirmDialog"[^>]*aria-labelledby="confirmTitle"/);
    assert.match(html, /id="confirmRunBtn"[^>]*>Confirm</);
    assert.match(html, /id="confirmCancelBtn"[^>]*>Cancel</);
    assert.match(html, /Only pressing Confirm counts — saying “yes” in chat does not\./);
    assert.match(voiceCode, /dialog\.showModal\(\)/);
    assert.match(voiceCode, /getElementById\('confirmCancelBtn'\)\.focus\(\)/);
    assert.match(voiceCode, /This pop-up expires at/);
    assert.match(voiceCode, /confirmation expired, so nothing was done/);
    // Esc cancels (token left to expire server-side).
    assert.match(voiceCode, /addEventListener\('cancel'/);
    assert.match(voiceCode, /Cancelled — nothing was done\./);
  });

  it('Confirm posts the token to /api/commands/confirm and shows the result', () => {
    assert.match(voiceCode, /authedApi\('\/commands\/confirm', \{\s*method: 'POST',\s*body: JSON\.stringify\(\{ confirmationToken: command\.confirmationToken, apiKey: authApiKey\(\) \}\)/);
    assert.match(voiceCode, /status === 'confirmation-required'/);
    assert.match(voiceCode, /handleClientAction\(data\.result \|\| data\)/);
  });

  it('chat text cannot confirm: the chat pipeline never calls confirm', () => {
    const chatCode = html.slice(
      html.indexOf('async function sendChatMessage'),
      html.indexOf('let statusPollTimer')
    );
    assert.doesNotMatch(chatCode, /commands\/confirm/);
    assert.doesNotMatch(chatCode, /confirmationToken/);
    // The only confirm call site is the dialog button handler.
    assert.equal((html.match(/authedApi\('\/commands\/confirm'/g) || []).length, 1);
    assert.match(html, /confirmRunBtn'\)\.addEventListener\('click'/);
  });

  it('handles browser-side music client actions gracefully', () => {
    assert.match(voiceCode, /case 'music-play':/);
    assert.match(voiceCode, /case 'music-pause':/);
    assert.match(voiceCode, /musicAudio\.pause\(\);/);
    // Unknown client actions fall through without throwing.
    assert.match(voiceCode, /default:\s*break;/);
  });
});

describe('Voice input in the chat widget', () => {
  it('has a mic button using the Web Speech API, push-to-talk', () => {
    assert.match(html, /id="voiceMicBtn"[^>]*aria-pressed="false"/);
    assert.match(voiceCode, /window\.SpeechRecognition \|\| window\.webkitSpeechRecognition/);
    assert.match(voiceCode, /rec\.interimResults = true;/);
    assert.match(voiceCode, /rec\.continuous = false;/);
    assert.match(voiceCode, /voiceListening \? '⏹ Stop listening' : '🎤 Talk'/);
    assert.match(voiceCode, /mic\.classList\.toggle\('listening', voiceListening\)/);
  });

  it('shows interim/final transcript and sends the final via chat with source voice', () => {
    assert.match(html, /id="voiceTranscript" aria-live="polite"/);
    assert.match(voiceCode, /transcriptEl\.textContent = shown \? `Heard: /);
    assert.match(voiceCode, /sendChatMessage\(text, 'voice'\)/);
    assert.match(html, /body: JSON\.stringify\(\{ message, apiKey: API_KEY, source: src \}\)/);
    assert.match(html, /source === 'voice' \? 'voice' : 'chat'/);
  });

  it('has an honest unsupported state instead of a dead button', () => {
    assert.match(voiceCode, /mic\.disabled = true;/);
    assert.match(voiceCode, /Voice input is not supported in this browser \(try Chrome or Edge — Firefox, Safari and iOS may not support it\)\. You can still type\./);
  });

  it('handles mic-denied / no-speech / network errors and always resets listening', () => {
    assert.match(voiceCode, /case 'not-allowed':/);
    assert.match(voiceCode, /Microphone permission was denied\./);
    assert.match(voiceCode, /case 'no-speech':/);
    assert.match(voiceCode, /case 'network':/);
    assert.match(voiceCode, /rec\.onerror = /);
    assert.match(voiceCode, /rec\.onend = \(\) => \{\s*voiceListening = false;/);
  });

  it('carries short plain privacy copy near the mic', () => {
    assert.match(html, /may send your audio to its maker's speech service/);
    assert.match(html, /AI OS itself stores no audio/);
  });
});

describe('Read replies out loud (TTS)', () => {
  it('defaults off and persists only the on/off preference', () => {
    assert.match(voiceCode, /let ttsEnabled = false;/);
    assert.match(voiceCode, /localStorage\.getItem\('ai_os_tts_enabled'\) === '1'/);
    assert.match(voiceCode, /localStorage\.setItem\('ai_os_tts_enabled', ttsEnabled \? '1' : '0'\)/);
    assert.match(html, /id="ttsToggleBtn"[^>]*aria-pressed="false"[^>]*>🔊 Read replies: Off</);
  });

  it('speaks assistant replies when on, with a stop button and markdown stripped', () => {
    assert.match(voiceCode, /window\.speechSynthesis\.speak\(utterance\)/);
    assert.match(html, /speakReply\(text\);/);
    assert.match(html, /id="ttsStopBtn"[^>]*hidden>Stop speaking</);
    assert.match(voiceCode, /function stripForSpeech\(text\)/);
    assert.match(voiceCode, /speechSynthesis\.cancel\(\)/);
    assert.match(voiceCode, /Read replies: not supported here/);
  });

  it('stores no key in localStorage beyond the existing pattern', () => {
    // (The pre-existing comment telling users they may store
    // ai_os_api_key themselves is not code; check keys + writes.)
    const keys = [...html.matchAll(/localStorage\.(?:getItem|setItem)\('([^']+)'/g)]
      .map((m) => m[1]);
    assert.deepEqual([...new Set(keys)].sort(), ['ai_os_api_key', 'ai_os_tts_enabled']);
    const writes = [...voiceCode.matchAll(/localStorage\.setItem\('([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(writes, ['ai_os_tts_enabled']);
  });
});

describe('Voice/permissions styling', () => {
  it('uses theme inset/border vars and 44px tap targets, no fixed widths', () => {
    const css = html.slice(html.indexOf('/* Voice chat controls'), html.indexOf('.clock-big'));
    assert.match(css, /--theme-inset/);
    assert.match(css, /--theme-border/);
    assert.match(css, /\.voice-btn \{ min-height: 44px; \}/);
    assert.match(css, /\.perm-toggle \{[^}]*min-height: 44px;/);
    assert.match(css, /\.confirm-actions \.btn \{ min-height: 44px;/);
    assert.match(css, /max-width: calc\(100vw - 32px\)/);
    assert.doesNotMatch(css, /width: [5-9]\d\dpx/);
    // Reduced motion is already handled globally.
    assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
  });
});
