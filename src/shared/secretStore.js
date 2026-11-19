'use strict';
/**
 * Plain-language description of where Electron safeStorage keeps our encryption key on THIS machine (v0.11.0 QA fix:
 * the UI used to say "Windows DPAPI" on every platform).
 *   mode    : store.encryptionMode – 'os' when safeStorage is available, otherwise 'fallback' (key file next to the data)
 *   backend : Linux only – safeStorage.getSelectedStorageBackend(): 'gnome_libsecret' | 'kwallet*' | 'basic_text' | 'unknown'
 */
function describeSecretStore({ platform = process.platform, mode = 'os', backend = '' } = {}) {
  const weak = { label: 'a local key file on this PC (weaker fallback: the OS key store is unavailable)', weak: true };
  if (mode !== 'os') return weak;
  if (platform === 'win32') return { label: 'Windows DPAPI', weak: false };
  if (platform === 'darwin') return { label: 'the macOS Keychain', weak: false };
  if (platform === 'linux') {
    const b = String(backend || '');
    if (/libsecret/.test(b)) return { label: 'the Linux keyring (libsecret)', weak: false };
    if (/kwallet/.test(b)) return { label: 'the Linux keyring (KWallet)', weak: false };
    if (b === 'basic_text') return { label: 'a built-in key (weaker fallback: no Linux keyring/libsecret found)', weak: true };
    return { label: 'the Linux keyring (libsecret) if available, else a weaker fallback', weak: false };
  }
  return { label: 'the OS key store (Electron safeStorage)', weak: false };
}
module.exports = { describeSecretStore };
