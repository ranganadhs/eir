// Runs in the hidden Google windows and their service workers, nowhere else.
import { contextBridge, ipcRenderer } from "electron";

import { GOOGLE_NOTIFICATION_CHANNEL } from "./google/googleSites.ts";

contextBridge.executeInMainWorld({
  // Serialized into the page: it can use nothing from outside its own body.
  func: (report: (title: string, body: string) => void) => {
    const scope = globalThis as typeof globalThis & {
      ServiceWorkerRegistration?: { prototype: { showNotification?: unknown } };
    };
    // Nothing is touched on the sign-in pages.
    if (
      !["mail.google.com", "chat.google.com", "calendar.google.com"].includes(location.hostname)
    ) {
      return;
    }
    const send = (title: unknown, options: unknown) =>
      report(
        String(title ?? "").slice(0, 500),
        String((options as { body?: unknown } | undefined)?.body ?? "").slice(0, 4000),
      );
    const Native = scope.Notification;
    if (Native !== undefined) {
      // Eir tells the user itself, so the system shows nothing; the page gets a quiet stand-in.
      scope.Notification = new Proxy(Native, {
        construct(_target, [title, options]) {
          send(title, options);
          return Object.assign(new EventTarget(), {
            title: String(title),
            body: String(options?.body ?? ""),
            tag: String(options?.tag ?? ""),
            data: options?.data,
            close() {},
          });
        },
      });
    }
    const registration = scope.ServiceWorkerRegistration?.prototype;
    if (registration !== undefined) {
      registration.showNotification = (title: unknown, options: unknown) => {
        send(title, options);
        return Promise.resolve();
      };
    }
  },
  args: [
    (title: string, body: string) => ipcRenderer.send(GOOGLE_NOTIFICATION_CHANNEL, title, body),
  ],
});
