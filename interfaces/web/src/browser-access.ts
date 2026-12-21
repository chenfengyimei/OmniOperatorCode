// A browser may introduce a new, independently signed page while the exact
// launcher instance is running. No page key, launch proof, project or content
// is persisted. There is one record per loopback origin, including its port.
export type BrowserAccess = { instance: string; publicKey: string; key: CryptoKey };
type Change = { save: BrowserAccess } | { remove: string };

function notifications() {
  try {
    return new BroadcastChannel('omni-local');
  } catch {
    // Some private browsing modes disable cross-tab notifications.
    return undefined;
  }
}

// A link can open before the launcher tab has finished registering. Listen
// only while waiting for a first connection, never after cancellation or
// revocation. A notification conveys no authority and carries no key.
export class BrowserPending extends Error {
  readonly instance: string;
  constructor(instance: string) {
    super('OPEN_LOCAL');
    this.instance = instance;
  }
  watch(retry: () => void) {
    const channel = notifications();
    let live = true;
    const stop = () => {
      live = false;
      channel?.close();
    };
    const check = async () => {
      if ((await browserAccess(this.instance)) && live) {
        stop();
        retry();
      }
    };
    if (channel) channel.onmessage = () => void check();
    // Close the race between the previous lookup and subscribing.
    void check();
    return stop;
  }
}

export function browserAccess(instance: string, change?: Change) {
  return new Promise<BrowserAccess | undefined>((resolve) => {
    let done = false;
    let db: IDBDatabase | undefined;
    let transaction: IDBTransaction | undefined;
    const finish = (record?: BrowserAccess) => {
      done = true;
      window.clearTimeout(timer);
      db?.close();
      resolve(record);
    };
    // Private browsing and disabled or blocked storage must not prevent a
    // private launch or an ordinary signed navigation handoff.
    const timer = window.setTimeout(() => {
      finish();
      try {
        transaction?.abort();
      } catch {
        // Already committed.
      }
    }, 1500);
    try {
      const request = indexedDB.open('omni-local', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('browser');
      request.onerror = request.onblocked = () => finish();
      request.onsuccess = () => {
        db = request.result;
        if (done) return db.close();
        try {
          transaction = db.transaction('browser', change ? 'readwrite' : 'readonly');
          const store = transaction.objectStore('browser');
          let record: BrowserAccess | undefined;
          transaction.onabort = () => finish();
          transaction.oncomplete = () => {
            finish(record);
            if (record && change && 'save' in change) {
              const channel = notifications();
              channel?.postMessage('ready');
              channel?.close();
            }
          };
          if (change && 'save' in change) {
            record = change.save;
            store.put(record, 'active');
          } else {
            const read = store.get('active');
            read.onsuccess = () => {
              const value: BrowserAccess | undefined = read.result;
              if (value?.instance !== instance) return;
              if (change) {
                if (value.publicKey === change.remove) store.delete('active');
              } else if (
                /^04[0-9a-f]{128}$/.test(value.publicKey) &&
                value.key instanceof CryptoKey &&
                value.key.type === 'private' &&
                !value.key.extractable &&
                value.key.algorithm.name === 'ECDSA' &&
                value.key.usages.includes('sign')
              )
                record = value;
            };
          }
        } catch {
          finish();
        }
      };
    } catch {
      finish();
    }
  });
}
