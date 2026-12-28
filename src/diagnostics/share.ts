import { keepForNextVisit, log, previousVisit, report, type Details } from './log';

let previous = '';

/** Starts writing down errors and what the browser does. Call it once, first thing. */
export function startLogging() {
  previous = previousVisit();
  log('open', { page: location.pathname + location.search, visible: !document.hidden });
  addEventListener('error', (e) => {
    log('ERROR', { message: e.message, at: `${e.filename?.split('/').pop()}:${e.lineno}:${e.colno}`, stack: stackOf(e.error) });
    keepForNextVisit();
  });
  addEventListener('unhandledrejection', (e) => {
    log('REJECTED', { reason: String(e.reason), stack: stackOf(e.reason) });
    keepForNextVisit();
  });
  for (const level of ['warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      log(`console.${level}`, { text: args.map(String).join(' ') });
      original(...args);
    };
  }
  document.addEventListener('visibilitychange', () => {
    log(document.hidden ? 'hidden' : 'visible');
    if (document.hidden) keepForNextVisit();
  });
  addEventListener('pagehide', keepForNextVisit);
  addEventListener('online', () => log('online'));
  addEventListener('offline', () => log('offline'));
}

const stackOf = (error: unknown) =>
  error instanceof Error ? error.stack?.split('\n').slice(0, 6).map((l) => l.trim().replace(/https?:\/\/\S*\//, '')).join(' | ') : undefined;

function about(): Details {
  const n = navigator as Navigator & { connection?: { type?: string; effectiveType?: string; rtt?: number }; deviceMemory?: number };
  return {
    time: new Date().toISOString(),
    browser: n.userAgent,
    screen: `${innerWidth}x${innerHeight} at ${devicePixelRatio}`,
    cores: n.hardwareConcurrency,
    memoryGB: n.deviceMemory,
    network: n.connection ? `${n.connection.type ?? '?'} ${n.connection.effectiveType ?? '?'} rtt ${n.connection.rtt ?? '?'}` : 'unknown',
  };
}

/**
 * Opens the phone's share sheet with the log attached, to send through any app.
 * Where files can't be shared, it is downloaded instead. Call it from a tap.
 */
export async function sendLogs(): Promise<'shared' | 'cancelled' | 'downloaded'> {
  log('logs sent');
  const now = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
  const file = new File([report(about(), previous)], `downhill-log-${now}.txt`, { type: 'text/plain' });
  const message = { files: [file], title: 'Everything Goes Downhill logs', text: 'Logs from Everything Goes Downhill. What went wrong: ' };
  if (navigator.canShare?.(message)) {
    try {
      await navigator.share(message);
      return 'shared';
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
      // Refused for another reason: download it.
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  return 'downloaded';
}
