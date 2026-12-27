'use strict';

// API keys are encrypted with the system's own store: Windows DPAPI, the macOS
// Keychain or the Linux keyring. The secret belongs to the user's profile, not
// to a version of the app, so it still opens after any number of updates.
const { safeStorage } = require('electron');

const PREFIX = 'enc:v1:';

// A Linux desktop without a keyring only offers a fixed password, which would
// look encrypted without being so.
function usable() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
}

// Both return null when they cannot, and the caller keeps what it had.
function seal(text) {
  try {
    return text && usable() ? PREFIX + safeStorage.encryptString(text).toString('base64') : null;
  } catch {
    return null;
  }
}

function open(value) {
  try {
    return safeStorage.decryptString(Buffer.from(String(value).slice(PREFIX.length), 'base64'));
  } catch {
    return null;
  }
}

// On Linux, whether a keyring really encrypts and decrypts. Null elsewhere.
function status() {
  if (process.platform !== 'linux') return null;
  const sealed = seal('check');
  return !!sealed && open(sealed) === 'check';
}

module.exports = { PREFIX, seal, open, status };
