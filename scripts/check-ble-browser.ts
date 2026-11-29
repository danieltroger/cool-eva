import assert from "node:assert/strict";
import type { Rig } from "./ble-check-rig.ts";
import type { WebBluetooth } from "../public/lib/ble-state.js";

export async function checkBleBrowser(): Promise<void> {
  const browser = installBrowser();
  let rig: Rig | undefined;
  try {
    // Import after installing location: BLE_MODE is fixed when the page modules load.
    const { createRig, KEY, until, settle } = await import("./ble-check-rig.ts");
    rig = await createRig();
    const radio = rig.environment.bluetooth?.();
    assert.ok(radio, "the synthetic radio must provide Web Bluetooth");
    let chooserCalls = 0;
    let lookupCalls = 0;
    let rejectConnect: ((error: Error) => void) | undefined;
    const connect = rig.device.gatt!.connect;
    rig.device.gatt!.connect = () =>
      rejectConnect
        ? connect()
        : new Promise((_resolve, reject) => {
            rejectConnect = reject;
          });
    const disconnect = rig.device.gatt!.disconnect;
    rig.device.gatt!.disconnect = () => {
      rejectConnect?.(new Error("synthetic connection aborted"));
      disconnect();
    };
    const bluetooth = {
      requestDevice: (options: Parameters<WebBluetooth["requestDevice"]>[0]) => {
        chooserCalls++;
        return radio.requestDevice(options);
      },
      getDevices: () => {
        lookupCalls++;
        return Promise.resolve([rig!.device]);
      },
    };
    browser.setBluetooth(bluetooth);
    browser.stored.set("cool-eva.ble-secret", KEY);
    const link = await import("../public/lib/ble-link.js");
    const store = await import("../public/lib/store.js");
    const { connectNow } = await import("../public/views/ble-connect.js");
    let status = "";
    link.onBleStatus(next => {
      status = next;
    });
    assert.equal(link.BLE_MODE, true, "the check must exercise hosted Bluetooth startup");

    store.connect();
    await until(() => rejectConnect !== undefined && status === "connecting", "remembered connection started", 5_000);
    assert.equal(lookupCalls, 1, "opening the page must try the remembered device once");
    assert.equal(chooserCalls, 0, "opening the page must leave selection to a tap");

    connectNow();
    assert.equal(chooserCalls, 1, "Connect must reach requestDevice before awaiting anything");
    await until(() => store.connection.val === "live", "live telemetry after repicking the same device", 5_000);

    rig.device.gatt!.disconnect();
    await settle();
    await until(() => store.connection.val === "live", "same-page recovery retains the selected device", 5_000);
    assert.equal(chooserCalls, 1, "a dropped link must reconnect without another chooser");
    browser.windowListeners.get("pagehide")!();
    await settle();
    console.log("check-ble-browser: hosted startup, explicit Connect and same-page recovery passed");
  } finally {
    try {
      await rig?.close();
    } finally {
      browser.restore();
    }
  }
}

function installBrowser() {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  const timers = new Set<ReturnType<typeof setInterval>>();
  const realSetInterval = globalThis.setInterval;
  const realSetTimeout = globalThis.setTimeout;
  const documentListeners = new Map<string, () => void>();
  const windowListeners = new Map<string, () => void>();
  const stored = new Map<string, string>();
  const navigator = { bluetooth: undefined as WebBluetooth | undefined };
  const globals: Record<string, unknown> = {
    location: { protocol: "https:", search: "", host: "example.invalid" },
    isSecureContext: true,
    navigator,
    document: {
      hidden: false,
      addEventListener: (type: string, listener: () => void) => documentListeners.set(type, listener),
    },
    window: {
      addEventListener: (type: string, listener: () => void) => windowListeners.set(type, listener),
    },
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
    setInterval: (callback: () => void, milliseconds: number) => {
      const timer = realSetInterval(callback, milliseconds);
      timers.add(timer);
      return timer;
    },
    setTimeout: (callback: () => void, milliseconds: number) => {
      const timer = realSetTimeout(callback, milliseconds);
      timers.add(timer);
      return timer;
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return {
    documentListeners,
    windowListeners,
    stored,
    setBluetooth: (bluetooth: WebBluetooth) => {
      navigator.bluetooth = bluetooth;
    },
    restore: () => {
      for (const timer of timers) {
        clearTimeout(timer);
      }
      for (const [name, descriptor] of descriptors) {
        if (descriptor) {
          Object.defineProperty(globalThis, name, descriptor);
        } else {
          Reflect.deleteProperty(globalThis, name);
        }
      }
    },
  };
}

await checkBleBrowser();
