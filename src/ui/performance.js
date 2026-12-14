/**
 * Performance profile — the "don't lag my PC" settings, as plain data.
 *
 * A profile is a small JSON object saved to configs/performance.json:
 * lightweight mode on/off, animations on/off, how often the dashboard
 * status refreshes, and which size of local model to prefer.
 * Lightweight mode is one switch that turns the fancy stuff down:
 * animations off, status refresh less often. Honest limit: modelSize
 * is a saved preference only for now — local model choice is still by
 * RAM / OLLAMA_MODEL, so nothing claims a smaller model is running
 * when it is not.
 *
 * Nothing here touches the network or the AI engine's routing — it is
 * just a settings record other parts of the OS can read.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configsDir, writeJsonAtomic } from '../core/config-paths.js';

export const MODEL_SIZES = ['auto', 'small', 'medium'];

export function defaultProfile() {
  return {
    lightweight: false,
    animations: true,
    refreshIntervalMs: 3000,
    modelSize: 'auto'
  };
}

/** Validate a profile patch (partial). Returns an array of errors. */
export function validateProfilePatch(patch) {
  const errors = [];
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return ['profile must be an object'];
  }
  const known = ['lightweight', 'animations', 'refreshIntervalMs', 'modelSize'];
  for (const key of Object.keys(patch)) {
    if (!known.includes(key)) errors.push(`unknown setting: ${key}`);
  }
  if (patch.lightweight !== undefined && typeof patch.lightweight !== 'boolean') {
    errors.push('lightweight must be a boolean');
  }
  if (patch.animations !== undefined && typeof patch.animations !== 'boolean') {
    errors.push('animations must be a boolean');
  }
  if (patch.refreshIntervalMs !== undefined) {
    if (!Number.isInteger(patch.refreshIntervalMs) || patch.refreshIntervalMs < 1000 || patch.refreshIntervalMs > 60000) {
      errors.push('refreshIntervalMs must be an integer between 1000 and 60000 (ms)');
    }
  }
  if (patch.modelSize !== undefined && !MODEL_SIZES.includes(patch.modelSize)) {
    errors.push(`modelSize must be one of: ${MODEL_SIZES.join(', ')}`);
  }
  return errors;
}

export class PerformanceManager {
  constructor(options = {}) {
    this.filePath = options.filePath || join(configsDir(), 'performance.json');
    this.profile = defaultProfile();
    this._loaded = false;
  }

  load() {
    if (!existsSync(this.filePath)) {
      this.profile = defaultProfile();
      this._loaded = true;
      return this.profile;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const errors = validateProfilePatch(parsed);
      if (errors.length > 0) {
        console.warn(`[Performance] Saved profile invalid (${errors.join('; ')}) — using default`);
        this.profile = defaultProfile();
      } else {
        this.profile = { ...defaultProfile(), ...parsed };
      }
    } catch (error) {
      console.warn(`[Performance] Could not read saved profile: ${error.message} — using default`);
      this.profile = defaultProfile();
    }
    this._loaded = true;
    return this.profile;
  }

  getProfile() {
    if (!this._loaded) this.load();
    return { ...this.profile };
  }

  save(profile) {
    const errors = validateProfilePatch(profile);
    if (errors.length > 0) {
      const error = new Error(`Invalid profile: ${errors.join('; ')}`);
      error.details = errors;
      throw error;
    }
    writeJsonAtomic(this.filePath, profile);
    this.profile = { ...profile };
    return this.getProfile();
  }

  /** Apply a partial patch on top of the current profile. */
  setProfile(patch) {
    const merged = { ...this.getProfile(), ...patch };
    return this.save(merged);
  }

  /**
   * Lightweight mode: one switch. On = animations off, dashboard
   * status refresh every 10s (vs 3s), modelSize preference 'small'
   * (saved only, see header). Off = back to defaults.
   */
  setLightweight(enabled) {
    const on = Boolean(enabled);
    return this.setProfile(on
      ? { lightweight: true, animations: false, refreshIntervalMs: 10000, modelSize: 'small' }
      : { lightweight: false, animations: true, refreshIntervalMs: 3000, modelSize: 'auto' });
  }

  toggleLightweight() {
    return this.setLightweight(!this.getProfile().lightweight);
  }
}

export default PerformanceManager;
