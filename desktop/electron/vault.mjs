import { readFile } from 'node:fs/promises';
import { config } from './engine.mjs';

export class KeyVault {
  constructor(file, encryption) { this.file = file; this.encryption = encryption; }
  available() { return this.secureAvailable ?? (!this.encryption.isAsyncEncryptionAvailable && this.encryption.isEncryptionAvailable() && this.encryption.getSelectedStorageBackend?.() !== 'basic_text'); }
  async initialize() {
    const available = this.encryption.isAsyncEncryptionAvailable ? await this.encryption.isAsyncEncryptionAvailable() : this.encryption.isEncryptionAvailable();
    this.secureAvailable = available && this.encryption.getSelectedStorageBackend?.() !== 'basic_text';
  }
  async entries() {
    let content;
    try { content = await readFile(this.file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    if (!this.available()) throw new Error('OS key storage is unavailable. Unlock your keychain and reopen Rodas.');
    const buffer = Buffer.from(JSON.parse(content), 'base64');
    const text = this.encryption.decryptStringAsync ? (await this.encryption.decryptStringAsync(buffer)).result : this.encryption.decryptString(buffer);
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid desktop key vault.');
    return data;
  }
  async removeProvider(provider) {
    config.validateKeyName(provider);
    const entries = await this.entries();
    if (!Object.hasOwn(entries, provider)) return;
    delete entries[provider];
    const buffer = this.encryption.encryptStringAsync ? await this.encryption.encryptStringAsync(JSON.stringify(entries)) : this.encryption.encryptString(JSON.stringify(entries));
    await config.atomicJson(this.file, buffer.toString('base64'));
  }
  async save(provider, name, value) {
    await this.initialize();
    if (!this.available()) throw new Error('OS key storage is unavailable. Use an environment variable or configure the CLI instead.');
    config.validateKeyName(provider); config.validateKeyName(name);
    if (typeof value !== 'string' || !value.trim() || /\s/.test(value) || value.length > 16384) throw new Error('Enter a valid API key without whitespace.');
    const entries = await this.entries();
    entries[provider] = { ...(entries[provider] || {}), [name]: value.trim() };
    const buffer = this.encryption.encryptStringAsync ? await this.encryption.encryptStringAsync(JSON.stringify(entries)) : this.encryption.encryptString(JSON.stringify(entries));
    const encrypted = buffer.toString('base64');
    await config.atomicJson(this.file, encrypted);
  }
}
