/**
 * Capped HTTP response-body reads for provider fetches.
 *
 * A cloud provider (or a custom endpoint the user pointed a key at)
 * must never be able to make this process buffer an unbounded body:
 * a broken or hostile endpoint streaming gigabytes would OOM a weak
 * PC, which is exactly the lag/crash this OS must not cause. Every
 * provider fetch therefore reads through here: bytes are counted as
 * they stream in, and the body is cancelled the moment the cap is
 * exceeded — the oversized remainder is never buffered.
 *
 * Error honesty: a too-large body throws an error with
 * kind 'response-too-large' and status 502. The message contains no
 * upstream body text and no key material, so it is safe to log and
 * to surface in API responses.
 */

/** 2 MiB — generous for a chat reply or a /models list, tiny vs RAM. */
export const MAX_PROVIDER_BODY_BYTES = 2 * 1024 * 1024;

/** Bodies we only discard (error pages, key tests) get a small drain. */
export const MAX_DISCARD_BODY_BYTES = 64 * 1024;

export function responseTooLargeError(maxBytes) {
  const err = new Error(
    `Provider response was too large (over ${Math.round(maxBytes / 1024)} KB) — refusing to buffer it`
  );
  err.kind = 'response-too-large';
  err.status = 502;
  return err;
}

/**
 * Read a fetch Response body as text, streaming and counting bytes.
 * Throws responseTooLargeError() as soon as more than maxBytes
 * arrive (or when a truthful Content-Length already exceeds it).
 */
export async function readBodyCapped(res, maxBytes = MAX_PROVIDER_BODY_BYTES) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    try { await res.body?.cancel(); } catch { /* already closed */ }
    throw responseTooLargeError(maxBytes);
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    // Non-standard Response (some test doubles): fall back to text()
    // and enforce the cap on the result. Real fetch always streams.
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw responseTooLargeError(maxBytes);
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw responseTooLargeError(maxBytes);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch { /* cancelled readers */ }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** readBodyCapped + JSON.parse. Parse failures throw a plain Error. */
export async function readJsonCapped(res, maxBytes = MAX_PROVIDER_BODY_BYTES) {
  const text = await readBodyCapped(res, maxBytes);
  return JSON.parse(text);
}

/**
 * Drain-and-discard a body we do not need (upstream error pages,
 * key-test responses), reading at most maxBytes before cancelling
 * the rest. Returns true when the body was larger than the drain
 * cap (i.e. we cancelled instead of consuming it all). Never throws
 * for body problems — discarding is best-effort cleanup.
 */
export async function discardBodyCapped(res, maxBytes = MAX_DISCARD_BODY_BYTES) {
  try {
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await res.body?.cancel(); } catch { /* already closed */ }
      return true;
    }
    if (!res.body || typeof res.body.getReader !== 'function') {
      await res.text().catch(() => '');
      return false;
    }
    const reader = res.body.getReader();
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return false;
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* already closed */ }
          return true;
        }
      }
    } finally {
      try { reader.releaseLock(); } catch { /* cancelled readers */ }
    }
  } catch {
    return false;
  }
}
