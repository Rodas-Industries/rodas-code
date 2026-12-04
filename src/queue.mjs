import { randomUUID } from 'node:crypto';

export class MessageQueue {
  constructor(session) { this.session = session; }
  get items() { return this.session().pendingMessages || []; }
  enqueue(text, timing) {
    if (!['steer', 'after'].includes(timing)) throw new Error('Invalid message timing.');
    if (typeof text !== 'string' || !text.trim()) return;
    if (text.length > 100000) throw new Error('A queued message cannot exceed 100,000 characters.');
    if (this.items.length >= 100) throw new Error('Message queue is full (100 messages).');
    const item = { id: randomUUID(), text, timing };
    this.session().pendingMessages = [...this.items, item]; return item;
  }
  take(timing) {
    const selected = this.items.filter(item => item.timing === timing);
    this.session().pendingMessages = this.items.filter(item => item.timing !== timing); return selected;
  }
  shift() { const [first, ...rest] = this.items; this.session().pendingMessages = rest; return first; }
  remove(index) {
    if (!Number.isInteger(index) || index < 1 || index > this.items.length) throw new Error('Choose a message number from /queue.');
    const item = this.items[index - 1]; this.session().pendingMessages = this.items.filter(entry => entry !== item); return item;
  }
  clear() { this.session().pendingMessages = []; }
}
