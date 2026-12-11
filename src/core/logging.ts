export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  t: number;
  level: LogLevel;
  scope: string;
  message: string;
}

/** In-memory audit log (ring buffer) shown in Settings → System log. */
class Logger {
  private entries: LogEntry[] = [];
  private readonly max = 500;
  log(level: LogLevel, scope: string, message: string): void {
    this.entries.push({ t: Date.now(), level, scope, message });
    if (this.entries.length > this.max) this.entries.shift();
    if (level === 'error') console.error(`[${scope}] ${message}`);
    else if (level === 'warn') console.warn(`[${scope}] ${message}`);
  }
  info = (scope: string, message: string) => this.log('info', scope, message);
  warn = (scope: string, message: string) => this.log('warn', scope, message);
  error = (scope: string, message: string) => this.log('error', scope, message);
  list(): readonly LogEntry[] {
    return this.entries;
  }
}

export const logger = new Logger();
