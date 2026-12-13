export class StreamCheckpoint {
  constructor({ session, profile, persist, intervalMs = 1000 }) {
    this.session = session;
    this.persist = persist;
    this.intervalMs = intervalMs;
    this.draft = { text: '', thinking: '', at: new Date().toISOString(), model: profile.model, provider: profile.name, protocol: profile.protocol };
    this.pending = Promise.resolve();
  }
  append(field, delta) {
    this.draft[field] += delta;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.session.streamDraft = { ...this.draft };
      this.pending = this.pending.then(() => this.persist(this.session)).catch(error => { this.error = error; });
    }, this.intervalMs);
    this.timer.unref?.();
  }
  async reset() {
    clearTimeout(this.timer);
    this.timer = null;
    await this.pending;
    delete this.session.streamDraft;
    this.draft.text = '';
    this.draft.thinking = '';
    if (this.error) throw this.error;
  }
}
