import assert from "node:assert/strict";
import type { Rig } from "./ble-check-rig.ts";
import type { WebBluetooth } from "../public/lib/ble-state.js";

export async function checkBleBrowser(): Promise<void> {
  const browser = installBrowser();
  let rig: Rig | undefined;
  try {
    // Import after installing location: BLE_MODE is fixed when the page modules load.
    const { createRig, KEY, until, within, settle } = await import("./ble-check-rig.ts");
    rig = await createRig();
    const radio = rig.environment.bluetooth?.();
    assert.ok(radio, "the synthetic radio must provide Web Bluetooth");
    let chooserCalls = 0;
    let lookupCalls = 0;
    const bluetooth = {
      requestDevice: (options: Parameters<WebBluetooth["requestDevice"]>[0]) => {
        chooserCalls++;
        return radio.requestDevice(options);
      },
      getDevices: () => {
        lookupCalls++;
        return new Promise<never>(() => undefined);
      },
    };
    browser.setBluetooth(bluetooth);
    browser.stored.set("cool-eva.ble-secret", KEY);
    const link = await import("../public/lib/ble-link.js");
    const store = await import("../public/lib/store.js");
    assert.equal(link.BLE_MODE, true, "the check must exercise hosted Bluetooth startup");

    store.connect();
    await until(() => store.connection.val === "offline", "startup without waiting for a device lookup");
    assert.equal(lookupCalls, 0, "opening the page must not start an optional device lookup");
    assert.equal(chooserCalls, 0, "opening the page must leave selection to a tap");

    await within(link.chooseAndConnect(), "the Connect action authenticates");
    browser.documentListeners.get("visibilitychange")!();
    await until(() => store.connection.val === "live", "live telemetry after explicit Connect");
    assert.equal(chooserCalls, 1);

    rig.device.gatt!.disconnect();
    await settle();
    browser.documentListeners.get("visibilitychange")!();
    await until(() => store.connection.val === "live", "same-page recovery retains the selected device");
    assert.equal(chooserCalls, 1, "a dropped link must reconnect without another chooser");
    assert.equal(lookupCalls, 0, "same-page recovery must not depend on getDevices either");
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
  const intervals = new Set<ReturnType<typeof setInterval>>();
  const realSetInterval = globalThis.setInterval;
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
      intervals.add(timer);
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
      for (const timer of intervals) {
        clearInterval(timer);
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
