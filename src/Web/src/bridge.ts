import type { AccountSummary, LiveAccount, Running } from './model';

type EventData =
  | { type: 'window-state'; maximized: boolean; backdropAvailable: boolean }
  | { type: 'running'; running: Running }
  | { type: 'accounts'; accounts: AccountSummary[]; liveAccount: LiveAccount }
  | { type: 'update-progress'; percent: number }
  | { type: 'protocol'; route: string };

type Reply = { requestId: string; ok: boolean; result?: unknown; error?: string };

interface WebView {
  postMessage(message: object): void;
  addEventListener(name: 'message', listener: (event: MessageEvent<EventData | Reply>) => void): void;
}

declare global {
  interface Window {
    chrome?: { webview?: WebView };
  }
}

const channel = window.chrome?.webview;
let serial = 0;
const pending = new Map<string, (reply: Reply) => void>();
const listeners = new Set<(data: EventData) => void>();

channel?.addEventListener('message', ({ data }) => {
  if ('type' in data) listeners.forEach((listener) => listener(data));
  else {
    pending.get(data.requestId)?.(data);
    pending.delete(data.requestId);
  }
});

export function subscribe(listener: (data: EventData) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function windowAction(action: string, fields: object = {}) {
  channel?.postMessage({ action, ...fields });
}

export function send<T>(action: string, fields: object = {}): Promise<T> {
  if (!channel) return Promise.reject(new Error('请通过 SnowHalo Windows 程序打开此界面。'));
  const requestId = String(++serial);
  return new Promise((resolve, reject) => {
    pending.set(requestId, (reply) => (reply.ok ? resolve(reply.result as T) : reject(new Error(reply.error))));
    try {
      channel.postMessage({ requestId, action, ...fields });
    } catch (error) {
      pending.delete(requestId);
      reject(error);
    }
  });
}
