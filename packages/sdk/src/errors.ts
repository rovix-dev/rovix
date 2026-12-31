export class RovixError extends Error {
  constructor(public code: string, message: string, public status = 0, public detail: Record<string, any> = {}) { super(message); this.name = 'RovixError'; }
}
