# Bluefy connection investigation, November 2026

The reported symptom was a previously working hosted dashboard that appeared to reset when **Connect** was pressed. No phone or bike was available for reproduction. The cause remains unconfirmed. The leading suspect is the automatic device reuse added in #394, with **low confidence as the cause of that particular report**. It adds a route to a cached selection that repeated Connect presses cannot replace, but no source establishes that Bluefy returned an unusable device here.

The change restores explicit selection after a reload. Open **More → Settings → Connections**, tap **Connect this phone**, choose the bike, and the header should become **live** after authentication and the first telemetry message. The saved key and automatic reconnect within the open page are retained. Reopening the page costs one selection again on both Bluefy and Android Chrome. No bike update is needed for this page-only rollback.

## History and version skew

| Change | Date | Relevance |
| --- | --- | --- |
| #315, initial BLE dashboard | 2 November | Explicit selection, followed by GATT connection, notifications and authentication. |
| #332, protocol 2 | 4 November | Changed authentication and required both ends to update. |
| #371, remove the header Connect button | 8 November | Moved the only connection action to More → Settings → Connections → Connect this phone. |
| #393, remove the origin restriction | 9 November | Removed connection gates; did not alter the protocol or GATT calls. |
| #394, reuse the previously selected device | 9 November | Added `getDevices()` before connection-policy startup and adopted its single result without opening the chooser. |

The reported deployed revision, `31d80dc`, already contains protocol 2 and #394. Comparing it with the investigated main revision, `2635023`, gives no changes in `public/lib/ble-*.js` or `src/ble-server/`. A protocol change after that deployment therefore does not explain this report.

A bike still running the code before #332 would be incompatible with the current page. The page reads INFO and rejects a differing version before sending HELLO. `ble-handshake.js` reports a protocol mismatch through the Bluetooth status; Settings shows it as a link failure with a reconnect suffix. It is not a page reload. A server that receives a HELLO with a different version sends a nonce-bound refusal. For that older installation, the bike needs updating; rebuilding the installed app is also necessary if its bundled page is older. No protocol fallback is introduced here.

## Startup and retry findings

Bluefy has included `Bluetooth.getDevices()` since version **3.0.0 (5 July 2020)**. Its [App Store version history](https://apps.apple.com/om/app/bluefy-web-ble-browser/id1492822055) says **“For developers: – New Bluetooth.getDevices() API method”**. With a stored key, #394 therefore ran its restore lookup in Bluefy too.

Before the rollback, `store.connect()` explicitly started the connection policy only in the `finally` handler of `restoreDevice()`. A never-settling `getDevices()` promise bypasses that explicit start. **It does not prevent connection indefinitely:** the separately installed periodic tick opens a missing connection, and returning to the foreground does too. An initial synthetic test that suppressed intervals overstated this risk; repeating it with the real timers showed the recovery. This is not evidence for the reported failure.

The harmful case is a lookup that returns **exactly one remembered device that cannot finish connecting**. That device becomes the selection immediately. Every press of **Connect this phone** then calls `reconnect()` on the same object instead of opening the device list, and every reload selects it again. The lookup did not filter its result by the dashboard service, either. This defeats reloading and choosing again as a recovery route. The code establishes this failure path; whether it caused the reported phone failure remains unconfirmed.

In that case, Settings alternates between **Connecting…** and a link-loss message while the header alternates between connecting and offline. The distinguishing observation is whether Bluefy's device list appeared when **Connect this phone** was pressed: this remembered-device loop never opens it. If the list appeared, #394 does not explain that attempt.

`scripts/check-ble-browser.ts` installs a synthetic browser whose device lookup never settles and runs the real `store.connect()`, client handshake, server, stream and timers. It checks the rollback's contract: opening the page must not call that lookup, explicit selection must authenticate and receive telemetry, and reconnect after a radio disconnect must not reopen the chooser. Restoring #394 fails the no-lookup assertion. The existing BLE client checks continue to cover a browser with no `getDevices()` method. These checks validate the rollback, not the cause on a phone.

## Browser evidence and limits

Sources below were opened and read on 29 November 2026. Public reports describe their own devices and versions; they do not establish this phone's behavior.

| Call or behavior | Evidence and consequence |
| --- | --- |
| `requestDevice()` from a tap | The [Bluefy support guide](https://bluefy.app/guide.html) says **“Tap the Connect button on the website”**, then select the device. The restored flow follows that documented path. |
| `getDevices()` and reachability | The [Chrome team's permitted-device connection sample](https://googlechrome.github.io/samples/web-bluetooth/watch-advertisements-and-connect.html) warns **“These devices may not be powered on or in range”** and waits for an advertisement before connecting. A permission result alone is not proof of a usable link. |
| `watchAdvertisements()` | Used by that Chrome sample; not called by this dashboard. Adding it would add another capability dependency, so the rollback uses the existing chooser instead. |
| `forget()` | Not called by this dashboard. Clearing browser permissions is not needed for the rollback. |
| Notifications | In [the first-hand Bluefy notification report](https://github.com/capacitor-community/bluetooth-le/issues/470), failures involve a wrapper library; a later reporter says **“After switching to the Web Bluetooth API directly, everything works on Bluefy (notifications included).”** This dashboard already uses the direct API and `addEventListener`. The report does not prove notifications always work. |
| Write method | The same report confirms reads and `writeValueWithResponse()` working. A separate [application's compatibility notes](https://github.com/SmartParksOrg/ble-settings-app#browser-support-details) say **“Bluefy has no writeValueWithoutResponse.”** This dashboard uses `writeValueWithResponse()` exclusively; that call predates protocol 2 and #394. |
| Reconnect and user activation | The chooser runs directly from the tap. Reconnect within an open page uses the already selected device, as before #394. There is no claim that a remembered result after a full reload is equivalent on every browser. |
| MTU and sizes | The page writes frames of at most 180 bytes. The server sends at most `min(MTU − 5, 512)` bytes per notification. These limits did not change in #394 or after `31d80dc`. Synthetic MTU checks cannot verify the phone's negotiated MTU or long-write behavior. |

The rollback removes the remembered-device trap; the cause of the particular phone failure remains unconfirmed. If explicit selection still fails on a phone, record whether the chooser appeared and the exact Bluetooth status shown in Settings. That distinguishes selection, version mismatch, notification failure and a missing authenticated welcome without guessing from the header alone.
