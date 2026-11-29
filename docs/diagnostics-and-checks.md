# Diagnostics, service mode, and the check suite

Where the long prose from `src/diagnostics/`, `src/http/`, `src/gps/`, `src/ws.ts`, `src/storage/` and `scripts/` now lives. Moved here 2026-08-19 under CLAUDE.md's comment budget; nothing was shortened on the way, only relocated. The code keeps a sentence and a pointer, plus two classes of comment that do not survive a link: a hazard a reader must meet at the line, and a check's own account of what it would fail to catch.

Sibling documents: local CAN observations (local-only) for the broadcast frames, `README.md` for the operator-facing view, `docs/` for the CAN and VCU subsystems.

---

## 1. Three fault channels, three encodings

The bike answers three different questions about faults, and conflating them has already caused confusion in this project's own notes.

| Channel | Question | On this bike | Decoder |
| --- | --- | --- | --- |
| Connectivity-Hub type 25 (`0x19`), also on CAN `0x410` (which the cluster transmits) | what is ACTIVE right now | 0 or 1 entries, and it flickers | `src/diagnostics/decode.ts` |
| OBD-II mode 03 | what is STORED | 39 entries, stable | `src/diagnostics/obd-dtc.ts` |
| KWP `0x17` freeze frame | the conditions when ONE code latched | one record per component | `src/diagnostics/freeze-frame.ts` |

A bike with 39 stored and 1 active is exactly this bike's current state.

### The encodings are different too, which is the actual trap

- The hub and the freeze-frame service speak Energica's own **(component, symptom)** pair — the `COD.` and `SYMPTOM` columns of `src/diagnostics/dtc-table.ts`. Component numbers run 1…63, symptoms 0…15.
- Mode 03 sends the **16-bit binary DTC** a generic scan tool would print. The table is reached through its OBD column instead, via `lookupByObdCode()`.

The two are not convertible by arithmetic, and feeding one encoding to the other's lookup silently produces wrong names rather than no names: the hub's `2C 00 00` reads as **P0A07** under the component reading and as **P002C** under the binary one. Going the other way, sending `0x0514` to the `0x17` service because mode 03 called something P0514 asks for component 1300, which does not exist.

In the freeze-frame request the SYMPTOM is not sent at all. It comes back in the status byte's high nibble, so the caller asks about a component and the ECU says which of that component's faults it has a frame for. Everything in that decoder therefore keys off the RETURNED pair, never the requested one.

---

## 2. Energica's DTC table

`src/diagnostics/dtc-table.ts` — 154 codes, data only.

### 2.1 Sources, and how they were reconciled

**First source.** Transcribed from `<Energica_Manuals>/2 Technical/CAN & Diagnostics/CANBUS from Type Approval.pdf` (EN.H.010134.001.OBD E2110, 24/03/2022, §7.6.2.7.4 "List of all OBD output codes and formats used").

**Second source, 2026-08-15 — the manufacturer's diagnostic definitions.** The same table has one JSON `{id, code, symptom, title}` record per fault. Where the two agree, the transcription is corroborated through a machine-readable definition rather than a PDF read by eye. Against the 2021 extract they share **147** (component, symptom) pairs and **144** of those carry an IDENTICAL OBD code; the 2024 extract adds two pairs and changes none of those numbers otherwise.

**⚠️ The two definition versions are ONE source, not two.** Both the 2021 definitions (153 records) and the 2024 definitions (155) were compared; the 2024 table is a strict superset with ZERO id or title changes — it only adds (4,5) U0115 and (35,2) B1021 "REAR BRAKE PROLONGED PRESSURE FAULT". So the newer definitions cannot corroborate the older ones: it is the same file carried forward. Where the definitions and the PDF conflict, three years of shipping did not settle it.

**Coverage** is one-directional once both definition versions are counted: the PDF has nothing the 2024 definitions lack, and the definitions carry seven codes the PDF omits — 51/0, 52/0, 54/13, 60/0, 63/0, 63/1, all six of which are in the table, plus (35,2) B1021, which is not. "Coverage differs in both directions" was the 2021 reading and it died with the U0115 retraction.

**(35,2) B1021 is deliberately not added.** Nothing states its MIL, and the table's third column is what Energica means by a code _on this vehicle_, which that source does not carry either. It is a real gap, written down so the next reader does not have to re-derive the extract to find it.

**⚠️ MIL is unknown for the six dictionary-only codes**, and they carry `null` to say so. Only the PDF has a MIL column and it does not list them; the dictionary has no MIL field at all, for any code. `false` would have been a claim — the dashboard renders it as "warning lamp: no" and sorts the code with the harmless ones.

**Keyed by two columns, not one.** `COD.` (component, 1…63, every one used) and `SYMPTOM` (0…15). The OBD column is the translation for a generic scan tool and is **not unique**: U0182 appears under both component 39 and component 40, and `lookupByObdCode` returns the first — the low-beam entry (39), which the document lists first. So (component, symptom) is the primary key.

### 2.2 The water pump: why (44,0) is P0A07

These rows were swapped on 2026-08-15 and the swap was **wrong**; it was reverted 2026-08-16. The type-approval PDF's original pairing stands: symptom 0 (open circuit) is **P0A07**, symptom 2 (locked) is **P0A05**. The bike itself settles it, and the evidence was already in this repo.

**✅ What the VCU actually transmits.** `scripts/captured-dtc-transfer.ts` holds a real mode-03 reply, 2026-08-04, byte-identical across five transfers. Its 39 two-byte DTCs contain `0A 07` — P0A07 — and **no** `0A 05`. This bike's chronic fault is (44,0), the open pump driver: the coolant pump is wired to the heated-grip output, leaving the VCU's own pump driver open. It is the one fault known to be real independently of anything on the bus, it is permanently present, and it is therefore necessarily among the stored codes. Under the swap the stored list claimed a _seized_ pump and no open-circuit fault at all, on a bike whose pump is not connected to that driver and so cannot seize. Run `node --experimental-strip-types scripts/decode-dtc-response.ts` to see it.

**✅ The list is in component order** — a check on the reading rather than an argument for it. The 39 codes walk components 1, 3, 4, 4, 5, 6, 7, 10, 11, 12, 12, 16, 20, 22, 34…40, 41, 42, 44, 46, 48, 49, 53, 53, 54×6, 56, 56, 61, 62 — strictly ascending, symptoms ascending within a component. P0A07 lands between P0121 (42,0) and P1044 (46,0), i.e. in component 44's slot. That is worth nothing as evidence about WHICH symptom, since both readings put the code on component 44; it only confirms the code was read off the right row. Do not stretch it further — the list carries plenty of non-minimal symptoms (P0514 is (4,2), P1012 (10,2), P1016 (11,2), P1020 (12,2), P1021 (12,3), P0601 (53,4), and the charge-manager block reaches symptom 11), so "symptom 2 would be the odd one out" is **false** and was claimed once.

**❌ Why the SAE J2012 argument for the swap does not hold.** It ran: an "open circuit" description under a "CIRCUIT HIGH" name is self-contradictory, so the rows must be swapped. But HIGH ⇒ OPEN and LOW ⇒ SHORT is Energica's convention throughout this very table, and it is the physically right one for a pulled-up driver-diagnostic input — an open circuit floats high, a short to ground reads low. Uncontested examples in the same file: (4,3) P0516 "…CIRCUIT LOW" = short circuit against (4,4) P0517 "…CIRCUIT HIGH" = open circuit, and (16,0) P0A10 "…CIRCUIT HIGH INPUT" against (16,1) P0A09 "…LOW INPUT". The type-approval PDF spells it out in the code names themselves: P0117/P0118 "COOLANT TEMPERATURE CIRCUIT LOW (SHORT CIRCUIT)" / "HIGH (OPEN CIRCUIT)", and P0A02/P0A03 the same. So P0A07 "CIRCUIT HIGH" = open circuit is the CONSISTENT reading; the premise of the swap was backwards.

**🟡 The dictionary still says otherwise**, in both the 2021 and the 2024 build — `{P0A05: open, P0A06: short, P0A07: locked}` — and that is left recorded rather than explained away. Three things weigh against it: the two builds are one file carried forward, not two witnesses; the definitions cover Energica's range while the Ribelle workshop manual p.288 is bike-specific and agrees with the type-approval PDF; and the reference lookup uses (code, symptom) and prints the id without matching it to the transmitted DTC, so an incorrect id would not affect that lookup. That is exactly the kind of field that rots unnoticed.

**📌 The row that still looks wrong, and why it isn't evidence.** Symptom 2 now reads P0A05 "…CONTROL CIRCUIT/OPEN" against the description "Water pump locked", which is the same shape of mismatch the swap pointed at. Recorded here so round three does not start from it: the `name` column is the code's GENERIC SAE name and `description` is what Energica means by it ON THIS VEHICLE, and those two are allowed to diverge — that is the whole reason the table has both columns. More to the point the mismatch is symmetric and so decides nothing: a locked rotor is not a circuit fault at all, so whichever of the three codes Energica hands it will carry a name that does not fit. Under the 2026-08-15 swap the very same complaint applied to P0A07 "…CIRCUIT HIGH" = "locked". Only symptom 0 has a name that must fit, and it does.

### 2.3 (61,2), the added rows, and (4,5)

**(61,2) C0065, corrected 2026-08-15.** This was recorded as the dual code "P2158+P0500", named "VEHICLE SPEED SENSOR 'A' + VEHICLE SPEED SENSOR 'B'". That was a deliberate reading, not a slip — the PDF's cell does appear to name both sensors' codes for the both-failed case, and the interface carried a special note for it. The diagnostic dictionary gives one ordinary code instead, C0065, and that wins: it was the only "two codes at once" entry in either source, and a scan tool has one code slot per fault to receive it in, so the dual form could never have been transmitted as written. The name in the table is the manufacturer's title, since the PDF's name described the pair rather than C0065.

**(4,5) U0115, kept 2026-08-15 and confirmed 2026-08-16.** It was the one entry the 2021 definitions had no record of, kept on the argument that its silence there was a gap rather than evidence. The 2024 definitions carry it, identical id and title. The gap was the older extract's, not the PDF's.

**Added 2026-08-15 from the diagnostic definitions**, MIL unknown for all of them: (51,0) P1050, (52,0) P1051, (60,0) P1052, (54,13) C1018, (63,0) B1019, (63,1) B1020. Components 51, 52 and 60 are the battery's three statistics records, and their existence is why the component range reads 1…63 — the file used to call those numbers unused, on the strength of the PDF's gap alone, and the PDF's table stops at 62. The names are the manufacturer's own titles: the PDF's "DTC NAME" column is where the terser house names elsewhere in the table come from, and it has nothing to say here.

**Component 53** is the safety micro's own self-check: every symptom shares the one description "LOW LEVEL SAFETY ERROR" and the detail is in the DTC name. **Component 54** is the charge manager, the AC/DC charging state machine.

---

## 3. The Connectivity Hub's active list (type 25 / CAN `0x410`)

`src/diagnostics/decode.ts`. Pure — bytes in, values out — so it can be replayed from a capture.

The same 8-byte message reaches us over two transports and one decoder serves both (`src/ble/client.ts`, `src/can/hub-mirror.ts`):

- **Bluetooth** — the hub's notify characteristic, in reply to `04 11 25 FF`
- **CAN `0x410`** — the whole hub message set is on the VDB bus with byte 0 = type and byte 1 = sub-index. ⚠️ The **instrument cluster** transmits it, not the hub (`docs/can-0x410.md`). Confirmed in the 2026-08-02 capture: `1A 00`/`1A 01`/`1A FE` GPS, `02 xx` vehicle status, `04 xx` odometer, `00 FF` seed.

Layout, from `CommParser.java`'s `case DIAGNOSTICS:` branch — an unfinished stub that decodes two codes per message and then throws them away:

```
b0 = 25          message type
b1               sub-index: 0x00 first page, 0xFE last page, 0xFF whole list
b2..b4           first code:  b2 | b3<<8 | (b4 & 0x0F)<<16
b5..b7           second code: b5 | b6<<8 | (b7 & 0x0F)<<16
```

Each code is 20 bits and the top nibble of b4/b7 is masked off — the app never used it, so we log it (`flags`) rather than assume it is padding.

**✅ This is the currently-ACTIVE fault list, not stored history.** Every early reply came back EMPTY (zero codes) while OBD-II PID 0x01 reported 38 stored, and two readings fit: the hub serves only currently-active faults while PID 0x01 counts stored history, or the VCU refuses the list while the bike is parked. It is the first. Across `capture-20260804-193952` — 19:39 to 20:26, riding, then a 19 kW DC charge, then riding — **11 of 47** once-a-minute replies carried ONE code while PID 0x01 read 39 stored throughout. Stored history cannot flicker, and the empty replies came with the bike awake and moving, so emptiness is not a parked-state refusal either. Two non-empty replies out of eight in the 2026-08-02 boot captures say the same thing.

**✅ The low 16 bits are the component number** — `matchedBy: "component"`. Every non-zero field seen so far is raw `0x0002C`: component 44, which the table gives as P0A07 "Water pump open circuit fault". That is the one fault on this bike known to be real independently of anything on the bus. Reading the same bytes as a binary OBD-II DTC gives "P002C", which is nowhere in the table. One non-zero field decides that much.

**🟡 The top nibble being SYMPTOM is still untested.** It has been 0 in every reply ever received, so "symptom" and "padding" and "flags" all predict exactly what we have seen — P0A07 is symptom 0, so the match above would have worked under any of them. Nothing distinguishes them until a code with a non-zero top nibble arrives. `flags` keeps carrying that nibble separately for that reason. **Do not upgrade this marker on the strength of more symptom-0 codes.** Both readings are still computed and `raw` is still carried through, because one component/symptom pair is not a survey of the encoding; the OBD branch is an unexercised fallback rather than an open question.

**🟡 The code FLAPS.** In that capture it was present at 19:40, 19:48, 19:53, 19:56, 20:01, 20:04, 20:07, 20:11, 20:12, 20:17 and 20:25, and absent at every other poll — while riding and while charging alike, so it does not track either state. A permanently open circuit ought to report every time, which says something gates the test; the VCU only exercising the pump driver when it commands the pump on would fit, but that is a guess and only the flapping is observed. At one poll a minute the series is undersampled, so the gaps are a sampling artefact as much as anything — **do not read a period out of them**.

**The type-31 companion message.** The hub answers `04 11 25 FF` with TWO messages, ~10 ms apart: a type 31 that no version of the app knows about, then the type-25 list. Verified live 2026-08-02 on both transports — type 31 appears only in reply to this request (it is absent from the 90 s baseline capture) and always immediately before the list, twice in a row 60 s apart, payload `1F FF 01 03 01 02 04 00` both times. What its six bytes mean is unknown, so it is logged, not decoded.

**Paging has never actually been observed.** Every reply so far has been a single `0xFF` frame carrying one code or none, which is exactly what an active list on a bike with one active fault looks like. `DiagnosticListAssembler`'s paging is therefore inferred, not confirmed, and deliberately tolerant: the sub-index convention comes from the hub's other multi-part messages (odometer, GPS and vehicle status all end their sequence with `0xFE` and use `0xFF` when the whole message fits one frame), so any sub-index is accepted as a continuation page and only `0xFE`/`0xFF` end the list. `MAX_PAGES = 100` bounds a stuck hub: 39 codes is 20 pages, so it is ~5× the largest list we have reason to expect.

A zero code field is padding, not a code: a list with an odd number of codes leaves the second slot of the last page zeroed, and component 0 does not exist in the table. That also discards that slot's flags nibble; if the top nibble ever turns out to carry something on its own, the raw-frame dump in `src/diagnostics/record.ts` is what would show it.

---

## 4. OBD-II modes 03, 07 and 0A

`src/diagnostics/obd-dtc.ts` (pure decode) and `src/diagnostics/stored-codes.ts` (the side-effecting half).

**✅ Proven on the bike 2026-08-04.** Mode 03 returns, byte-identical across five captured transfers, an 80-byte payload starting `43 27`:

```
43 27 05 62 10 00 10 03 05 14 C1 11 C1 12 …
^^ ^^ ^^^^^ ^^^^^
|  |  |     second code, P1000
|  |  first code, P0562
|  count = 0x27 = 39, exactly what mode 01 PID 01 reports
mode 03 positive response
```

ISO 15765-4 §6.3: over CAN the byte after the service id is the number of codes. Confirmed here — the byte read `0x27` and exactly 39 code pairs followed. It is trusted only as a **cross-check, never as the loop bound**: the payload's own length decides how many codes are read, so a wrong count byte cannot walk us off the end. `00 00` is an empty slot, not code P0000 — a list with an odd number of codes pads its last frame out, and Energica's table has no P0000 either, so keeping it would put an unnameable phantom on the screen.

**⚠️ Modes 07 and 0A got NO REPLY AT ALL** — six attempts over 5 s windows on a quiet bus, silence rather than a negative response. That is **not** the same claim as "nothing is pending", and nothing in the decoder or on the dashboard may render it as one: an ECU that does not implement the service and an ECU suppressing the answer look identical from here. The transport reports silence as its own outcome (`src/can/obd-dtc.ts`) rather than as an empty list, and `stored-codes.ts` keeps `no-response` distinct all the way to the screen.

### The distinction `stored-codes.ts` exists to protect

"The bike says there are no codes" and "the bike said nothing" are different claims, and every state keeps them apart:

| state | means |
| --- | --- |
| `not-read` | never asked this run |
| `codes` | the bike answered; `codes` may legitimately be empty |
| `no-response` | asked; nothing came back. **Not** "no codes" |
| `not-asked` | never made it onto the bus — our socket, not the bike. `can0` drops whenever the service restarts, and attributing that to the bike would be exactly the kind of invented answer this module exists to avoid |
| `incomplete` | a transfer started every time and never finished. Distinct from silence |
| `refused` | the bike refused, by name |
| `unrecognised` | something answered, but not in a shape we recognise |

A count is recorded as a signal **only when the bike actually answered**. Recording 0 for a silent mode would put a confident "no pending codes" into the ride log and onto the dashboard — and `record()` refreshes a signal's timestamp on every call, so it would also look freshly confirmed forever. `readAt`/`ageMs` are only stamped when a question actually reached the bus: "Last read: 3 s ago" next to a list we failed to send would be the screen inventing a freshness it does not have.

**Only counts become signals.** 39 stored codes would mean 39 more keys in `liveState`, which `ws.ts` broadcasts whole every 5 seconds, for a list that changes about as often as the bike is serviced. The codes go out over `/stored-dtcs` instead, and the journal names every one of them when the list changes.

The journal signature is taken over the **codes**, not the summary line. `describeReadOutcome` says "39 stored code(s)" and nothing more, so a service that cleared one code and set another would leave the count at 39, match the previous signature, and never print the list — silencing the journal for exactly the change worth finding later. The counts are the only signals, so this journal is the only durable record of WHICH codes were stored.

**Nulls, not empty strings or `false`.** A code Energica's table does not list has no MIL column, and rendering that absence as "warning lamp: no" would be an answer we do not have. Mode 01 PID 02's freeze-frame code with `raw: 0` becomes a row with an **empty** `obdCode` rather than null and rather than "P0000": null is reserved for "PID 02 has not answered yet", which the dashboard has to be able to tell apart from the bike saying there is no freeze frame.

---

## 5. Freeze frames over KWP `0x17`

Since #226 the service reads these per-code records itself and the Faults tab shows the values — the read's own budget inside the OBD poller hold, the store's clobber rule, the four UI states and the bounds findings are in [`docs/freeze-frame.md`](freeze-frame.md). This section stays the protocol's provenance.

`src/diagnostics/freeze-frame.ts`. Pure — bytes in, values out, no socket and no clock — so the whole thing is exercised from a laptop against constructed payloads (`scripts/check-freeze-frame.ts`).

### 5.1 The request is proven, and so, now, is the response layout

**✅ The request is proven, twice over.**

- On the wire, 2026-08-08, passive capture: service `0x17` was sent 29 times, to micro A8 and to no other, and every one of the 29 got a POSITIVE `57` reply. So the service exists on THIS bike, on that micro, and it answers.
- In Energica's own protocol definitions, 2026-08-16: service byte `0x17` has a two-byte identifier `[(code & 0xFF00) >> 8, code & 0xFF]`; the sequence is TesterPresent → `10 81` → full DLC → send, against VCU-Safety. No SecurityAccess anywhere in that path.

```
request   7C0:  A8 03 17 <componentHi> <componentLo> 00 00 00
response  7E0:  F1 ..  57 …
```

**✅ The response layout is now proven too, and this paragraph used to say the opposite.** It read: _"the census counted service bytes and discarded the payloads, so no `0x17` reply has ever been recorded."_ That was wrong. The census looked at `7C0`, which carries only requests; the replies were on `7E0` the whole time. All 29 are in `scripts/captured-freeze-frames.ts`, and §11.3.1 has what they settle. The reasoning below is kept because it was right — the 5-byte reading it argues for is the one the captures confirm — but read it as the argument that anticipated the answer, not as an open question.

**🟡 What IS known:** Energica's definition reads the status from index 3 of its buffer and starts the fields at index 4, walking the DTC's infokeys in order by datatype width (another owner's implementation gives the same two constants). Both agree the status sits immediately before the fields. What neither settles is whether that buffer still has the `57` service byte on the front — so there are two readings, and they differ by ONE byte:

```
5-byte header  57 <count> <compHi> <compLo> <status> <fields…>   ← implemented
4-byte header  57         <compHi> <compLo> <status> <fields…>
```

The 5-byte reading is preferred because it makes `0x17` the same shape as its sibling `0x18` ReadDTCByStatus, which was seen on A8 in the same capture and answers `58 <count>` followed by 3-byte `<hi> <lo> <status>` records — the reference "unconditionally skips payload[0]" before walking those. A `0x17` reply that is that header with exactly one record, then the fields, puts status at index 3 and fields at index 4 of a service-byte-less buffer, which is precisely what that definition specifies. **That is a coherent story, not a proof.**

**⚠️ So the decoder reports rather than assumes.** The length was expected to settle it, and it did not: `5 + fields + 1` and `6 + fields` are the same number, so the arithmetic cannot separate a 5-byte header with a trailer from a 6-byte header without one. What settled it was decoding all 29 against physical bounds (§11.3.1). `headerBytesThatFit` does that arithmetic on every decode and is the first thing to read on the first live reply:

| `headerBytesThatFit` | means |
| --- | --- |
| `[5]` | the implemented reading is right |
| `[4]` | 🚨 the header has no record-count byte; every field is shifted one byte and the numbers are wrong. Change `FREEZE_FRAME_HEADER_BYTES` |
| `[]` | **what every real reply actually returns.** Not an error: the payload is one byte longer than header-plus-fields, and that byte is `trailingHex`. See §11.3.1 |
| `[5, 4]` | impossible unless the shortlist is empty, since the two differ by one |

Empty when the shortlist is unknown, because then there is nothing to compare a length against. `trailingHex`, `truncated` and a `recordCount` that is not 1 are the other tells, and none of them is smoothed away. `trailingHex` was written down as needing to be empty if the layout above is right. On all 29 real replies it is NOT empty, and the layout is right anyway — the rule was a good instinct pointed at the wrong failure. It remains the most informative field here, just not in the direction predicted.

**A reply of exactly 4 bytes is the interesting case**: that is a valid empty-shortlist frame _under the 4-byte reading_, i.e. the one reply shape that would falsify the choice. It is reported rather than decoded — reading it would mean silently switching layouts mid-flight — but `rawHex` carries the bytes out, which is what makes it actionable instead of merely rejected.

**Every response variant carries `rawHex`**, not just the successful one. On the first read against a real bike the LIKELIEST outcome is `unrecognised`, and that is precisely the reply whose bytes would say what the layout actually is. A one-line reason with the payload thrown away would waste the only run that could settle it.

`payload` given to `decodeFreezeFrameResponse` starts with the response service byte — `57` positive, `7F` refusal — with every ISO-TP PCI byte already stripped. That is this repo's convention everywhere and it is ONE MORE than the index another owner's implementation counts from, which counts a payload with the service byte removed. Both readings put the fields in the same place; only the numbers in the two files' comments differ.

**Somebody else's refusal on the shared response id** is a thing that happens rather than a hypothetical: this repo's own parameter sweep asks `0x22` on `0x7C0` and is answered on `0x7E0`, so a `7F 22 31` can land in our reply window. Filing it as ours would report the freeze-frame read as refused when the micro never heard the question, and `service` sitting in the result does not help — the KIND already claims it answered us. Likewise `component-mismatch` is kept apart from `unrecognised` for the reason `src/vcu/param-codec.ts` keeps `identifier-mismatch` apart: the bytes decode perfectly, they are just the answer to another question.

**NRC `0x78` responsePending is a WAIT, not a refusal** — the micro is saying "ask again shortly". Whoever wires the transport must keep the reply window open after one instead of treating `refused` as terminal; `negativeResponseCode` is what to switch on.

**The target is not a parameter.** All 29 captured `0x17` requests went to A8, Energica's own definitions target VCU-Safety, and the freeze-frame flash bookkeeping fields (`FlashExt*`, infokeys 102…105) sit with the safety micro. Making the target callable would invite asking A9, which would at best answer nothing and at worst answer something else. The CAN ids are the ordinary VCU pair, `0x7C0` out and `0x7E0` back.

The request frame is zero-padded to a full 8-byte DLC because Energica's request definition specifies "full 8-byte DLC" — the length byte governs, but a short frame is a difference from the only known-good sender and this is not the place to introduce one.

**Why the request is not built through `src/vcu/param-codec.ts`.** That module's request union is the guarantee that nothing in this repo can write to the VCU's calibration EEPROM, and its comment says which services may never be added to it. Widening it for a service that reads a different thing entirely would spend that guarantee for no gain, and would put `0x17` one keystroke away from `0x14` and `0x31` in the same switch. The FRAMING is shared — same extended addressing, same target byte, same PCI, same request and response ids — and it is shared by being the same three lines, which is cheaper than the coupling. What cannot be duplicated so cheaply is the session, which is why nothing in this repo sends this frame yet.

A component number outside 1…63 is **thrown, not clamped**: it is a bug in the caller, and truncating it into range would ask about a different fault and answer confidently about the wrong one.

### 5.2 The status byte

**🟡 Inferred, 2026-08-16**, and one notch weaker than the layout above: this follows another owner's implementation, not any capture.

```
bits 7:4  symptom — part of the code's identity, not a flag
bit  3    lamp on
bits 2:1  0 = not active · 1 = active · 2 = memory / freeze frame
bit  0    stored in memory
```

**⚠️ It is NOT the generic ISO 14229 DTCStatusMask**, which assigns those bits differently — so decoding one of these with a standard scan-tool status decoder gives confident nonsense.

`activity` is kept as the raw two-bit field rather than being flattened into booleans: the value 3 is not described by any source, and a boolean pair would have to invent a meaning for it.

The symptom is part of the code's identity, not a status flag: component 8 symptom 3 is U0113 and symptom 4 is U0114. Energica's own definition matches on `(status & 240) >> 4`.

### 5.3 Info keys and shortlists

`src/diagnostics/infokey-table.ts` — Energica's freeze-frame field dictionary, 120 "info keys". The manufacturer's own definition carries 120 records of `{id, name, unit, equation, datatype}`. Every fault in `fault-infokeys.ts` names a subset of these ids, IN ORDER, and that ordered subset IS the layout of that fault's freeze-frame payload. So the table is two things at once: the names and units that make a freeze frame readable, and — through `datatype` — the byte widths that make it decodable at all.

**Two independent copies were compared, 2026-08-16**, and they agree on all 120 rows for `name`, `equation` and `datatype`:

- the 2021 telemetry-scaling table
- the 2024 diagnostic-field JSON, independently supplied by a second owner

The 1.2.0 and 1.3.0 definitions carry the same table.

**⚠️ The units come from the CSV, deliberately.** The 2024 JSON copy has `EF BF BD` (U+FFFD REPLACEMENT CHARACTER) where the degree sign belongs, in all 11 temperature rows — the manufacturer copy is damaged, so reading it inherits `<?>C`. The CSV is the only clean source for `°C` and is therefore authoritative for `unit`. That is the one column where the two sources differ, and it differs in exactly those 11 rows.

**⚠️ `id` is NOT an address.** It is the dictionary's internal signal index and it has no meaning on the wire. The tempting reading `CommonIdentifier = 0x2000 | id` was tested against a real bank-2 dump and **refuted** (width agreement is 31.7 % against a 39.0 % chance baseline, and a 29-long run of 2-byte signals cannot be placed anywhere in bank 2 at any offset). Energica's own definitions explain why: `(bank << 12) | id` is real but applies to a DIFFERENT table, the live-data table, which carries its own per-signal `bank`. This one carries none. So these ids are an index INTO A FREEZE-FRAME PAYLOAD. **Do not pass one to `src/vcu/param-codec.ts`.**

**What is not known:** nothing in the infokey table has been read off this bike. The table is the manufacturer's, the widths are the manufacturer's, and the claim that a payload is these fields concatenated in infokey order is Energica's own diagnostic definition.

`src/diagnostics/fault-infokeys.ts` — one ordered shortlist per fault. **155 faults, 944 references, every one resolving into 1…120 with none dangling.** Recorded 2026-08-16 from the 2024 diagnostic dictionary; the 2021 build carried the same table with 153 faults and 931 references, and the newer one only ADDS (4,5) U0115 and (35,2) B1021 — no removals and no changes to a shared list. So the two builds are one source carried forward, not two agreeing sources.

**⚠️ The order is the wire layout, not a display preference.** A freeze-frame payload is these fields concatenated in exactly this order, each occupying its datatype's width. Sorting a list, de-duplicating it, or filtering out a field whose name means nothing to us would silently shift every field after it and decode the rest of the frame as garbage that still looks like numbers. Treat each array as a struct definition.

**⚠️ `definitionObdCode` is a cross-check, not an authority.** It is the manufacturer's definition of each (component, symptom) pair, carried so a change in either source shows up as a diff rather than as nothing. Where it disagrees with `dtc-table.ts`, **the DTC table wins**: that table is reconciled against the type-approval PDF and against this bike's own mode-03 reply, and this one is a single vendor build. There are exactly two disagreements today, both the water pump — the dictionary swaps (44,0) and (44,2) relative to the PDF — and `scripts/check-freeze-frame.ts` asserts that the set is still exactly those two, so a third one cannot appear quietly.

**One fault, (60,0) `P1052` BATTERY STATISTICS INFO3, has an EMPTY shortlist.** That is Energica's data, not a gap in the extraction, and it decodes to a freeze frame with no fields — which is a real answer and not an error. `shortlistKnown: false` (no shortlist for the returned pair) and an empty frame must not look the same on screen.

Fields are read **big-endian**, like every other multi-byte value on this diagnostic channel — and unlike the broadcast frames, which are little-endian (`src/can/decode.ts`). Mixing those up is a silent factor-of-256 error. `readFields` **stops** at the first field that does not fit rather than skipping it: skipping would decode every LATER field from the wrong offset, and those would come out as numbers, not as errors.

The largest freeze frame Energica's own table can describe is 25 bytes — a 5-byte header plus (51,0) P1050's twelve fields, which is `MAX_FREEZE_FRAME_FIELD_BYTES` in `fault-infokeys.ts` and is asserted at 20 by `scripts/check-freeze-frame.ts`.

### 5.4 The other freeze-frame route, and what must never be implemented

Energica's definitions include a second route, dumping the whole stored freeze-frame LOG as a stream, via `0x35` RequestUpload with identifier byte `0x12` and operand `FF`×10, then N × `0x36` TransferData, then `0x37`. That is what the observed 1198-frame transfer actually was: `A8 10 0C 35 12 FF FF FF` is RequestUpload with identifier `0x12` and a 10-byte operand, and `1 + 1 + 10` is the `0x0C` the First Frame declares. **⚠️ Calling it an A8 memory-image dump is WRONG.** Each `0x36` reply carries one record: a 4-byte big-endian timestamp (seconds since 2000-01-01), then `<compHi> <compLo> <status>`, then the same info-key field block. It is a read, and it would give timestamps `0x17` does not — but it is 1200 frames of upload-family services, and `0x17` answers the question this app is asking about one code at a time.

**⚠️ Read-only, and structurally so.** `FreezeFrameRequest` is a closed union with ONE member, and the encoder throws on anything else. `0x17` is a read; the neighbouring protocol services are not, and none of them may ever be expressible here:

- **`31 FE` StartRoutine** with the 8-byte operand `01 00 00 00 01 FF FF FF`, then `33 FE` RequestRoutineResults polled until it reports 0 — the freeze-frame ERASE, and it takes SecurityAccess first (`27 01` on A8) where the read takes none. It exists, it is written down so nobody has to rediscover it, and it is **deliberately not implemented**. It is a flash erase of the bike's own record of why it faulted: the least reversible thing in this corner of the protocol, and worth nothing to a telemetry app.
- **`14 FF FF` ClearDiagnosticInformation** — clears the stored codes. Also not ours. Note the reference sequence sends both, erase then clear, in that order.
- **`0x35`/`0x36`/`0x37` upload** — the observed 7-minute bulk read-out of A8. A read, but a 1200-frame one, and not this.

---

## 6. Extended-addressed ISO-TP, and the flow-control frame

`src/diagnostics/extended-iso-tp.ts` — the receive half of ISO-TP under EXTENDED addressing, the framing the VCU micros use, and the one thing standing between a `0x17` reply and a decoded freeze frame. Pure: frames in, payload out.

**⚠️ Why this is not `src/can/iso-tp.ts`.** That module assumes NORMAL addressing: byte 0 is the PCI and the payload starts at byte 1. The VCU's diagnostic channel puts the ADDRESS in byte 0 — `0xA8`/`0xA9` outbound, `0xF1` (the tester) inbound — and everything shifts one along. Every length therefore differs by one:

|                           | normal (`src/can/iso-tp.ts`) | extended (here) |
| ------------------------- | ---------------------------- | --------------- |
| Single Frame payload      | up to 7                      | up to 6         |
| First Frame payload       | 6                            | 5               |
| Consecutive Frame payload | 7                            | 6               |

Feeding an extended-addressed frame to the normal reassembler **does not throw**. It reads the address byte as a PCI — `0xF1` has top nibble `0xF`, so a reply would be silently `ignored` as an unknown PCI and the transfer would simply never complete. `src/vcu/param-codec.ts`'s header records the same incompatibility from the other direction. Two small correct readers beat one parameterised one whose caller has to remember which mode it is in.

**⚠️ The flow-control frame, and who sends it.** Since 2026-08-16 somebody does: `src/vcu/multiframe-transfer.ts` drives this class, answers a First Frame with `<target> 30 FF 00` synchronously from its frame handler, and takes a lease from `src/vcu/bus-lease.ts` before it starts. The reason the split exists is still worth recording, and the property it worries about was preserved rather than spent: the flow control is addressed to the target the CALLER named, never to an address read off the bus.

A multi-frame reply does not arrive unless the tester answers the First Frame with `<target> 30 FF 00`. **Verified on this bike for the OBD channel on 2026-08-04: with no flow control, 0 of 8 mode-03 requests produced a single Consecutive Frame.** So reading a freeze frame means TRANSMITTING between the request and the rest of the reply — and every freeze frame is multi-frame, because the header alone is 5 bytes and a single frame holds 6.

`src/vcu/kwp-client.ts`, which owns the only KWP session machinery in this repo, deliberately never sends one: "no flow-control frame is ever sent: this module derives no transmit address from anything the bus said". Whoever teaches a transport to send one: **take a lease from `src/vcu/bus-lease.ts` first.** The micros answer on ONE CAN id with no request/response tag, so a freeze-frame reply and a parameter read in flight together are resolved by whichever frame lands first — and a multi-frame read holds the bus for several frames rather than one.

**`MAX_PAYLOAD_BYTES = 64` is deliberately well above the 25 bytes the largest describable freeze frame needs**, rather than derived from it, so the two are tied together by an assertion in `scripts/check-freeze-frame.ts` rather than by an import. That slack is the whole point: if the layout inferred in §5.1 is wrong, the reply will be some other length, and a cap set at 25 would throw away the one piece of evidence that would show it. The cap is there only to bound what a stuck responder can make us hold. `maxFramesFor()` derives the frame-count guard from whatever cap an instance was given rather than from the default — otherwise a caller that raised the byte cap would hit a frame cap sized for the old one and see a long reply abandoned as "too many frames", which is a true statement about the wrong number.

---

## 7. Service mode over HTTP

### 7.1 `/vcu-read` — the read surface

`GET` how the current or last sweep is going and whether the bike may be serviced; `POST` start one (refused, not queued, if one is already running); `DELETE` ask a running one to stop, keeping what it has.

**⚠️ This endpoint causes traffic on the bike's bus**, and it is one of six that can:

| endpoint | what it puts on the bus |
| --- | --- |
| `POST /vcu-read` | a parameter sweep — up to 277 reads, each one request frame |
| `POST /vcu-probe` | one identifier, any bank, any target |
| `POST /vcu-write` | the only one that CHANGES anything — its own switch, `SERVICE_WRITE_ENABLED` |
| `POST /lifetime-read` | components 51 and 52's freeze frames, and it parks the OBD poller to do it |
| `POST /freeze-frame-read` | `0x18`, then `0x17` per listed component — ~30 exchanges, and it parks the poller for up to 12 s |
| `POST /keep-awake?action=start&minutes=90` | standard diagnostic sessions and tester-present on A9 and A8 for 30, 90 (default) or 180 minutes; [Keep awake](keep-awake.md) |

⚠️ The fifth landed with #226, which is the event the warning below was written in anticipation of. It is also the longest bus-touching action here and the only one whose length the BIKE decides, so it carries its own deadline rather than a fixed amount of work — [`docs/freeze-frame.md`](freeze-frame.md).

⚠️ **This list is the one place that count lives.** It used to be stated as "the only path from an HTTP request to a CAN frame" in this file, in `src/http/vcu-read.ts` and in `src/index.ts`, and it had been false in all three since `/vcu-probe` landed. A count repeated in four files rots; a pointer to one table does not. What stands between the two is `src/vcu/service-gate.ts`: a POST is refused unless the bike is PROVED stationary and out of drive, and a sweep already running is put out the moment that stops being true. The gate is on the wire so the page can say why the button is unavailable rather than leaving it to fail.

**⚠️ Still read-only.** A sweep can only ask `10 81`, `3E` and `22`: those three are the whole of `param-codec.ts`'s request union, and its encoder throws on anything else on the way out. There is no parameter on this endpoint that selects a service, an identifier or a value — POST takes no body at all — so there is nothing here for a widened union to leak through either.

⚠️ **The REQUEST is one frame; the REPLY need not be.** Since 2026-09-14 a read whose reply does not fit one frame is assembled rather than reported, which means the sweep can also emit a flow-control frame — `<target> 30 FF 00`, and only in answer to a First Frame. None of the 277 indices `params.ecf` describes produces one (their records are 1 or 2 bytes), so a clean sweep still sends nothing but reads. [`docs/vcu-parameters.md` §9](vcu-parameters.md#9-the-read-path-read-only-by-construction) has the measurement that forced it and why `write-session.ts`'s own `22` path was left alone.

**Why POST returns immediately.** A sweep is ~277 reads at a 300 ms reply window; on a bike whose link drops as routine it can take a minute or stall entirely. Holding the response open would freeze the phone's request, time out on garage wifi, and leave the dashboard unable to say what had been read so far. So POST starts it and returns, and GET is how the page follows along — which also means closing the page, or walking out of wifi range, does not stop the sweep. Riding away does, but that is the gate rather than the HTTP layer.

The gate lives in the runner rather than in the endpoint, so that the check a POST makes and the check the sweep makes before every frame are the same code reading the same signals. An endpoint that decided for itself would be a second opinion to keep in step. `409` (not `500`) for "the bike is moving" and "one is already running" — both are the endpoint working correctly. `403` (not `404`) for `SERVICE_MODE_ENABLED=0` — the endpoint exists and is answering, it is the action that is switched off, and the page says which switch. DELETE is always allowed, even switched off: stopping something is never the dangerous direction, and a sweep could still be running from before the flag was set.

`Cache-Control: no-store` on the response: a cached copy would freeze the progress count on screen while the sweep carried on — and, far worse, show a stale "safe to service" for a bike that has since been ridden off.

The export summary counts **exportable** rows rather than all of them: a snapshot of 277 rows in which the bike answered none would otherwise offer a download of a header line, described as 277 parameters.

### 7.2 Why starting a read needs a header

A bare `POST` with no body and no custom headers is a **CORS-simple** request: any page open in the phone's browser while it is on the bike's hotspot can fire one at this endpoint (`fetch(url, {method: "POST", mode: "no-cors"})`, or a plain cross-origin `<form method=post>`) without a preflight. It never sees the response — but here the side effect IS the point, and it is the only side effect in this repo that reaches the bus. The two-tap arming on the page guards against a thumb, not against that.

Requiring a header a simple request cannot set makes the browser send a preflight first; nothing answers OPTIONS, so the browser blocks the request and the sweep never starts. Same-origin fetches from our own page need no preflight, so the dashboard is unaffected. `curl` can still start a read, which is correct — anything with a shell on that network already has the bus.

The header's **value is not a secret**; being unsettable cross-origin is the whole property. The gate does not replace this and this does not replace the gate: one answers "did the owner ask for this", the other "can the motorcycle move". A parked bike is exactly when a drive-by request would succeed, so the cheap check still earns its keep. DELETE needs no such guard: a non-simple method already forces a preflight.

`/vcu-probe` carries the same requirement for the same reason, and a query string does not change that — `Content-Type` is what a simple request is judged on, and it sends none. It is a POST rather than a GET because GET must be safe: a browser, a prefetcher, a link preview or a `curl` of the URL bar must not be able to open a diagnostic session. And it is behind the same safety gate: a probe is one read, not 277, but "short" is not the property the gate is about — the rule is that nothing transmits while the motorcycle can move, and one frame breaks it exactly as well as a burst does.

`/vcu-probe` returns the raw bytes and BOTH the unsigned and the signed reading of them, always. Outside bank 1 nothing there knows a width or a sign, so naming one of them "the value" would be inventing the half of the answer that was not read off the bus.

### 7.3 `/vcu-write` — the write surface, and its confirmations

**⚠️ The second endpoint that causes bus traffic, and the FIRST that changes anything.** `/vcu-read` and `/vcu-probe` are read-only by construction — `param-codec.ts`'s request union has three members and nowhere to put a value — and that has not changed. This is a separate door with separate locks, closed by default.

**Why a different header VALUE from `/vcu-read`.** Neither value is a secret, but making them DIFFERENT means a caller that only knows about reads cannot reach a write by accident, including a script of the owner's own written before this endpoint existed. It costs one string and closes a whole class of "I pointed my read tool at the wrong URL".

**Why the irreversible actions want a `confirm` parameter as well.** The UI does the real confirming: it shows old → new and needs two taps (`public/views/vcu-write.js`). But the UI is not the only thing that can reach this endpoint — `curl` can, which is correct, and so can a script someone wrote in a hurry. So the two actions that cannot be undone, and the one whose whole point is that a human agreed to a specific time, additionally require the caller to say what it thinks it is doing:

```
set-service-point  confirm=set-service-point
clear-dtcs         confirm=clear-dtcs
sync-clock         confirm=<the UTC minute the caller displayed, ISO>
```

The clock one is not ceremony. It is the server-side half of "Is it \<date and time\>?": the caller has to echo back the minute it showed the owner, and the Pi refuses if that is no longer the minute it is in. A page left open since this morning therefore cannot sync this morning's time. A mismatch is not a formatting quibble — it means the time the owner agreed to has passed, or the Pi's clock moved between the page rendering and the button being pressed. Minute resolution, because a second-resolution echo could never match.

`GET` is deliberately NOT behind the header: reading what may be written, what the gate says and what was done last week is how the page explains why a button is unavailable, and none of it goes near the bike.

`400` (not `409`) when the request itself is wrong and re-sending it unchanged will always be wrong; `409` is for a busy bus or a bike that may not be serviced. **`200` even when the bike refused**, and even for a read-back mismatch: those are ANSWERS — the micro is there and declined, or it accepted and the cell did not take — and turning them into HTTP errors would collapse the distinction the codec works hardest to keep. `result.succeeded` is where the page reads the verdict from.

### 7.4 The `-0x50` sign bug

`parseNumber` accepts `0x1F` and `31` both, because a value copied out of a hex dump is the common case.

**⚠️ The `-` is moved to the FRONT of the digits and handed to `parseInt`, rather than stripped and re-applied as a multiplier.** The multiplier version applied the sign twice — `parseInt("-50", 16)` is already −80, and multiplying by −1 turned it back into **+80**. So `value=-0x50` parsed as 80: a negative that every allowlist entry would have refused with a reason instead became a positive, in-range value on its way to a calibration EEPROM. Caught in review, never shipped.

### 7.5 The read-only endpoints

- **`/vcu-params`** — serves the last snapshot from disk. "No snapshot on this Pi" is deliberately NOT an empty list: "nobody has read the parameters here" and "this bike has no parameters" are different claims, and only one of them is true. `tableType` is derived server-side because deciding whether a `TABLE_TYPE` reading is one this software carries means holding all 28 of Energica's parameter tables (`src/vcu/table-catalog.ts`), and the page has no way to import a TypeScript module at runtime. Re-implementing the comparison in `public/lib/params-page.js` would put a second copy of "which table are we" in a file that cannot be checked against the first. The snapshot's rows are served **re-named** from that same reading: a stored snapshot's names are a DERIVED view, and deriving them from the bike's own answer is what keeps a file written under one table from being read under another. `unreadable` is never silently rendered as "never read".
- **`/vcu-backup.csv`** — the last parameter snapshot as `vcu_backup.csv`, the file another owner's `energica_tool.py` writes and reads. Byte-compatible on purpose: the format is that tool's, not ours, so a set of values can be sent to someone with a different bike and opened in the tool they already have. ⚠️ **It never touches the bus** — downloading cannot make the bike answer anything. ⚠️ But **what the receiving tool can do with this file is a WRITE**: `energica_tool.py`'s "Restore backup…" reads exactly this shape and puts every row back into an ECU over `3B` WriteDataByLocalIdentifier. Nothing on this side can do that, but the file is one input to something that can, on someone else's bike, with different values. That is a reason the download is a deliberate act in service mode rather than a link on the riding screens, and a reason the filename says backup. `404` with the fix in it rather than an empty CSV, because a file containing only a header would look like a bike whose every parameter is missing and would be indistinguishable from a real export of a bike that answered nothing.
- **`/fault-infokeys`** — Energica's "what to look at for this fault" lists, so the Faults tab can say what a code means you should go and measure. An endpoint rather than a JS copy in `public/` for the reason `src/http/dtc-table.ts` gives: the dashboard has no build step and cannot import the TypeScript tables, and a hand-maintained duplicate of 944 references would drift silently in a direction nobody would notice. **Why the two halves are sent separately:** the obvious shape — every fault carrying its fields inline — repeats the same handful of field definitions 944 times and comes to roughly **80 kB**. Sending the 120-entry dictionary once and the shortlists as id arrays is about **16 kB**, and the join is one array lookup on the client. That matters here: this is served to a phone over a hotspot in a garage with no reception. It never touches the bus and it cannot: both tables are static data compiled into the process. Nothing on this endpoint tells you what the bike actually recorded.
- **`/waypoint`** — see §9.5.
- **`/dl`** — see §9.4.

---

## 8. GPS time: the 2060 incident and the clock gate

`src/gps/clock-gate.ts` decides; `src/gps/clock.ts` does the I/O; `src/gps/decode.ts` is the pure decoder. The gate is pure — every clock it reasons about is passed in — which is what lets `scripts/check-gps-clock.ts` replay real sequences out of `rides.db` through the very code the Pi runs.

### 8.1 The failure this exists to stop

Measured in `rides.db`, 2026-08-02 … 08-15. One corrupt frame used to cost five minutes of corrupt timestamps. `#decodeUtc` accepted any two-digit year from 24 to 99, so a frame whose year field read 60 decoded to 2060; `syncSystemClockFromGps` stepped the system clock 34 years forward; and `MIN_SECONDS_BETWEEN_STEPS` — there to stop the clock thrashing — then blocked the correction that would have undone it. **The guard against thrashing was also the guard against recovery.**

Four such frames are in the log. Two of them landed while the service could set the time, and each produced a burst of rows stamped 2060: **2 192 rows over 299.9 s** (exactly the 300 s cooldown) and **47 580 rows over 501.5 s**. **49 772 rows in total — 0.8 % of the database**, and enough to make a ride's own analysis wrong rather than merely ugly.

The regression would be silent. Nothing crashes, nothing logs an error, and the dashboard looks fine; you find out weeks later when a ride's own analysis is wrong.

### 8.2 Why there is no year ceiling

A hard window — "2024 to 2035", say — is a fix with an expiry date, and the bike will outlive it. Every rule in the gate is either a floor, which stays true forever, or a comparison against a clock that advances on its own:

- **`GPS_UTC_FLOOR_EPOCH_S`** (`decode.ts`) is a FLOOR. A satellite fix from before this bike had telemetry on it cannot be real, and that stays true in 2035 and in 2060. It only ever becomes more conservative as it ages, never wrong. What it actually catches is the GPS week-number rollover, which lands a receiver in 1980 or 1999, and a zeroed date field, which reads as 2000. All three are decades below it.
- **Corroboration** compares GPS readings with each other and with the MONOTONIC clock. It asserts nothing but "time advances at one second per second", which names no year and cannot expire. This is what actually rejects the 2060 frames.
- **The known-good anchor** is a satellite time we already accepted, projected forward by monotonic elapsed time. It advances by itself, every second the bike runs.

A frame claiming 2060 is rejected because no other frame agrees with it — not because 2060 is a year we decided to disbelieve.

**⚠️ The floor is set to the start of 2026, NOT to the day it was written**, and the difference matters. The decoder also runs over history: `scripts/decrypt-log.ts` rebuilds segments sealed weeks ago and `scripts/simulate.ts` replays old candumps, and a floor at "today" would silently drop `gps_epoch_s` out of every one of them. It has to sit below the oldest data the repo can be handed, which is April 2026 (the legacy coolant history in `public/lib/bounds.js`); the first ride in `rides.db` is 2026-08-02. `scripts/check-gps-clock.ts` replays 2026-08 sequences and fails if the floor is ever raised past them.

### 8.3 Why a minimum satellite count is not the discriminator

The obvious guard — demand more satellites before trusting a big step — does not work here, and the log says so plainly. `gps_satellites` at the four corrupt frames read **10, 9, and (no sample within 15 s) twice**, against a population where **41 % of all readings are BELOW 8**. Every threshold that would have rejected a corrupt frame would have rejected the majority of good ones with it. The corruption is a single mangled frame in an otherwise healthy stream, not a weak fix.

The floor of 4 satellites stays where it is, in `#decodeUtc` — a 3-satellite fix has no altitude solution and a poor time solution — but it is a sanity check on the receiver, not a defence against this. Corroboration is the defence.

Nor is an implausible satellite count a usable tell: the log has readings of 18, 28 and 30 satellites (7 rows), none of them at a corrupt-year frame. **The hub corrupts single frames across every sub-field independently; no one field predicts another.**

### 8.4 The gate's constants, and what each was measured against

| constant | value | why |
| --- | --- | --- |
| `DRIFT_THRESHOLD_SECONDS` | 60 | below a minute the step is not worth the disruption a jumping wall clock causes everything that stamps a row with it |
| `REQUIRED_CONSISTENT_READINGS` | 5 | 1.4–5 s of readings at the observed rate; set against a Pi that has just booted with a nonsense date, that is nothing |
| `CONSISTENCY_TOLERANCE_SECONDS` | 3 | see below |
| `READING_WINDOW_MAX_AGE_MS` | 30 000 | so corroboration cannot be assembled out of five readings taken minutes apart; ~6× the room a full window needs |
| `KNOWN_GOOD_MAX_AGE_MS` | 600 000 | see below |
| `READINGS_TO_DISPLACE_CONTESTED_ANCHOR` | 30 | see below |

**`CONSISTENCY_TOLERANCE_SECONDS`** — how far two readings may disagree about how much time passed between them. Measured over the **90 622** consecutive `gps_epoch_s` pairs in `rides.db` that have no clock step between them: the median disagreement is **0.101 s** and the 90th percentile **0.445 s**. The long tail is the two transports interleaving — CAN and BLE deliver the same fix a few milliseconds apart and their seconds field can differ by one, which shows up as a **2.1 s** disagreement. So the tolerance has to clear 2.1 s. 3 s clears it with room to spare and is still eight orders of magnitude below what a corrupt frame produces: the four in the log disagree with their neighbours by **1 057 967 999.9 s, 1 073 001 599.7 s, 1 058 745 599.5 s and 1 057 276 799.5 s**. There is no value between "transport jitter" and "34 years" to be careful about.

**⚠️ Read that margin carefully:** the percentiles are PER PAIR, but the rule is the worst of the whole window against its newest reading. One reading over the line kills the window, so with an observed worst pair of 2.1 s the real headroom is **0.9 s**, not the 2.5 s the median and p90 suggest. If the transports ever drift further apart this is the constant that gives, and it gives by refusing to sync at all — which is why `inconsistent-readings` is warned about rather than logged.

**`KNOWN_GOOD_MAX_AGE_MS`** — how long a known-good satellite time stays authoritative without being reconfirmed. This is the line between "we have never had a good time this session" and "we had one and something now disagrees with it", which need different rules — a cold boot SHOULD step by hours, an established session should not. It has to expire, or a session that once had a good time could never re-establish one and would be locked out of correcting itself forever. Ten minutes of GPS silence (a garage, a tunnel, a hub that stopped talking) is long enough that we would rather re-derive the time from scratch than keep projecting a stale anchor forward.

**⚠️ Deliberately NOT equal to `MIN_SECONDS_BETWEEN_STEPS`.** They were both 300 by accident, which meant the anchor's life and the anti-thrash cooldown expired in lockstep and the cooldown damped nothing at exactly the period the expiry can generate. Keeping this at least twice the cooldown means a flip always costs a full cooldown as well as a full anchor life.

**`READINGS_TO_DISPLACE_CONTESTED_ANCHOR`** — how many consecutive agreeing readings it takes to displace an anchor that expired while being CONTRADICTED, rather than while starved of readings. The two are not the same event and must not cost the same. An anchor that went stale because the hub stopped talking tells us nothing — cold-boot rules are right. An anchor that went stale because something spent ten minutes disagreeing with it is a fight between two sources, and letting whichever one happens to be present at the moment of expiry win by default makes the clock an oscillator: adopt A, refuse B for an anchor life, adopt B, refuse A for an anchor life, forever. So the contradicting time has to work harder, not less hard. 30 readings is **8–30 s** of unbroken agreement at the measured rates — nothing to a genuinely new correct time, and out of reach of the sporadic single-frame corruption that is the only kind this bike has ever produced.

### 8.5 `systemClockTrust()` — and why it has no staleness bound

The Pi has no RTC. On a boot with no network its clock starts wherever the filesystem left it. Rows are logged regardless — a timestamp that is merely wrong is still recoverable from `gps_epoch_s`, which is logged raw beside it — but a caller creating a _record whose whole point is when and where_ needs to know, and `src/http/waypoint.ts` refuses to save one unless this says `satellite-backed`.

**Deliberately not derived from the `gps_epoch_s` signal**, which would be the obvious way and is wrong: that signal is recorded RAW, refused frames included, so a single corrupt frame would make a perfectly good clock look 34 years out and refuse waypoints for as long as it sat in `liveState`. The gate's verdict is the corroborated view, and corroboration is the whole defence.

**⚠️ There is deliberately NO staleness bound here, and the first version had one** — `KNOWN_GOOD_MAX_AGE_MS`, which looked like the obvious constant to reuse. It is not, and reviewing #74 is where that came out. That bound is about an ANCHOR used to validate the next satellite reading, where expiry means "re-derive from scratch" and costs a few seconds. Here expiry would mean "refuse to record anything", and nothing re-derives it until a fresh reading turns up — which is a different thing entirely once you notice that `decode.ts` withholds `gps_epoch_s` below 4 satellites while still emitting `gps_lat`/`gps_lon` for any fix at all. A bike parked under a partial sky view with a 3-satellite fix has a fresh position, a clock that was stepped from satellite time an hour ago and is still right to the second, and no time frames at all — and would have been told its clock was unsynced, at exactly the moment (parked somewhere worth remembering) the feature exists for.

So what expires it is a CONTRADICTION, not silence. Once `date` has returned, the monotonic clock has been running ever since and nothing has disagreed, the wall clock is still satellite-backed however long the sky has been quiet. A reboot clears it by construction: this is process state, and the process is what has no RTC.

`GPS_TIME_SYNC=0` says something else owns the clock — NTP on a bench, or a replay on a laptop. Claiming to know better than the operator who set that would refuse every waypoint on a machine whose clock is fine, so it reports `satellite-backed`.

### 8.6 The position decoder's freshness rule

`src/gps/decode.ts` emits a fix only when **both coordinate sub-frames have arrived within THIS cycle**, not merely at some point in the past.

**⚠️ The have-flags used to latch for the life of the stream**, which made a fix out of whatever the decoder happened to be holding. A latitude sub-frame that stopped arriving was re-emitted as current indefinitely, paired with a fresh longitude — a position that was never anywhere. The `#fix` check cannot catch it, because `#fix` is set by the LONGITUDE sub-frame (`0x01`) and so stays healthy exactly while the latitude is the dead half.

`rides.db` has **84 consecutive-sample transitions implying over 250 km/h** at more than 3× the bike's own speedometer, including single-sample jumps of **21 km on latitude alone and 6 km on longitude alone**, each going straight back where it came from on the next sample. That is one axis current and one axis not.

Expressed in sub-frames rather than milliseconds on purpose: the hub sends `00`, `01` and `FE` in a strict 1:1:1 cycle (measured 2026-08-02: 72/72/72 in 40 s with a BLE session up, 58/58/58 in 30 s with none), so "since the last fix we emitted" IS the hub's own idea of one fix. A wall-clock window would be an arbitrary translation of that — and this decoder is pure, so it has no clock to read anyway.

Two more guards on the same line: the stream can carry the time sub-frame _before_ either coordinate sub-frame on a fresh connection (seen live over BLE), which would otherwise log a bogus 0; and, like the app, we suppress the null island it emits before it has a fix.

**`#decodeUtc` returns a value the gate will refuse rather than dropping it.** `gps_epoch_s` is logged raw against every row's own timestamp, so a frame that lies about the year stays visible in the database instead of vanishing. All four corrupt frames behind the 2060 bursts were found that way.

`FRAME_SIZE = 8` is declared in the decoder rather than in either transport because both need it — `ble/protocol.ts` re-slices the notify characteristic to it, since BlueZ does not preserve ATT notification boundaries.

---

### Clock

The Pi has no RTC. Without a network it boots with whatever date the filesystem left behind, so satellite UTC off the Connectivity Hub is the only real time source out on the road, and the service steps its own system clock to it (`date -u -s`).

Trusting a single frame to do that turned out to be expensive. A corrupted year byte reading 60 decoded as **2060**, the clock was stepped 34 years forward, and the five-minute anti-thrash cooldown then blocked the correction that would have undone it — so one bad frame cost five minutes of rows, not one row. Four such frames are in the history and two of them landed while the service could set the time: **49 772 rows in `rides.db` are stamped 2060** because of them.

What decides a step now (`src/gps/clock-gate.ts`, pure, replayed against the real frames by `scripts/check-gps-clock.ts`):

- **Five consecutive readings must agree**, each within 3 s of the others once carried forward by the **monotonic** clock. The corruption is always a single frame — the frames either side of all four are sane — so a lone bad one can never corroborate itself. Costs 1.4–5 s of a cold boot.
- **A floor, and no ceiling.** Nothing before 2026 is a real fix (that catches the GPS week-number rollover, which reads 1980 or 1999, and a zeroed date field, which reads 2000). There is deliberately **no upper bound on the calendar** — a "2024 to 2035" window would just be a fix with an expiry date. 2060 is refused because nothing agrees with it, not because 2060 is a year we disbelieve, and the check proves that by replaying every case ten years on and requiring identical verdicts.
- **Cold boot is not drift.** With no confirmed time yet, a step of many hours is expected and allowed — two real ones in the history are 20 h 46 m and 20 h 38 m. Once there _is_ a confirmed time, a candidate must also stay within 10 s of it carried forward, which is what refuses a 34-year jump mid-session. That anchor expires after 5 minutes without reconfirmation, so a session can always re-derive its time rather than being locked out.
- **The cooldown is recoverable.** It still holds off small corrections so we don't fight `systemd-timesyncd`, but a disagreement over an hour bypasses it — that is not thrashing, that is a broken clock, and waiting it out is what made one frame cost five minutes.
- **Refusing to sync is not allowed to be quiet.** Every non-step state is one the clock could in principle sit in forever, so the reason is logged on every change and repeated every 5 minutes while it persists — a window that keeps contradicting itself warns, rather than looking exactly like the two seconds of start-up that print the same line.

Satellite count deliberately is **not** part of this. It reads 9 and 10 at the corrupt frames, against a population where 41 % of all readings are below 8, so no threshold separates them; the floor of 4 in the decoder stays as a receiver sanity check. The wall clock is only one of the two clocks recorded anyway — `gps_epoch_s` is logged raw against every row's own timestamp, and every row now carries a write-order counter as well (see below), so both order and true time stay recoverable even from rows already stamped wrong.

## 9. The sealed ride log

### 9.1 Design

`src/storage/encrypted-log.ts`. Write-only: the Pi holds **only a public key**, so it can append history it can never read back. A stolen bike yields an SD card full of ciphertext — no route history, no home address, no key-fob ID. Decryption needs the private key, which lives on the laptop and nowhere else.

Hybrid encryption, because public-key crypto cannot encrypt bulk data directly: each segment gets a fresh ephemeral X25519 keypair, ECDH against the recipient public key, HKDF-SHA256 to an AES-256-GCM key. The ephemeral private key is discarded immediately, so each segment is independently sealed — compromising the Pi cannot retroactively decrypt anything already written.

Segments are self-framing and appended whole, so a power cut mid-write costs at most the current buffer and leaves every earlier segment readable. Each one also carries the unit/group/source of the signals it contains, so a segment stays interpretable on its own even if the registry is later renamed — this is the only copy of the data, so it must not depend on a matching checkout.

### 9.2 `seq`, `session`, and row ordering no clock can corrupt

`ts` had been doing two jobs — saying WHEN a row happened and saying what order the rows came in — and it is only good at the first. This process steps its own wall clock from GPS, so a step reorders every row around it: in the 2060 incident the bad rows were stamped 34 years AHEAD, which means sorting by `ts` scatters 49 772 rows to the end of the log and interleaves nothing correctly.

Repairing that by forcing timestamps to increase would be **worse, not better**. It recovers ordering by destroying time: every good row after a forward step would be dragged up to 2060 and pinned there, turning a five-minute wound into a permanent one. So the two jobs get two fields instead. `seq` counts rows and is never derived from a clock, so it orders correctly however badly the clock behaves — including retroactively, for rows already written with a wrong `ts`. Together with the raw `gps_epoch_s` logged alongside, a reader can reconstruct both order and true time.

`seq` is per process, starting at 0, which is why the segment header carries `session`: across a restart the counter restarts too, and the session id is what keeps two runs' sequences from being mistaken for one run's. The session id is deliberately **not a timestamp** — a boot with a nonsense clock is the normal case on this hardware, and two boots could otherwise claim the same identity.

### 9.3 The v2 body format, and why nothing needs migrating

Body is a JSON header line naming the signals in this segment, then one `[ts, key, value, seq]` array per line. gzip collapses the repeated keys to almost nothing, and the format stays trivially readable once decrypted — which matters for data that cannot be re-collected.

v1 lines were `[ts, key, value]` and the header was `{ v: 1, signals }`. The fourth element and the header's `session` were added 2026-08-16. Both are backward AND forward compatible by construction, so old and new segments can sit in the same directory and be read by either reader:

- a v1 reader destructures `const [ts, key, value] = parsed`, which ignores a fourth element outright — `scripts/decrypt-log.ts` has always done exactly that — and it never looked at `v` either;
- a v2 reader gets `undefined` for `seq` on a v1 line and stores NULL, which is the honest answer: those rows were written before anything counted them.

The version number is bumped anyway. Nothing reads it today, but a segment that says what shape it is costs one integer and this is the only copy of the data.

### 9.4 Files are not segments, and what `/dl` does and does not hide

**⚠️ `measureLog()` counts FILES, not segments.** It used to return the same number under the name `segments`, and the dashboard printed it as "N sealed segments". It is not that, and the gap is not small: a segment is sealed on a timer (every 30 s by default) and **appended** to `rides-<YYYY-MM-DD>.celog`, so one file is one calendar day's worth of segments — hundreds or thousands of them. `scripts/decrypt-log.ts` is what counts the real thing, by walking the framing inside each file.

That also explains how the caption managed to look broken without ever being stale: within a day the file count CANNOT change however long the bike runs, so it sat on one number while the log grew underneath it. The reported number was always the true file count — every entry is stat'd, nothing is capped or sliced — it was the noun that was wrong. The two consequences the owner saw: the number was smaller than the truth by three or four orders of magnitude, and it could not move until midnight, however long the bike rode. A count wired to a constant and a count wired to the calendar look identical from a garage.

Counting segments instead would mean walking every file's framing (a 56-byte header, then a skip of the length it declares) on each `/status` poll, for a number the download button has no use for. So the cheap answer stays, and the name now says which answer it is.

**`/dl` — the transfer, not the bytes.** Short path because it gets typed on a phone. No snapshot dance is needed (unlike the old `/db`, which had to work around SQLite's WAL to avoid serving a torn file): segments are immutable once appended, and each one is self-framing with its own magic header, so the files can simply be concatenated in order and fed straight to `scripts/decrypt-log.ts`.

The payload is ciphertext: without the laptop's private key it is noise, which is what makes serving it over garage wifi acceptable. **That is a property of the bytes, though, not of the transfer**, and the difference is worth keeping straight — the dashboard caption above this button used to blur the two and claimed the log was "safe over any network". `/dl` authenticates nobody, so anyone on the network can pull the whole log and keep the ciphertext against the day the key leaks; and segments can be dropped or truncated in flight by someone holding no key at all, because each is sealed on its own and nothing binds them into a sequence. docs/ride-log.md, "What this does and doesn't hide", has the full list.

### 9.5 `/waypoint`

`GET /waypoint` — stamp "I am here, now" into the ride log. Built for a Siri Shortcut: one "Get Contents of URL" action, GET so there is no body to configure, and a short plain-text reply that Siri reads back out loud — which is the only feedback you get with the phone in a pocket and gloves on.

It has two more callers now, both on the dashboard and both wanting the same judgement: the menu button, and a long press of the handlebar indicator-cancel switch (`public/lib/handlebar-gestures.js`). They ask for `Accept: application/json` and get the same outcome as a machine-readable `WaypointReply`, because a banner that has to decide whether to be green or red cannot do it by reading English. **Siri's contract is untouched:** no `Accept` header, or any other `Accept`, still gets exactly the plain-text line it always did.

Nothing new goes on the wire. A waypoint is recorded as three ordinary signals (`waypoint_seq`, `waypoint_lat`, `waypoint_lon`), so it travels the existing path: sealed into the encrypted log by `record()`, and pushed to any open dashboard by the WebSocket patch it already triggers. The log format is unchanged, and `scripts/decrypt-log.ts` needs no special case.

Position is copied into the waypoint's own signals rather than left implicit in whatever `gps_lat`/`gps_lon` happened to be logged nearby: those carry a ~3 m deadband, so at a standstill the last logged fix can be minutes old even though the live one is current.

### 9.6 `/status` and on-demand-only groups

`onDemandOnlyGroups()` leaves a group out of the liveness summary entirely when every one of its signals is written on request.

`waypoint` is the only one today and the case that forced this. Its three signals are written by `GET /waypoint` and nothing else, so with `FRESH_MS` at 10 s the group reads `[0, 3]` before you ever save a waypoint and `[0, 3]` again ten seconds after you do. Reporting that is not reporting a fault; it is reporting the resting state, and anything filtering `live === 0` — a Grafana alert, a script, §5 of `scripts/check-ride-log-status.ts` — would fire on it forever and learn nothing. **Silence that is not evidence should not be served as if it were.**

This is also the one thing `/status` stopped reporting, and worth saying plainly because the rest of the change runs the other way: `waypoint` used to appear once a waypoint had been saved this boot, since the map was built from what had arrived. Every other group went from sometimes-present to always-present.

**WHOLE-GROUP, not per-signal**, and that is a decision rather than an accident: a group mixing measured and on-demand signals still has something to say about its measured half, so it stays. `.some` here would delete a whole group's liveness the moment one signal in it were flagged. The registry has no mixed group today, so nothing in the real data tells the two apart — which is why this is exported and `scripts/check-ride-log-status.ts` §5b feeds it a mixed group of its own.

---

## 10. The dashboard WebSocket

`src/ws.ts`. Event-driven push: a full snapshot on connect, a delta the instant a displayed value changes (per-signal deadbands already rate-limit these), and a slow full-snapshot heartbeat purely for liveness when the bike is sitting still.

**The snapshot is the whole of the resynchronisation protocol, and there is no other.** A new connection is answered with one, and every 5 s heartbeat is another. So a client that misses patches — dropped here, or thrown away on its own side after a suspension — is completely correct again one heartbeat later, with nothing to replay and no per-client history for this server to keep.

`HEARTBEAT_MS = 5000` is named rather than inlined because the dashboard's silence watchdog is measured in these: `public/lib/connection.js` gives a socket twelve seconds of nothing before it declares it dead, which is only safe on a parked bike because a snapshot lands every five whether or not a single CAN value has moved.

### 10.1 The fast-forward, and `MAX_CLIENT_BACKLOG_BYTES`

A client that is not reading is not a client to keep writing to. iOS suspends the dashboard whenever the screen locks or another app comes forward, and it does not close the socket on the way — so without a cap the Pi queues every patch of however long the phone spends in a pocket, and delivers all of it at once when the page wakes. That is a fast-forward of old telemetry on the phone and an unbounded buffer here, on a Pi Zero that is also sealing the ride log. `public/lib/connection.js` now closes the socket before the page is suspended, which is the real fix; this cap is the half that does not depend on the client being well-behaved, and it also covers a phone that walks out of wifi range without ever sending a FIN.

**256 kB is about ten seconds of riding**: measured over this bike's own ride log (6.2 M readings), a patch is **152 bytes** and riding produces **19–27 kB/s** of them (p90–p99). It is also **six times the largest snapshot that could ever go out** (38 kB with every declared signal live, 20 kB of what this bike has actually produced), which is the floor that matters — a cap under one snapshot would cut a recovering client off from the very message that resynchronises it. `scripts/check-connection.ts` §7 keeps both ends of that.

Nothing is lost by dropping a patch, which is the property that makes this safe: the heartbeat re-sends the complete state every 5 s.

**⚠️ What this does NOT bound is a client that is slow rather than absent.** A phone whose downlink is merely slower than the patch rate keeps draining the queue, so its own 12 s silence watchdog never fires and it never reconnects — and what it drains is old telemetry that `store.js` applies as current. This cap holds that lag to roughly ten seconds instead of the whole ride, which is worth having, but **it is not a lag detector and the dashboard has none of its own**. Comparing `message.ts` deltas against the phone's own monotonic deltas would be one — same clock on each side of both subtractions, so it stays legal — and is the missing half of this.

### 10.2 Hanging up on a stuck client

Skipping a stuck client stops the queue growing but never lets go of the ~256 kB it is already holding, nor of its slot in `wss.clients`. The phone that rides out of wifi range sends no FIN, so nothing else notices until the kernel gives up on the TCP retransmits — on the order of **fifteen minutes** with the default `tcp_retries2`, once per out-of-range event, on a Pi Zero that is also sealing the ride log.

Two consecutive heartbeats rather than one reading, so a client that is briefly over the cap is not hung up on for a spike. **Be precise about what that does and does not say:** this samples two INSTANTS a heartbeat apart, not the interval between them. A client over the cap at both is terminated however much it drained in between.

That is the right call at the rates involved, which is why the coarse test is enough. A client over the cap is sent nothing more (`broadcastTo` skips it), so its buffer only drains; and the overshoot is at most one message, the largest of which is a full snapshot at ~38 kB. So anything draining faster than **~7.6 kB/s** — 38 kB across one 5 s heartbeat — is back under the cap before the second sample is taken. A client that cannot manage even that is moving at under half of what riding produces at its QUIETEST (19 kB/s, p90), so it is not recovering from a spike, it is falling behind for good.

`alreadyStuck` is a `WeakSet` so a client that closes on its own takes its entry with it. **Terminate rather than close**: `close()` is a handshake, and a peer that is not reading is not going to answer one. The byte count is taken BEFORE the terminate — `bufferedAmount` is the sum of the socket's write buffer and the sender's, and destroying the socket has already emptied the first half of that by the time the caller could read it.

`broadcastTo` is a module-level function rather than the loop it used to be inside `setupWs()`, so the rule about who gets skipped can be exercised against stand-in clients with no server, no port and no sockets.

### 10.3 `MAX_CLIENT_FRAME_BYTES` and the two `error` listeners

The receive-side mirror of the backlog cap, and it can be this small because **nothing reads client messages at all** — there is no `on("message")` handler anywhere in `ws.ts` or below it, so every byte a client sends is already ignored. What was not bounded is how many bytes `ws` would buffer up before ignoring them: **the default is 100 MB**, on a Pi Zero, reachable by anyone on the same wifi as the bike. 4 kB is generous room for whatever the first client→server message turns out to be, and four orders of magnitude off the default.

**⚠️ This limit and the connection `error` listener are one change, not two.** Rejecting a frame is how `ws` reports a protocol violation, and it reports it by emitting `error` on the connection — which Node turns into an uncaught exception, and therefore a dead service, if nothing is listening. Setting a cap without the listener hands anyone on the bike's wifi a way to kill the process with one 8 kB frame, taking ride-log sealing down with it. **Remove one and you must remove the other.** Measured on this repo before the listener existed, a single 8 kB frame ended the process with exit 1. The malformed-frame case needed no cap at all.

Logged rather than swallowed, and at `log` rather than `warn`: on a machine anyone on the wifi can reach, a malformed frame is a thing that happens, and the reason to record it is to know it happened at all.

**The server-level listener is the same hazard one layer out — but NOT for the reason it is tempting to assume.** With `options.server`, ws 8.20.0 forwards the http server's own `error` straight to that emitter: `addListeners(this._server, { …, error: this.emit.bind(this, "error"), … })`, `websocket-server.js:116-125`. So what arrives is not a failed handshake — handshake faults are answered with an HTTP response and never reach an emitter — it is whatever goes wrong with the listener itself. In practice, the bind failing.

Which makes the default answer the wrong one, and dangerously so: `index.ts` calls `setupWs()` BEFORE `server.listen()`, so `EADDRINUSE` lands there, and merely logging it leaves the process alive with nothing bound. systemd restarts a failed unit; it does not restart a running one that happens to serve nothing. The dashboard would be dead and everything that reports on it — the unit's state, the exit code — would say fine.

So: **not listening means not a service.** Rethrown rather than exited, because an uncaught exception prints the whole error and exits 1 — exactly what this did before the listener existed — while `process.exit()` would abandon whatever stdio is still queued, which on a journald pipe is the message saying why.

The disclosure this replaced was wrong, and wrong in the way that matters: it rested on a claim about `ws` that nobody had checked against `ws` — that the server-level `error` is reserved for a listener `ws` owns itself, so no external-server deployment could reach it. The way in was never a handshake, which is why looking for a handshake found nothing.

---

## 11. The check suite

### 11.1 Why there is no test framework

`npm test` runs `scripts/run-checks.ts`, which runs every self-check in the repo, in order, and exits non-zero if any of them does.

Added 2026-08-16. Until then `npm test` was still the npm placeholder (`echo "Error: no test specified" && exit 1`) while the checks had been passing for weeks and gating nothing: CI ran Prettier and tsc, so a change that broke the parameter table or a decoder went green.

The checks predate the runner and were written as scripts, because that is what this repo is: TypeScript run directly under `--experimental-strip-types`, no build step, no bundler, deployed by `git pull`. Jest or Vitest would add a transform pipeline and a dependency tree to a project whose whole shape is "the file on disk is the file that runs" — to gain assertion sugar over the dozen-line `expect()` each check already carries, and nothing else those checks need. So it is a runner, not a framework: the checks stay runnable by hand exactly as their own comments document them, and the runner only decides what runs and what a failure means.

**Each check gets its own process.** They are top-level scripts that do their work at import time and report failure with `process.exit(1)`. Imported into one process, the first failure would take the runner down with it and every later check would go unreported — the opposite of what a red build should tell you. Separate processes also keep their module state apart.

**No bike — and no waiting for one.** Nothing in the suite opens a CAN socket. `socketcan` is imported at runtime in exactly one place, `src/can/socket.ts`, which none of these reach; everywhere else it is `import type`, which type stripping removes before Node ever sees it. That is why the suite runs on macOS and on an Actions runner, neither of which has a `can0`. `CHECK_TIMEOUT_MS` (120 s) is the guard against that quietly changing: a check that did reach for hardware would mostly not fail — it would sit waiting on a bus that is not there — so a check that stops producing a verdict is counted as one that failed. The whole suite runs in about **95 s** of wall clock on a laptop and about **18 s** of CPU — measured 2026-09-19 at 97.2 s / 17.7 s, and 2026-09-15 at 92.6 s / 16.1 s before #286 — so it is mostly checks sitting still, waiting out kick-starts and staleness windows in real time. The slowest three are `check-fan-curve.ts` at 6.8 s, `check-fan-fun.ts` at 7.9 s and `check-fan-race.ts` at 4.8 s. ⚠️ The first and third grew there in #286, by 2.8 s and by a second: `check-fan-curve.ts` §10's closing ramp waits out a second real `KICK_START_MS` so that it can read the bridge rather than the bookkeeping, and `check-fan-race.ts` §7b builds a second wedged controller. Both are sleeps, not work — `KICK_START_MS` is a module constant no check can turn down, which is the one lever that would give the suite about five seconds back. ⚠️ This said "under ten seconds … on a tenth of a second of CPU" until #266, which is wrong by an order of magnitude on both — a reminder that a number in prose is only as good as the last time somebody measured it. The timeout is per check, not for the suite, and is still not a performance budget.

`SelfCheck.args` carries fixed flags a script needs to be a check at all — not argument forwarding, but part of the entry, so what runs is what the `covers` line claims and cannot drift with however the suite happens to be invoked. `generate-grafana-dtc.ts` is why it exists: with no flag it REWRITES the dashboard and exits 0, which under `npm test` would be a check that silently edits a tracked file and never fails. `--check` is what makes it report instead of act.

### 11.2 What is deliberately not in `npm test`

Only checks that pass or fail on their own, with no bike and no local-only files, belong there.

Bundle updater fixtures additionally require POSIX sh, jq and tar/zstd on the development machine; CI installs jq and zstd explicitly. They adapt systemctl/downloads and execute the shell state machine without touching host services. `check-updater-systemd.ts` runs separately, as root on a disposable Linux Actions runner, to test the actual start limiter, OnFailure and shared lock. See [bundle-updater.md](bundle-updater.md) for its limits.

⚠️ **And nothing in the suite reads prose.** `npm test`, `tsc` and `prettier --check` all passed, green, over a `docs/` edit that had destroyed a numbered list — stranding one fact mid-sentence and re-attaching another's conclusion to the wrong paragraph, in a section headed "do not delete this before reading it". Prettier reformats Markdown; it does not know what the text was supposed to say. So "gates green" is evidence about the code, and says nothing at all about a documentation change: check those by reading the rendered file, or by grepping for the structure you expect.

| script | why it is out |
| --- | --- |
| `setup-service.ts` | installs a systemd unit, and wants root to do it |
| `generate-log-key.ts` | writes the keypair once and refuses to overwrite it |
| `decrypt-log.ts` | needs the private key and `.celog` segments, neither in the repo |
| `import-ride-log.ts` | the same, and then some: it spawns that decrypt, spends ~20 minutes and tens of GB of heap on it, and finishes by **replacing the live `rides.db`**. What CI checks is the part that can be checked — `check-import-ride-log.ts` drives the orchestration with the two child processes injected, so every refusal and every file move runs in milliseconds against tiny real databases, and `check-route-track.ts` runs the materialiser it calls |
| `simulate.ts` | needs a candump capture — gitignored, and one bike's ride history — and serves a dashboard to look at rather than asserting anything, so there is no verdict to collect |
| `extract-vcu-tables.ts` | needs the manufacturer's parameter-definition assembly (~137 MB), absent from this repo and Actions runners. It is a GENERATOR anyway: it rewrites `src/vcu/table-catalog.data.ts`. What CI checks is the output, and it checks it hard — `check-vcu-params.ts` §1e rebuilds all 28 tables and compares each against the fingerprint the extractor took from Energica's own bundle, so a delta that has drifted from the `params.ecf` text underneath it fails the build without the exe being anywhere near it |
| `check-phone-width.ts` | **needs a browser.** It is the one check that opens a page, and `npm test`'s claim is that it runs anywhere with no bike and two devDependencies. It is not skipped, it is MOVED: `.github/workflows/test.yml` runs it as its own step, on a runner image that ships Chrome, so every PR is still gated on it. §11.8 |
| `headless-page.ts` | not a check — the CDP plumbing §11.8 is built on |
| `read-freeze-frame.ts` | **TALKS TO THE BIKE.** It is the live test for the multi-frame KWP transport and the only thing in the repo that opens a socket outside the service, so it must never be in the list — `CHECK_TIMEOUT_MS` exists precisely to catch a check that started waiting on a bus that is not there. Its own replayable half is `scripts/check-kwp-multiframe.ts` |

`scripts/can-capture/` is neither a check nor a fixture: it is the raw-capture unit and shell script that RUN ON THE PI, tracked here since 2026-09 so git is their revert path. `scripts/check-can-capture.ts` guards them; `install.ts` is the installer, split out when `setup-service.ts` passed 400 lines with a second responsibility; and `unit.ts` holds the unit text as a pure function so both of those can drive it — `setup-service.ts` installs a service the moment it is imported, so nothing can import _it_ from a check.

`captured-dtc-transfer.ts`, `captured-vcu-records.ts`, `freeze-frame-fixtures.ts`, `simulated-vcu-micro.ts` and `simulated-pwm-sysfs.ts` are fixtures and test doubles: data, a stand-in bus and a stand-in `/sys/class/pwm`, not checks. `simulated-pwm-log.ts` reads the last one's call log, and **`fan-io-fence.ts`** is what redirects `src/fan/`'s `fs/promises` and `child_process` at it — an allow-list whose deny arm throws, so a check that runs the real `openFanPwm()` cannot reach a real `/sys/class/pwm` and drive the bike's IBT-2 when a specifier stops matching. The replay scripts in `CHECKS` are what read them. `freeze-frame-fixtures.ts` is the one that is CONSTRUCTED rather than captured — what the check built on it proves is correspondingly narrower.

### 11.3 Provenance of the fixtures

**`scripts/captured-dtc-transfer.ts`** — a real 2026-08-04 candump, byte for byte, and that is why the checks built on it prove something about the bike.

**`scripts/captured-vcu-records.ts`** — two DIFFERENT kinds of evidence, kept apart on purpose:

- `CAPTURED_FRAMES` — whole CAN frames, quoted byte for byte as observed on the bus on 2026-08-08. **These are the only things that prove the FRAMING.**
- `LIVE_BANK1_READS` — parameter values read live on 2026-08-08 (§4 and §5). The notes recorded the identifier, the record bytes and the decoded value, but NOT the enclosing frame — so the frame is reconstructed around them in the check script. They prove the name table, the routing and the interpretation; **they do not independently prove the framing, and are not presented as if they did.**

**`scripts/captured-freeze-frames.ts`** — the 29 real `0x17` replies from `capture-20260808-182129`, byte for byte, PCI bytes included.

**`scripts/check-can-bringup.ts`** — **two kinds, kept apart.** `CAPTURED_PI_LINK` is real: `ip -details -json link show can0` on the bike's Pi, 2026-09-08, bus awake ~4 min after a cold boot, committed byte for byte from issue #160's gather. It is what proves the field names, and it carries the finding that mattered — the bus reads `ERROR-WARNING`, not `ERROR-ACTIVE`, so the version of that change which skipped only on `ERROR-ACTIVE` would have been a no-op on this bike. Everything built by `link()` is **synthetic**, written by hand from the iproute2 output format for the shapes the Pi did not produce (bus-off, listen-only, a malformed `ctrlmode`, an `ip` too old to render CAN details). The synthetic ones prove the decision is self-consistent — that every mismatch and every unparseable body bounces — and prove nothing about the wire. ⚠️ What neither kind settles is whether the **service** takes the right decision on a live bus; `docs/can-capture.md` §"What the first deploy settles" tracks that, and it is still open.

**`scripts/check-can-adapter-rebind.ts`** — **synthetic, one of them reconstructed.** Every `CanAdapterSnapshot` is written by hand. `FAILED_AT_BOOT` is reconstructed from the 2026-11-01 failure (dmesg, `lsusb -t` showing `Driver=[none]`, and a hand-written `bind` that then probed), not a snapshot the service captured; the others are the states the kernel source says the adapter passes through, quoted in `docs/can-adapter-probe.md`. They prove the decision is self-consistent, in particular that a probe still in flight waits even though `can0` and the `driver` link already exist. ⚠️ They prove nothing about the bike. The sysfs side was exercised on the Pi on 2026-11-01 against an unbind standing in for the failure (`docs/can-adapter-probe.md` §"The recovery on the hardware"), but the recovery has not yet run on a real failed boot.

**`scripts/check-ble-retry-policy.ts`** — **no fixture file; one measured constant.** `LONGEST_EPISODE_MS` is the real 11 h 42 min wedge of boot `2026-09-17T18:42:47` (18:53:36 → 09-18T06:36:02, 8 206 lines). ⚠️ An earlier version of this paragraph named a second one, the 35-57 s from the last good connect to the first storm line — that measurement is real, but the rate it was used to derive was wrong and is retracted in `docs/ble-adapter-wedge.md`; the cooldown rule now rests on the constant's own semantics and turns on no measurement at all. It is re-derivable from `cool-eva-route/data/pi-journals/journal-all-boots.short-iso.zst`; `docs/ble-adapter-wedge.md` carries the tables and the queries. The policy is pure and takes `nowMs`, so the whole episode replays in milliseconds — which is exactly why §9 of that check reads `src/ble/client.ts` as TEXT: a synthetic clock passes whether the caller hands it `monotonicNow()` or `Date.now()`, and this Pi steps its wall clock from GPS.

**`scripts/freeze-frame-fixtures.ts`** — **⚠️ constructed, not captured. The name of the file says so.** It now holds only the shapes the bike never sent, which is the one thing a capture cannot supply: a refusal, an answer naming the wrong component, a short Consecutive Frame mid-transfer.

The note that used to stand here said no `0x17` payload had ever been recorded, and that the 2026-08-08 capture "kept only the service bytes, not the data". **That was wrong, and the reason is worth keeping.** The search looked at `7C0`. `7C0` carries only requests — byte 0 is the addressed component, `A8` or `A9`, on all 26 662 of them. Replies come back on **`7E0`** with byte 0 = `F1`, the tester. Both directions of a KWP session are not on one CAN id here, and assuming they were hid 29 real payloads for long enough that a fixture was built in their place. §9.1 of the garage notes is still uncorrected; it is gitignored, so this paragraph is the correction of record.

Two of the invented frames also **disagree with the real ones**, which matters before trusting them for anything else: component 44 really answered 18 bytes with status `0x07`, not 17 with `0x05`, and component 4 answered `0x25`, not `0x2D`.

How they were built: payload per §5.1, then the fault's own infokey shortlist in order, each field big-endian at its datatype's width; framed as extended-addressed ISO-TP to the tester (`0xF1`), a First Frame carrying 5 payload bytes and Consecutive Frames carrying 6, zero-padded to a full 8-byte DLC. The two faults were chosen because this bike has met both: **P0A07**, the water-pump code, which the bike reports intermittently; and **P0514**, which mode 01 PID 02 named as the freeze-frame code on 2026-08-04 and which is in the 39 stored codes. The VALUES are invented, but not arbitrarily — each was picked to exercise a decoding path that would otherwise go unchecked: a zero-current open circuit, a negative int16 (`B_PACK_I` = −1.8 A), a negative int8 (`B_L_TEMP` = −1 °C), the ×0.1 scaling, and the `(X/2)-40` air-temperature encoding.

**`scripts/kwp-multiframe-fixtures.ts`** — this channel has almost no captured payloads. The 2026-08-08 passive capture counted **26 662 requests and kept only their SERVICE bytes**, so `0x17`, `0x18`, `0x36` and `0x37` have counts and outcomes behind them and no bytes. The fixtures are graded, and the grades differ sharply:

| grade | what it is |
| --- | --- |
| §A | **Reconstructed from two independent live records.** The strongest thing there, and the only multi-frame reply on this channel with any real bytes in it at all |
| §B | **Captured verbatim**, request side only — the `0x35` First Frame |
| §C | **Definition-based**, not sniffed — the `0x18` request |
| §D | **Constructed.** Everything else, including every `0x36` block. These prove the transport is self-consistent and rejects what it should. They prove nothing about the bike |

The malformed frames in §D are the ones worth having regardless of provenance: a transport that completes a transfer from a short Consecutive Frame produces a plausible wrong answer, and that is a property of OUR code, which these fixtures do exercise honestly.

§A in detail: **✅ the First Frame is quoted verbatim off the bike** — bus observations record A8 answering `22 2001` (bank 2, live data) with `F1 10 07 62 20 01 00 09`, marked "(multiframe) **no auth**", from this project's own live probing on 2026-08-08. **✅ The PAYLOAD is quoted verbatim off the bike too**, from a DIFFERENT session and a different tool: the A8 scan of 2026-07-26 records bank-2 record `0001` = `00093cb6` — one of four multi-byte records that a bug in `kwp_scan.py` had been silently dropping until it was fixed and re-run. **🔗 The two agree**, and that is what makes this a real fixture rather than a construction: the First Frame declares 7 payload bytes and carries five of them, `62 20 01 00 09`; the scan says the record is `00 09 3C B6`; the first two bytes of the record are exactly the last two bytes of the First Frame, and `62` + identifier `20 01` + a 4-byte record is exactly 7. So the Consecutive Frame carried `3C B6`, and there is only one frame it can have been: `F1 20 3C B6 00 00 00 00`. That single frame is the inferred part, inferred from two independent live records that had to agree and did. ⚠️ Its SEQUENCE NUMBER was inferred wrongly and read `F1 21` until 2026-08-20: these micros open a Consecutive Frame run at **0**, in 1229 of 1229 captured replies. The bytes were never in doubt; the PCI was, and nothing noticed because the reassembler was wrong the same way — see [`docs/vcu-parameters.md` §10](vcu-parameters.md#10-multi-frame-reads). **⚠️ What it does NOT establish: the zero padding.** Both DLC modes exist on this bus (the same write was observed both padded and not), and the length byte governs either way.

**`scripts/simulated-vcu-micro.ts`** — a stand-in for the VCU micros on a stand-in CAN channel, so the TRANSPORT half of reading parameters can be exercised on a laptop. It models the two behaviours that make this bus awkward, both observed on the bus: a micro answers NOTHING until `10 81` has been sent — not even a negative response, which is why a conventional sweep finds nothing here; and the session then expires after an idle timeout, silently, so the next read just vanishes rather than being refused. Since 2026-08-16 it also models the MULTI-FRAME half in both directions.

**⚠️ It is a test double, and the multi-frame half is a double of a GUESS.** The single-frame behaviours are modelled from things measured on the bike. The multi-frame ones are not, and cannot be: no multi-frame reply, no flow-control frame and no `0x36` payload has ever been captured on this channel. So passing against it proves the client is well-behaved against the framing this repo believes in — it does not prove the bike behaves that way.

**`scripts/check-gps-clock.ts`** — **PROVEN**: copied out of `rides.db` (269 MB, 6 200 564 rows, 2026-08-02 … 2026-08-15) on 2026-08-16, as `[row timestamp ms, gps_epoch_s]` pairs exactly as logged. The four corrupt sequences are the only four frames in the whole database whose decoded UTC is beyond year 2049; the two cold-boot sequences are real stale-clock starts. **INFERRED**: the raw 8-byte frames in the decoder section. `rides.db` stores decoded values, not bus bytes, and the one committed capture (the 2026-08-02 capture) was taken in a garage with no fix. So these are re-encoded from logged values through the documented bit layout: **they prove the decoder's arithmetic, not that the hub emitted those exact bytes.**

**`scripts/check-charge-mode.ts`** — the `0x102` payloads are REAL, copied byte for byte with their timestamps out of the candump captures, the same ones `check-button-decode.ts` asserts the button and contactor bits against. The `0x201` payloads are **CONSTRUCTED**, and it is worth being exact about how: byte 0 is an observed value in every case (the `01` is from a live candump taken beside the bike the day the bug was reported; the `02` and `10` are the states `CAN_MAP.md` records for an AC session and its tail), and bytes 1–7 are the error and warning words, which have read all-zero in every capture of this healthy pack. So the byte under test is measured and the rest is the quiet background it has always sat in. The charger frames `0x305` and `0x306` are not replayed at all, on purpose: the rule never reads their values, only whether they arrived, so a case sets their FRESHNESS directly rather than inventing charger bytes that would imply a precision this has no need of.

**`scripts/check-button-decode.ts`** — 25 frames are REAL, copied byte for byte with its timestamp out of the candump captures in `~/Documents/cool-eva-archive` (see `CAPTURES.md` there), plus **2 marked ⚠️ SYNTHETIC** since 2026-09-14. A hand-written frame only proves the decoder agrees with whoever wrote the fixture, so those 2 are used only where nothing real can do the job: four of byte 3's bits (`V_HORN_SW`, `V_IMD_DISABLE`, `V_WINTER_STORAGE`, `V_ABSOFF`) are 0 in all 15 006 856 archive frames, so no captured frame can pin their positions or stop two of them being swapped. Same treatment, and same reason, as `check-freeze-frame.ts`'s 2 constructed transfers below. The `0x400` button payloads in particular are the only ones ever recorded on this bike: across **1 099 357** frames of `0x400`, byte 2 held a non-zero value in **362** of them and took exactly two values — until 2026-08-19, when a session of deliberate presses finally produced a third (`0x01`, `btn_set_back`, 132 frames).

**`scripts/check-wifi-diag.ts`** — the wifi logging and the dump builder behind `docs/wifi.md`. Its fixtures are `nmcli -t` output captured off the Pi rather than invented, because both parsing traps are invisible until you see real output: `-t` escapes the separator **inside** a value, so a BSSID prints as `CC\:BA\:BD\:34\:31\:92` and `split(":")` reads six fields out of a three-field row — an SSID may contain a colon too, which a hotspot rename can produce at any time — and `GENERAL.STATE` is a number **and** a word (`100 (connected)`), so `Number()` of the whole value is `NaN`. The state fold is checked against libnm's own constants read out of `nm-dbus-interface.h`: `FAILED` (120) and `DEACTIVATING` (110) are DISCONNECTED and **not** UNAVAILABLE, because the radio worked throughout the 2026-09-19 silence and calling that "unavailable" names the wrong fault. Then the reading the feature turns on — the hotspot **is** in range and we are **not** on it — which neither half says alone. The dump half: a fixture **carrying** a real-looking PSK must come out with that string absent while the setting it sat on is still visible (a redaction test whose input has nothing to redact passes with the redactor deleted), and a failed, timed-out or truncated command must say so rather than looking complete. Then the rail that a dump is safe to take at any moment — every collected command is a read, no `connection up`, no forced rescan, never `--show-secrets`. Finally two contracts invisible from either side alone: each `wifi_*` key's bound resolved from its **registry entry** rather than spelled, so moving the group back to `diag` (where a blank-unit code is gated to `[0,1]` and `wifi_link_state = 3` draws as a dead sensor) turns it red; and the poll interval read off `src/http/status.ts`'s own exported `FRESH_MS`, since a `source: "poll"` signal slower than that window reads dark on a healthy Pi. **30 mutations, all red by exit code** — including the group move, the un-escape, the 120-fold, `Number()` on the whole state field, a pass-through redactor, dropped stderr, an unannounced truncation, `--show-secrets`, a forced rescan, the poll back to 30 s, and `bounds` dropped while the group stays `wifi` (which the bounds generator itself refuses, proving the fail-closed arm).

**`scripts/check-handlebar-gestures.ts`** — since 2026-09-08 this covers only the gesture that is still the phone's, the `btn_cruise_set` double click that changes tab. Its cases are real durations measured off this bike's own bus that must NOT be recognised:

- **140 ms** — the median handlebar press across 14 candump captures.
- **120–260 ms** — the MODE buttons and `btn_set_back`, confirmed 2026-08-19 by instructed presses, 8/8 each, as clean momentary 0→1→0 pulses.
- **1794 ms** — the identifying `btn_cruise_set` press (2026-08-04 18:04:45.055), held during the 93 and 94 km/h adjustments after ON/OFF had captured 92 km/h. Across the larger sample, 37/43 set replies follow ON/OFF arming and 6/43 follow SET; see [the acknowledgement evidence](can-0x121-cruise.md). A press this long must never pair with the one after it into a double click. ⚠️ It is no longer "the only one in the corpus": the whole archive has 78 presses of that button with a median of 1.198 s.

A "sample" there is one WebSocket message, carrying the SERVER's timestamp — not the phone's — so every `at` is the Pi's clock. That means a stalled link is representable, and is tested: a stall is simply a gap with no samples in it.

The names are a trap: `btn_cruise_enable` sits next to `btn_cruise_set` and both of the presses checked against the cruise-armed bit armed cruise control 0.53 s later. Binding a UI gesture to that bit would put a tab switch on a control that changes how the bike is moving — which is why the check also pins which button the gesture is bound to.

**`scripts/check-hold-gestures.ts`** — the two HOLD gestures, which moved to the Pi on 2026-09-08 (`docs/handlebar-gestures.md`). Its samples are not WebSocket messages but readings off the signal store, each carrying a monotonic age, and the three sequences that matter are planted rather than argued:

- **a press, then twenty minutes of silence, then the bus coming back with the button still down** — must fire nothing. An AC charge silences the bus for up to 23.7 minutes, so this is the shape of a real failure and not a hypothetical. Deleting the abandon-on-stale branch in `src/gestures/long-press.ts` turns it red.
- **a press released at 300 ms** — must fire nothing.
- **a 1.3 s hold** — must fire exactly once, and while the button is still down rather than on the release. Firing at the threshold is what lets a thumb come off the cancel switch before the bike's own hazard lights come on at or before 2.011 s.

Its thresholds are checked against the whole 268-file archive rather than the 14-capture corpus above: **290 ms** is the longest MODE ENTER press in that capture archive, over 160 presses, and the 1200 ms fan hold clears it by 4.1× (⚠️ the **ride log** is a second corpus and does not agree — four ENTER presses at or past 1200 ms, the longest 4 260 ms; `docs/handlebar-gestures.md` §"Long ENTER presses in the ride log"); **330 ms** is the longest `btn_indicator_cancel` press outside one afternoon's experiment, over 770 of 779, and the **500 ms** waypoint hold clears it by **1.5×**. The full per-button table, the nine presses inside that one minute, the 500-607 ms band the beat actually produces, and the method's failure mode are in `docs/handlebar-gestures.md`.

**`scripts/check-fan-banner.ts`** — the banner that hold raises, which is a different question from whether the hold fired. The fan's mode and its duty are published by two different files and the banner is worded from **both**, so they are a pair that can tear: #199 said _"Fan: manual 68 %"_ over a fan at 100 %. The mechanism, the eleven measured instances and the invariant are `docs/fan-control.md` §"The two fan signals must reach the phone duty-first".

⚠️ **It replays the real patch sequence and does not sample.** `onChange()` is subscribed the way `src/ws.ts` subscribes, and each batch goes through `public/lib/store.js`'s own `apply()` and `public/lib/announce.js`'s own `foldFanAnnouncement()` — because sampling `latestValue()` after a settle is precisely what cannot see this bug: both signals are correct a few milliseconds later, and it is the arrival **order** that lies. Three properties, each pinned by its own mutation: the publish order in `src/fan/auto.ts`, the mid-kick publish in `src/fan/control.ts` (which no re-ordering fixes), and the guard that stops the deferred publish stamping MANUAL over a decision the curve made during the command.

#### 11.3.1 What the 29 captured replies settled

Numbered inside 11.3 rather than taking 11.4, because ten comments across seven files already point at "§11.4" meaning the section below, and renumbering them to make room for this one would have broken all ten silently.

The reply layout, confirmed on all 29: `57 <recordCount> <DTC-hi> <DTC-lo> <status>`, then the fault's infokey fields in payload order, then **one trailing byte**.

⚠️ **The lengths alone do NOT settle the header split.** `5 + fields + 1` and `6 + fields` are the same number, 29 times out of 29 — the arithmetic cannot tell a 5-byte header with a trailer from a 6-byte header without one. What the lengths confirm is the shortlists' total widths. The split is settled by decoding, below.

**The header is 5 bytes, and 16 of the 29 replies rule out an alternative.** Apply physical bounds to every decoded field at once — SOC and SOH within 0–100, pack voltage under 400, cell millivolts at or under 4500, temperatures within −40…80 — plus the cross-field orderings `MIN_CELL ≤ AVG_CELL ≤ MAX_CELL` and `L_TEMP ≤ H_TEMP`:

| header | replies containing an impossible value | violations |
| ------ | -------------------------------------- | ---------- |
| 4      | 11 of 29                               | 27         |
| **5**  | **0 of 29**                            | **0**      |
| 6      | 14 of 29                               | 31         |

The single sharpest reply is component 44, `P0A07`: `ai_WaterPumpCurrent_In` reads **0 mA** against a 400 mA open-circuit threshold — the pump is wired to the heated-grip output, so its driver sits open — and the three IGBT legs read an identical **34.9 °C**. Three legs of one inverter sampled in one instant must agree. Note this is doing real work only because it is a _three_-way test: at headers 3, 4 and 6, two of the three still agree by chance. Corroborating: component 46 (`P1044`, cell overvoltage) reads SOC 100 % with a 4201 mV maximum cell; component 7 (`P1004`, cell undervoltage) reads SOC 12 %, −88.3 A, minimum cell 3259 mV; components 36, 37 and 48 read `P_V12` at 12720, 12720 and 12736 mV. Those are self-consistent stories rather than coincidences.

**A second, independent witness to the count.** 596 ms before the first `0x17`, the tool sent `18 02 FF FF` (ReadDTCByStatus) and got back an 89-byte `0x58`: a count byte of `0x1D` = **29**, then 29 three-byte records whose `(component, status)` pairs are identical, and in the same order, to the 29 freeze-frame replies. The count and the status bytes are each confirmed down a second path.

**How far the shortlists are actually confirmed.** Every reply's length equals the header plus that fault's own infokey widths plus one, for components 3 to 62 and field payloads from 0 to 20 bytes, and 20 is reached by component 51 — so `MAX_FREEZE_FRAME_FIELD_BYTES = 20` is met exactly rather than exceeded. But **"29 of 29" is not 29 independent confirmations of the 944-reference table**, and the earlier wording here overstated it. The 29 replies touch **191 of 944 references (20 %)**, **65 of 120 infokeys**, and only **23 distinct shortlists** — five shortlists are shared by two or three captured faults ((41,0)+(42,0); (3,0)+(4,2); (5,0)+(6,0); (7,0)+(22,0)+(46,0); (39,0)+(40,0)), so those do not independently confirm each other. The length test distinguishes only **12 distinct total widths**, and length-consistency cannot detect two same-width fields being transposed. The cross-field orderings above do confirm ordering for the battery faults; nothing confirms it for the rest.

**The trailing byte is not decoded.** It is not a checksum, and this was tested exhaustively rather than casually: the entire CRC-8 space (256 polynomials × 256 inits × 256 xorouts × 4 reflection combinations × 7 byte ranges), nine accumulator variants (sum mod 256, sum mod 255, end-around carry, one's and two's complement, XOR, XOR complement, LRC, byte count) and 18 named CRC-8 presets. **Nothing beats a degenerate 6 of 29** — polynomial 0 with xorout `FF`, which only reproduces the six `0xFF` values and would match any data containing six `0xFF`s.

✅ **SETTLED 2026-09-08: it is a per-record counter that advances once per cycle, and the payload beside it stays frozen.** The first live freeze-frame read off this bike, four weeks after the codes were cleared, refuted the sentinel reading; a second read the same afternoon, across a VCU reset and a key cycle, established what the counter actually counts. ⚠️ This section first said "saturating **occurrence** counter", which the second read does not support — see below.

| component  | before the clear (2026-08-08) | after it (2026-09-08) |
| ---------- | ----------------------------- | --------------------- |
| 44 `P0A07` | `FF`                          | **`08`**              |
| 51 `P1050` | `FF`                          | **`05`**              |
| 52 `P1051` | `FF`                          | **`05`**              |
| 60 `P1052` | `FF`                          | **`05`**              |
| 53 `P0601` | `07`                          | **`01`**              |

The codes were cleared at **2026-08-08 19:04:28.391939** by the factory tool's `14 FF FF` (recorded above as the thing that compromised the naive re-read test). A **counter** predicts exactly this: saturated at 255 before, reset to zero by the clear, and recounted to single digits in the weeks since. A **sentinel** predicts `FF` stays `FF` — "not applicable" does not become 5 because a technician cleared some codes. The `FF`s moved. The sentinel reading is refuted.

⚠️ **This paragraph used to date the clear `2026-08-09 14:42:32`, and that was wrong twice over.** The archive holds exactly **one** `7C0 … 14 FF FF` request in every capture on disk, and it is on **2026-08-08**. There are zero on 2026-08-09 — the 27 hits a naive `grep '14 FF FF'` finds that day are payload bytes inside broadcast frames — **24 in GPS `0x410`, 2 in `0x027`, 1 in `0x600`** — and not one is a request on `0x7C0`, which is presumably how the wrong date was arrived at. Worse, `2026-08-09 14:42:32` is a **real timestamp for a different event**: it is when a charge-manager fault cleared during the aborted DC attempt (`docs/charge-manager.md`). Two unrelated "clears" a day apart had been conflated.

⚠️ **And "all four `FF`s moved" undercounts.** Six components read `FF` historically — **36, 44, 51, 52, 54, 60**, and this same section says "six `0xFF`s" two paragraphs down. Four of them moved to small counts. The other two, **36 and 54, have no stored record at all today**: `0x17` returns `57 00` (recordCount 0) for both, because `0x18` now lists exactly five components — 44, 51, 52, 53, 60. `57 00` is the ordinary "no stored code for this component" answer, not a third outcome. (It is worth stating that these five are the KWP per-component list and are _not_ the same thing as the 41 codes in the OBD mode-03 list; conflating the two is what made 36 and 54 look readable.)

⚠️ Note this closes the question **despite** the compromised test, not by escaping it. The earlier worry was that a clear would reset a counter and make unchanged-or-low values consistent with both readings. What rescued it is that the sentinel reading predicts _no change at all_ — so the clear, which looked like it destroyed the experiment, is the very thing that separated the two hypotheses.

The historical values (1, 2, 3, 5…61, 118, and six `0xFF`s) now read as counts on a bike whose codes had not been cleared in a long time, with the most persistent faults saturated.

⚠️ Do NOT reason from "components seen once read `01`". Nothing in the capture measures how many times a component was seen; that sentence is the counter hypothesis restated as if it corroborated itself, and it stood here until a review caught it. The `0x58` list carries no per-DTC counter — exactly three bytes per record — so there is no second source.

#### ✅ The second read, 2026-09-08 15:50 — what the counter counts

The components were re-read the same afternoon, after a VCU reset (`ECUReset 11 02`, 15:19:31) and a key-off/key-on (15:31 / 15:47). **Every one of the five advanced by exactly +1:**

| component  | 13:18 | 15:50 | Δ   |
| ---------- | ----- | ----- | --- |
| 44 `P0A07` | `08`  | `09`  | +1  |
| 51 `P1050` | `05`  | `06`  | +1  |
| 52 `P1051` | `05`  | `06`  | +1  |
| 53 `P0601` | `01`  | `02`  | +1  |
| 60 `P1052` | `05`  | `06`  | +1  |

✅ **The rest of the record did not move at all.** Two replies are byte-identical apart from the last byte:

```
component 60   57 01 00 3C 05 05   ->   57 01 00 3C 05 06
component 53   57 01 00 35 45 10 00 00 00 01   ->   ...02
```

That is the strongest form of the refutation the section already claimed: the frozen payload — substate, temperatures, currents — is genuinely frozen, and the trailing byte advances underneath it **without the record being re-stored**. Whatever it counts happens outside the fault event.

❌ **This is what rules out "occurrence counter", the reading this section previously settled on.** Five components with five different absolute values (9, 6, 6, 6, 2) and five different faults do not increment in lockstep because each independently occurred once more. The increment is **per cycle, at most once per cycle** — a fault that fires fifty times in one ride still moves it by one.

🟡 **Nor is it a standard OBD aging counter**, and this bike is unusually well placed to say so. An aging counter counts _fault-free_ cycles and resets when the fault recurs. `P0A07` on component 44 is **permanently present** on this bike — the coolant pump is wired to the heated-grip output, so the VCU's pump driver sits open-circuit, and the freeze frame reads `ai_WaterPumpCurrent_In = 0 mA` against a 400 mA threshold. A healing counter would be pinned at 0 forever; this one climbs. So it counts cycles **since the record was stored**, not cycles since the fault was last seen.

⚠️ **One thing this test could not separate, recorded rather than glossed.** The interval contained _both_ a VCU reset and a key-off/key-on, and the counters moved **+1, not +2**. Either an `ECUReset` does not count as a cycle, or the two collapsed into one. A reset with no key cycle around it would separate them, and until someone runs that, "cycle" here means "at least one of those two things happened", not specifically "key cycle". The saturation claim also still rests on the historical `FF`s rather than on anything watched saturating.

⚠️ **The obvious test is compromised by this same capture.** "Read them again and see whether the counters moved" looks decisive but is not: at `19:04:28.392`, 25 s after the last freeze-frame read, the factory tool sent `14 FF FF` (ClearDiagnosticInformation) to the A8 and got `54 FF FF` back. The codes were cleared in this session. Unchanged or low values on a re-read are therefore consistent with the counter reading _and_ with its negation, since a clear would plausibly reset a counter too. A test that does discriminate has to span a clear it knows about, or find a component whose fault recurs on a known schedule.

`headerBytesThatFit` returns `[]` on all 29 real replies, because no candidate header length explains a payload one byte longer than header-plus-fields. That empty array is the correct answer and not an error. It also means the field can no longer do the job its docstring assigns it — it was written as the tie-breaker for the header split, and on real data it breaks no ties. It is kept because an empty result is itself the signal that the length is not header-plus-fields.

### 11.4 The bugs the checks were written for

**`check-ride-log-status.ts` — the caption.** It read "10 sealed segments · encrypted, safe over any network", and it read that for weeks — reported as "it always says 10". Ten was in fact the honest count of `.celog` FILES in `RIDE_LOG_DIR`, stat'd one by one, nothing hardcoded and nothing capped. It was the noun that was wrong (see §9.4). So the check pins both halves — that the count is computed from the directory and scales past any plausible cap (§1), and that a file is genuinely not a segment, so nothing may relabel one as the other again (§2 and §3).

"Safe over any network" was doing the same thing in words: broader than what the code provides. What the code provides is confidentiality, and it really does — the Pi holds only the recipient's public key, and §4 proves a segment opens with the matching private key and refuses any other. What it does not provide is **authenticity**: that public key is not a secret, and anyone holding it can seal a segment that decrypts and passes its GCM tag exactly like a real one. `/dl` is unauthenticated and nothing is signed.

**And the liveness summary.** §5 is here for a defect of the same family, found while deleting the readout that displayed it: `summariseGroups()` was built from the keys that had ARRIVED, so a source which had never spoken was missing from the payload rather than reading zero. Anything looking for a dead source by filtering `live === 0` therefore found nothing to report on a completely dead bus. It was visible in the wild and nobody noticed: a screenshot of the old sixteen-tile grid showed sixteen groups against a registry that declares seventeen. The missing one was `waypoint`, absent because no waypoint had been saved. **Both bugs are a true number that answers a different question from the one being asked of it.**

That check runs against a keypair generated and thrown away, in a temp directory, through the real `src/storage/encrypted-log.ts` and the real `src/http/status.ts`. The repo's own private key is never read and never needed. It restates the log's framing constants rather than importing them: those constants are not exported, and a check that borrowed the producer's own idea of the format could not notice the producer changing it. `scripts/decrypt-log.ts` keeps its own copy for the same reason. `FIXTURE_FILE_COUNT = 13` is deliberately more than ten — ten is the number the owner kept seeing, and the first guesses at why were a hardcoded literal, a `LIMIT 10` and a fixed-size preview array; none was the answer, but any of them a later change could introduce for real. Thirteen fails all three, and the byte total fails them again independently: the first ten files hold 55 bytes, all thirteen hold 91, so a truncated count cannot produce a matching size.

§5a's `MUST_BE_SUMMARISED` list is **named, not re-derived**. Computing `onDemandOnly` with the same expression the implementation uses makes the two agree by construction, so the check would bless whatever the implementation decided — including deleting liveness for the sensors this project exists for. Marking both coolant probes `onDemand` passed a version of this check that shared the formula.

#### The caption gate, and the two versions of it that were wrong

The caption was removed outright on 2026-08-19 for screen space, which is the event that narrowed §3: there is no count to label any more, and the old "must read `log.files`" assertion was firing on a deliberate deletion rather than on a bug. That assertion is **gone rather than gated**, because gating it made it unfirable — it was `showsACount && !includes("log.files")`, and `showsACount` was true only when `log.files` was present, so the two halves contradict. The `log.segments` arm could not save it either: `StatusPayload.log` is `{ files; bytes; enabled }` and `public/**/*.js` is checkJs'd against it, so tsc rejects that spelling before the script ever runs. Nothing was lost by deleting it; it was already dead.

What survives is the half tsc cannot check: the English. This is the **third attempt** at that gate, and the first two were both wrong in opposite directions — worth recording, because the shape recurs.

1. `showsACount && !includes("log.files")` — contradictory halves, **could never fire**.
2. `/\$\{/ && /\blog\b/` — the "any number reaches the rider" version. It **can never NOT fire**: the button's own `${bytes(current.log.bytes)}` gives the interpolation and the words "Download ride log" give the `log`. A caption with no count at all still tripped it.

So it is back to the file count's actual spelling. That is narrow, and the narrowness is the honest part: it catches the bug that was REPORTED and does not pretend to catch a caption that reads the count through a destructure (`const { files } = current.log;` walks past it). A guard that fires on everything is worth less than one that fires on the real case and says what it misses.

The canary in front of it is load-bearing for the same reason. Every other assertion in §3 fires on the PRESENCE of something wrong, so an over-eager `withoutComments()` that returned `""` would make them all pass and the section would go **quiet instead of red** — and `withoutComments()`'s own docstring promises the opposite. That promise used to rest on the `log.files` assertion firing on absence; removing the caption removed the canary with it, silently. So §3 now asserts the stripper left real code behind, against something structural rather than anything to do with the caption: `DownloadButton` exists to start the download, and if the `/dl` line is gone the input was not that function.

**`check-can-decoders.ts` — the RX filter.** `STREAM_IDS` sets the kernel's `CAN_RAW` filters (`src/index.ts`). An ID missing from it never reaches `decodeFrame`, so the decoder is dead and NOTHING SAYS SO: no error, no warning, no failing test — the signal is simply absent, which is indistinguishable from a bike that never sent it. That has already cost real time on this project once, on `0x400`. So the check runs the other way round, from the decoders to the filter: probe `decodeFrame` across the whole 11-bit ID space and fail if any ID that answers is missing from `STREAM_IDS`. It is deliberately one-directional — an ID in `STREAM_IDS` with no decoder is fine and there are several (`0x410`'s non-GPS sub-frames, frames only present while charging).

**⚠️ The emitted-key check used to be circular**, and the circle closed the moment decoders started gating on frame invariants. It enumerated the emitted keys by feeding `PROBE_PAYLOADS` to the ids that answered `PROBE_PAYLOADS`. `0x625` wants b1 = `0x01`, `0x615` wants b1 = `0x01` with a zero tail, `0x610` wants b4-6 = `F1 05 01` and `0x121` wants opcode `0x18` — none of the four probe payloads is any of those shapes, so all four ids answer nothing, drop out of `answeringIds`, and their nine keys quietly stop being checked. Nothing failed, because the entries exist; **the PROTECTION was gone**, while the script went on printing "every emitted key is declared". Worth saying how it got in: the fix for a real decoder bug disabled the check that guards the same decoder. So the emitted set is now the UNION of what the probes produce and what the replay cases produce, and the check runs after both. A fifth probe payload shaped like a real `0x625` would have patched the symptom and left the next differently-gated frame to rediscover the hole.

**`check-vcu-params.ts` §1e** is the one that keeps this repo honest about OTHER PEOPLE'S BIKES: it rebuilds all 28 of Energica's parameter tables from `src/vcu/table-catalog.data.ts` and compares each against a fingerprint `scripts/extract-vcu-tables.ts` took from Energica's own bundle — which is what stands in for the exe itself, since a 137 MB proprietary installer is not in this repo and is not on a CI runner. The checked-in fixtures are enough on their own; `--dump` additionally replays a full `kwp_scan.py` dump of the A9 if you have one, and that is where the strongest evidence for the whole mapping lives: **233 records against 233 table entries, every length predicted, every magic number in place.**

**`check-irreversible-actions.ts` — the fold's promise.** Collapsed, the menu sheet's red fold shows a count and three short names, and that line is what a rider standing at a bike reads to decide whether to open the drawer at all. Behind it are `31 FC` (which stamps a service point on the bike's own clock and odometer, with no unset), OBD Mode 04 (which takes the freeze frame with the codes) and a clock write that cannot be read back. A drawer that names the wrong three, or says three and holds four, is worse than one that names nothing.

Both halves used to be able to drift. The count was derived, but the names were a second hand-written array kept alongside, and the guard between them compared their LENGTHS — so reordering the list or swapping one action for another left the label wrong and the guard green. And it reported by `console.warn`, on a page whose entire deployment target is a phone clamped to a handlebar, where nobody has a console open, ever. The names are now read off the list itself.

The real invariant spans two files that cannot see each other: `src/http/vcu-write.ts` decides which actions are dangerous enough to demand `confirm=`, and `public/views/vcu-write.js` decides which ones a thumb has to open a drawer to reach. A fourth confirm-gated action added to the Pi and not put behind the fold is a destructive control sitting in the open list with the read-only ones, and nothing else in the repo would notice.

**⚠️ §3's vocabulary is read off the `case` labels of `parseWriteRequest`'s own switch, by parsing the source.** The first version read it out of the ENGLISH SENTENCE in that switch's `default:` arm instead, and that was worse than having no check at all, because it **inverted**: a new confirm-gated `case` whose author did not also edit that sentence was invisible, so the check went GREEN when the action was left in the open list — the exact state §3 exists to prevent — and RED when it was correctly put behind the fold, complaining that the fold held something "merely scary". A check that is green when you are wrong and red when you are right does not fail safe; it actively misleads. The `case` labels cannot drift from the dispatch because they ARE the dispatch. §4 calls `confirmationFor`, the single site the page builds `confirm=` from, rather than listing what it is expected to produce — a list there would be the same parallel array the check exists to abolish, and it would stay green while `31 FC` and Mode 04 were refused on every press.

**`check-charge-mode.ts` — "DC charging" in a garage.** The charging screen showed "DC charging" on a bike parked with nothing plugged into it, directly above a card correctly reporting that the pack was DELIVERING 0.1 kW. Every decoder involved was right: `0x201` byte 0 read `01`, the bits came out as Discharge, and the delivery card read them correctly. What was wrong was one line of the view, which asked only "are the AC charger's frames arriving?" and called everything else DC — never asking whether a charge was happening at all. So the check sits one level above the frame decoders: real bytes in, and the answer the SCREEN acts on out. It is the join that had nothing testing it.

Across ~24 M frames `0x201` byte 0 takes exactly three values, and each has caught somebody:

- `0x01` **Not charging** — parked at −0.2 A and riding at −166 A alike. Two independent reverse engineers labelled it "IDLE", which makes a discharging pack look idle.
- `0x02` **AC charging.** Solid.
- `0x10` **The BMS is not charge-managing.** It covers a whole DC session — the current bypasses the BMS charge path — but ALSO the last ~2 s of every AC session, at −0.1 A. Reading it as "DC" is therefore wrong, which is why the DC arm rests on the contactor monitor instead.

**`check-connection.ts` — the fast-forward, and nine other claims.** `public/lib/connection.js` is the policy — when a socket should exist and what to do when it should not — and it takes every effect it has on the world as a parameter, so the whole of it can be driven against a stand-in socket, a fake clock and a fake `document.hidden`: no jsdom, no headless browser, no dependency, no bike. §9 and §10 are the exceptions and bind ephemeral loopback ports, because "a client cannot kill the service" and "a service that cannot bind does not pretend to be up" are the two claims a stand-in cannot make.

- **The fast-forward.** The bike's phone is handlebar-mounted, so it spends much of a ride locked or behind another app, and iOS suspends the page for all of it. What was observed is that the socket survives that, the Pi keeps sending, and the backlog is delivered in a burst when the page wakes: about thirty seconds of the last few minutes replayed at speed, on tiles that look exactly like live telemetry. The fix is that there must be NO socket while the page is hidden — §1 is that rule and §2 is the anti-replay guard that goes with it, because closing a socket does not guarantee the frames already in flight are never delivered.
- **Recovery must not depend on a close event.** §3 drives the silence watchdog with a stand-in socket that NEVER fires `close` — that is the point of it. A socket can stop carrying data without closing (a hotspot dropping out mid-ride; iOS Safari is documented as reaching the same state with `readyState` still reading OPEN), and a reconnect path that only runs from `onclose` would sit there for ever. §3 also covers the handshake that never completes at all.
- **Nor on a visibility event.** §4 takes both directions of `visibilitychange` away and requires the fix to engage anyway. The hidden direction is the one that matters: a socket left open behind a page nobody is reading is not silent, so no watchdog can find it — it is busy filling up with the backlog, and the header goes on saying "live". `pagehide` and a branch in `tick()` are the two nets under it.
- **And it must not churn.** §3 pins the other end too: nothing may happen at eleven point nine seconds.
- **Nothing stale may be shown as live.** §5 holds the real `isStale()` from `store.js` up against the real connection states. This is the assertion worth the most: a frozen pack current at full brightness is worse than a visible dropout, because the rider has no cue that what they are reading is minutes old.
- §6 runs the real `connect()` with the browser globals faked, because everything above it drives the policy directly and would stay green if the wiring that attaches it to `visibilitychange` were deleted. §7 is the Pi's half of the same question.
- **And nothing may move the screen because of it.** §8 is the other side of §5: making everything stale while the link is down is right for anything that DISPLAYS a value and wrong for the edge-triggered view rules, which read freshness as evidence about the bike. On a DC charge the contactor bit's freshness is the only evidence there is, so a dropout would otherwise throw the rider off the Charge tab and back — with a history entry each way, once per screen lock, at a charger.
- §9 and §10 are §10.3 above, from the check's side.

`watchingForCrashes()` exists because §9 and §10 both have to catch a throw Node would otherwise turn into a dead process, which means installing a process-wide net. While that net is up it also catches failures in the CHECK, and an absorbed failure is worse than a loud one: the assertions stop half-made and the run hangs on the sockets nobody closed, until `run-checks.ts` kills it two minutes later with "no verdict". **Two mutations landed exactly there before this existed.**

**`check-tab-routing.ts` — a tab's name is a URL.** `/#charge` is what a bookmark on the phone's home screen holds, and what a link sent to somebody else holds. Renaming a tab in `TABS` silently breaks every one of them, and nothing else in the repo would notice: the dashboard would still build, still typecheck and still work perfectly for anyone who opened it fresh. So the names are pinned by hand, spelled out rather than derived from `TABS`, which is what makes changing one a decision rather than an accident.

**A URL that names nothing must still open something.** `tabFromHash` runs before the first render, so anything it threw on would be a blank screen rather than a wrong one — a bookmark with a stray `%` in it must land on the riding screen, not on nothing at all. Half the cases are malformed on purpose. **And it must stop lying about it:** `canonicalHash` decides both halves of the rewrite — correct a URL that says nothing this app has, and leave one alone that already says the right thing. The second half is not cosmetic: `showTabFromUrl` runs on every Back press, and a rule that rewrote unconditionally would spend Safari's history-call budget restating what the address bar already said. **The ring must close:** three flashes of the high beam advance one tab, and that gesture is the only input this dashboard has that works with both hands on the bars.

**`generate-grafana-dtc.ts` — the copy that drifted.** Grafana reads the ride log and nothing else, and the code table is not in the ride log: `reading` holds `dtc_0044_0 = 1`, not "water pump open circuit". So the two panels that name a code carry the whole table inline as a SQL `VALUES` CTE. Without a second datasource that copy cannot be deleted, so this makes it derived instead. `src/http/dtc-table.ts` already refuses this duplication for the phone dashboard; this is the same argument applied to the copy that cannot be removed.

**Why it had to be generated, 2026-08-16:** it drifted, in the direction nobody notices. When (44,0) and (44,2) were swapped on 2026-08-15 the JSON kept the old pairing, so for a day Grafana and the phone dashboard named THIS BIKE'S OWN FAULT `dtc_0044_0` differently — a seized pump on one screen, an unwired one on the other, on the fault the cooling work turns on. A wrong name still looks like an answer, which is why it survived being stared at.

**Measured, not assumed:** both panels' queries were run against `rides.db` before and after the regeneration. Same rows out of every panel, only the names changed — **486 for the timeline, 4 for the table, 633 for the counts.** The rewrite is textual, splicing only the bytes between the CTE header and its closing paren, so no other byte of the dashboard can move: panel ids, field order, transformations and the `\uXXXX` escaping the file happens to use all survive untouched. `assertOnlyValuesListsChanged()` proves that rather than trusting it.

**`check-freeze-frame.ts` and `check-kwp-multiframe.ts`** — see §11.3 for what their fixtures are worth. `check-kwp-multiframe.ts`'s request side has real evidence and leans on all of it: §2 asserts that the segmenter reproduces `A8 10 0C 35 12 FF FF FF` byte for byte — a frame captured off this bike — and §1 that the `0x18` request matches the one recovered from the manufacturer's code.

**`decode-dtc-response.ts`, `simulate.ts`, `check-button-decode.ts`, `check-gps-clock.ts`, `check-vcu-params.ts`** all play the same trick and for the same reason: **the bike is reachable for a few minutes at a time in a garage with no reception, and `socketcan` does not build on macOS anyway.** `simulate.ts` is the one that asserts nothing on purpose — the dashboard is the one part of this project that cannot be verified by reading the code; it is a judgement about what is legible at speed, and the only way to check it is to look at it with real numbers in it.

### 11.5 `check-vendor-names.ts`

Fails the build if private product, file or library names appear in a TRACKED file.

**Why it exists.** This is a public repo and the owner does not want a third-party product name in it. It was scrubbed by hand on 2026-08-16 and was back within a dozen PRs, **92 lines across 27 files**. Not through carelessness: private local notes are gitignored and carry names that public comments should replace with manufacturer definitions or bus observations. So anybody (human or agent) who reads them to write a comment copies the name across without ever deciding to. A review catches it sometimes. A grep catches it every time, which is the difference between a policy and a rule.

**The names are NOT the valuable part of those comments.** What is valuable is the provenance — proven vs inferred, which build, which section, how many rows agreed — and none of that needs a product name to survive. **Replace the name, keep the claim.**

**⚠️ Why the needles are spelled `"em" + "suite"`.** The check's own file is a tracked file, so it is scanned by its own check. A needle written as a single literal would sit in that source AS that literal, the check would find itself on its first run, and the build would be permanently red with no fix short of deleting the check. Splitting each needle across two string literals means the forbidden text never exists in the file at all — it comes into being at runtime, after the `+`. That is deliberately better than an exemption: there is no path this check skips and no file whose contents it declines to read, so nothing can be hidden from it by being moved into the one file it does not look at. **Do not "tidy" the concatenations.** (The `ForbiddenName.needle` JSDoc used to list the name's capitalisation variants to be helpful, which put the name in a tracked file and turned the check red on itself — caught by this check, in CI, which is the demonstration that it works.)

**Tracked files only, and that is load-bearing.** `git grep` with no tree-ish searches the working tree, restricted to files git tracks. `obd-garage/` is gitignored, so it is invisible by construction rather than by an ignore list this check maintains — which is what we want, because those notes must keep the real names. `manuals`, `Energica_Manuals`, `vcu-params`, ride logs and `node_modules` are out for the same reason.

**What it cannot do.** It sees text, not intent, and it only knows the names written down in `FORBIDDEN_NAMES`. A new artefact name out of the same tool needs a new entry. If git is missing or this is not a checkout, the check FAILS rather than passing: **a check that could not look is not a check that found nothing.** Same rule for an empty `git ls-files`: "no matches" and "nothing was searched" are the same exit status out of `git grep`, so an empty index or a sparse checkout would otherwise print a ✓ that means nothing.

**⚠️ And it guards the WORKING TREE, NOT HISTORY.** Every earlier commit still contains the names in full and stays readable through `git log -p`, the merged PR diffs and GitHub search — including the diff of the change that removed them. Making them unfindable rather than merely unshipped is a different and much larger job (a history rewrite, a force-push, and asking GitHub to collect the unreachable blobs its `/commit/<sha>` URLs otherwise keep serving), and it is not what this check is for. What it guarantees is the narrower, useful thing: **nothing this repo currently ships attributes anything to a named third-party product.**

Hits are matched against the RAW line and printed as the sanitised one. Doing both off the display string would lose the guidance on exactly the lines that most need it: a `--text` hit inside a CAD binary, or any line whose name sits past the 200-column cap, comes back with no name in it and so with nothing to tell the reader. Every name on the line is reported, not just the first: one comment can easily carry the product and one of its files, and both have to be rewritten before the line goes green.

Failure uses `process.exitCode = 1` rather than `process.exit()`, which the other checks do use. Node's stdio is asynchronous whenever it is a pipe, which it always is under `npm test` and under Actions, and `exit()` abandons whatever is still queued. Elsewhere that would cost a one-line assertion message; here the queued output IS the whole value of the red build — which file, which line, what to write instead.

---

### 11.6 The design preview, and the one thing its check cannot see

**Current:** the whole-dashboard fixture remains manually runnable and under phone-width CI. The annotated sheet and its panel-only checks were removed with the real-server simulator. The remaining build check asserts script parsing, a populated registry, replaced placeholders and the actual app mount. The panel/close-up findings below are historical and retained because they explain why parse success alone never proved a screen worked.

`scripts/build-service-preview.ts` bundles `public/` into one self-contained HTML file, so a design change can be looked at without riding out to the garage. It builds the whole-dashboard fixture; the annotated sheet has been removed. `scripts/check-service-preview.ts` builds and **parses** the fixture, which is exactly what it was written for: a Prettier run once turned the `__MODULES__` placeholder into `__MODULES__,`, every bundle after that carried `},,` and died on `Unexpected token ','`, and `npm test` stayed green throughout because nothing executed the file.

**It parses. It does not run.** On 2026-09-08 that gap had been open for twelve days. Each close-up panel scoped itself to one block of the write section with `:nth-child(5) > :nth-child(1|2|3)`, written in `b98e019` (2026-08-20) when `VcuWrite()` held three blocks. It has held six since `7c1df26`, `a17bddd` and `213f7fc` added the headlight, reset-VCU and all-lights controls on 2026-08-27/28. Every close-up therefore framed blocks its caption did not describe — "The fold, shut" showed Reset VCU, the two parameter panels showed the service actions and the journal — and the shape guard in front of them rejected after 4 s, before any of the staging ran. So **the panel captioned "The fold, opened" rendered it shut, "Primed: the service point" rendered nothing armed, and both parameter panels rendered a value nobody had typed.** Five of seven panels carried "This panel did not render", and the suite was green for all of it.

Three things were wrong, and each is worth separating:

1. **The scoping was positional.** A close-up now finds its block by a marker INSIDE it (`PANEL_BLOCK`), and a marker moves with the block it names.
2. **The hiding was inline.** Setting `style.display` on the blocks that exist when a panel is staged does not survive the write button's first tap, which re-reads the Pi and re-renders the whole controls binding into new nodes; the panel came back showing all six blocks. The rule is now a stylesheet generated from `PANEL_BLOCK` at boot, so it applies to whatever VanJS renders next, and the marker is still written down once.
3. **The failure was mute.** One unchanging "timed out waiting for the sheet to settle" names neither what was awaited nor that a shape assumption, rather than a slow render, was what failed. `settle()` now takes what it is waiting for and says it, and a moved child count throws instead of timing out.

#### What the repair had to be argued into, three times

None of the three guards below was in the first version of the repair. Each exists because a reviewer put the bug back through it.

**The assertion is on the COMPUTED result, not on the marker.** `assertScopedToOneBlock` asks the browser which blocks are actually visible and whether the visible one is the one the marker names. A version that only counted marker matches passed with **every panel showing all six blocks** when the generated rule's `:nth-child` was off by one — the 2026-08-27 bug, reintroduced silently, under a green check and a passing assertion. Everything between a good marker and what a reader sees can fail quietly, `:has()` being unsupported included, and only the computed answer sees all of it.

**The assertion runs again after the staging, and re-queries.** Asserting once, before the panel is driven, leaves the very thing this repair is about unguarded: every staging step can re-render, and the write button's first tap re-reads the Pi and replaces the whole controls binding. Reverting only the stylesheet — back to `style.display`, marker unchanged — passed the check, passed the assertion, rendered panels 2-5 correctly and left **panel 6 showing all six blocks with no error at all**, because by then its inline styles were on nodes that no longer existed. The scoping is now asserted at the end as well, on a freshly queried node, since a reference taken at staging time is detached by the time it matters.

**A marker has to be written exactly ONCE in the view.** The obvious marker for the parameter form was `select.probe-input`, and it is the wrong one: that tag-and-class pair is built twice in `public/views/vcu-write.js` — the parameter picker and the bits value control — so renaming the picker a close-up actually holds left `check-service-preview.ts` green while both form panels died at render. The marker is `div.readout`, which is written once (the sheet's only un-editable field-shaped thing), and the check counts occurrences rather than merely finding one. **Uniqueness is what makes a rename unmissable**, and a marker that stops being unique fails with an instruction rather than going quiet.

**What is still uncovered: whether a panel renders at all.** That needs a browser, and `npm test` has none — not for the reason §11.1 gives about test frameworks, but because a headless browser was a dependency tree and a second runtime for a design tool nobody deploys, against a suite whose whole claim is that it runs anywhere with no bike and two devDependencies. The trade is deliberate and it is the reason this section exists. ⚠️ **Amended 2026-09-14 (#253):** the repo now does drive a browser, in `scripts/check-phone-width.ts` — with no new dependency and outside `npm test`, which keeps the trade above intact. It measures the WIDTH of the whole-dashboard preview, not whether an annotated panel mounted, so the gap this paragraph is about is still open; §11.8 says what it does cover and what it costs. What `check-service-preview.ts` covers instead is the **rename**, which is the likeliest way to break this again, and it now counts `form` panels — its `kind:` alternation had been silently omitting them, so a floor of five was being cleared by five of seven. ⚠ Adding `form` without moving the floor would have made that guard WEAKER than it was: seven counted against a floor of five passes a sheet with two panels deleted. The floor is what the sheet declares today, so a panel removed on purpose edits the check and one lost by accident goes red. Until the suite can open a page, the annotated preview is checked by a person looking at it — the direct whole-dashboard fixture command in `docs/development.md` builds the whole dashboard, the former annotated-sheet command the design-review sheet — and this is written down so the next reader knows what the ✓ means. The page stamps `data-preview-failed` on `<html>` with the number of panels that did not render, so "did it work" is one ctrl-F rather than a scroll.

⚠️ **And on 2026-09-08 that stamp read `0` while all seven panels were broken.** `views/vcu-write.js` destructures `status.runningVersion`, a field `VcuWriteStatus` has carried since #153 and the fixture never had. The destructure throws inside a VanJS binding, VanJS leaves the previous DOM in place, and the previous DOM was `Availability()`'s "waiting for an answer" ellipsis — so the sheet showed the state that placeholder's own comment says must stand down the moment an answer arrives, seven times, under a guard reporting no failures. **A panel that throws does not look like a panel that failed to render; it looks like a panel still loading.** That is the correction this section needed: the runtime guard counts panels that never mounted, and nothing counted panels that mounted and then threw.

### 11.7 What the preview stands in for, and `check-preview-fixtures.ts`

The failure above is not about panels. It is about the FIXTURE — the preview's stand-in for the Pi — drifting from the payloads the Pi actually serves, which no amount of looking at the page reliably catches, because the symptom is a missing line rather than a wrong one. `scripts/check-preview-fixtures.ts` compares the two directly. It parses with TypeScript's own parser (already a devDependency, already what `npm run typecheck` runs) rather than the bracket-counting `panelsArray()` and `check-arming.ts`'s `blockAt()` use, because [#170](https://github.com/danieltroger/cool-eva/issues/170) records that both of those share one blind spot: neither skips string literals or comments.

Two assertions, in two modules — `check-preview-fixtures.ts` asks whether the payloads are right, `preview-endpoints.ts` whether anybody answers the door:

- **Every fixture matches its payload type**, member by member and down through nested objects and unions. A field the Pi always sends and the fixture lacks is red; so is a field the fixture invents. Unions must match exactly ONE arm — merged members would accept a value the type cannot produce.
- **Every path `public/` fetches has an answer** in the whole-dashboard template. The remaining template must call `imp("app.js")`; a missing app mount fails rather than relaxing endpoint coverage.

Pointed at `origin/main`'s template it reports **nine** failures. Six of them are the fixture:

|  |  |
| --- | --- |
| `WRITE_STATUS.runningVersion` | missing — the one that threw |
| `WRITE_STATUS.chargeAck` | missing. Invisible on screen: `charge-write.js:188` reads it as `?? null`, so an absent field and a correct `null` render identically, and it would have silently swallowed #153's verdict line in the first DC screenshot anyone took |
| `WRITE_STATUS.gate.readings` | invented. `readings` is on the gate's INPUT type, never on the verdict |
| `WRITE_STATUS.clock.reasons` | invented. `PiClockVerdict` is a union and `reasons` belongs to the untrustworthy arm alone |
| `READ_STATE.…tally.byStatus` | four of the seven statuses `tallyOf()` seeds at zero are absent |
| `FAN` and `CHARGE_AUTO` | no fixture at all |

The other three are the unanswered `/fan`, `/charge-auto` and `/can-restart`.

⚠️ **It types the five NAMED fixtures, not every reply the preview writes.** `/waypoint`, `/update`, `/can-restart`, `/vcu-probe`, `/stored-dtcs` and `/vcu-params` are built inline inside the stubbed `fetch`, mostly from the request, so a table keyed on constant names cannot reach them — and that is not hypothetical: `/vcu-probe` was missing `VcuProbeReading.section` in both templates until the altitude pass found it by type-checking the six by hand, and `/stored-dtcs`' own comment records an earlier inline reply that "threw ten TypeErrors per load". The endpoint half asserts those paths are ANSWERED; nothing yet asserts what they answer with. Keying the fixture table by path — the same walk `preview-endpoints.ts` already does over the `path === "…"` branches — is how that closes, and it is not done here.

⚠️ **It reports at most one error per nested path, so a red run is not a complete inventory.** `READ_STATE.run.expected` — the fifth invented field, and a real one — does not appear above: its sibling `byStatus` error suppresses it, and it surfaces only once `byStatus` is fixed. Same rule the two assignments exist to soften, one level down. Fixing what a run names and running it again is the loop; a single green run is the assurance, not a single red one.

Both templates carry their own copy of `WRITE_STATUS`, so the first four were fixed twice — the tax [#170](https://github.com/danieltroger/cool-eva/issues/170) exists to remove.

It does not compare the shapes itself: it lifts each fixture literal out of the template, writes it into a throwaway `.ts` annotated with the type its endpoint serves, and runs `tsc` over that. **A hand-rolled comparison was written first and rejected**, and the reason is worth keeping: at 524 lines it still passed a boolean swapped for a string, an array element with a renamed field, and a union arm satisfied on the wrong discriminant. Two of those three produce the same throwing binding this section is about. Reaching a fixture through a name (`targets: TARGETS`) widens its literal types before anything says what they should be, so the generator **inlines** every reference into one contextually-typed literal — that is the difference between checking `micro: "A9"` against `VcuMicro` and checking it against `string`. Each fixture is then written out **twice**: TypeScript's excess-property check fires only on a fresh literal and reports the first mismatch it finds, so against main's template the invented `gate.readings` masked the missing `runningVersion` completely — the check would have gone red without ever naming the field it exists for. The second assignment goes through a widened copy, which is not fresh and so reports what is ABSENT, with every value mapped to `unknown` so it stays a presence test and nothing else.

Two more fields fell out of it on the first run: `READ_STATE.run.tally.byStatus` carried three of the seven statuses `tallyOf()` seeds at zero, in both templates, and `stepSweep()` was re-adding `run.expected` to a finished sweep at runtime — the same invented field, put back by code the check cannot see.

#### The scenes

The shipped fixture is a parked bike, and every panel added over the week of 2026-09-01 renders NOTHING on one: the DC set-current control, the stop control, #176's stand-down, and the power bar's derate hatching, whose whole geometry (`lib/svg.js` `derateSpans()`, `lib/power-limits.js`) was unreachable. `?scene=` in the URL picks one of three — `parked` (the default, value for value what this file has always shown), `dc` (a 42 A session with the controller stood down by the rider) and `riding` (72 km/h with both halves of the bar hatched). A query string rather than the hash, because the hash is the app's tab router; and no control on the page, because the preview's claim is that what you see is what the bike serves.

⚠️ **`charge_manager_state` alone is not a DC session.** It drives the AC/DC label and the write controls' visibility (`lib/charge-write.js`), while `lib/charge-mode.js` — which the delivery tile and the power bar's "claim nothing while charging" rule both read — keys on `fast_dc_contactor`. A scene setting one without the other renders the set-current control above a tile still saying "plug in to see delivery".

#### The heartbeat, and why a third of the instrument was a photograph of a dropout

`src/ws.ts` sends a full snapshot every `HEARTBEAT_MS`; the old stub sent one and went quiet. `lib/connection.js` declares a link dead after `SILENCE_LIMIT_MS`, reconnects after `RECONNECT_DELAY_MS`, and the new socket sent one more and stopped — so the header cycled live → offline → live for ever. Measured on main's build over 80 s: **the header read `offline` in 32 of 200 samples, with `.stale` tiles in exactly those same 32** — and in a background tab the same page measures 33.7%, because Chrome throttles the timers `connection.js` polls on. That is the whole gap between the two figures this was first reported with, and it means the instrument was at its worst in exactly the situation a screenshot is taken from: a tab nobody is looking at. `isStaleWith()` calls every signal stale while the link is down, so roughly one screenshot in six taken off the instrument this project gates dashboard merges with was a picture of the dashboard's dropout appearance. With the heartbeat: 155 of 155 samples over 62 s read `live`, zero stale tiles.

The heartbeat re-stamps each reading's `ts` as it goes out, which is what `record()` does on the Pi for anything whose frame keeps arriving (`src/can/signals.ts` — `liveState` is refreshed on EVERY frame; only the logging and the change patch are change-gated). ⚠️ **Except the waypoint trio, which keeps the moment it was saved**, because `views/trip-stats.js` prints that time — re-stamping it walks the Waypoints tile's clock forward by five seconds every five seconds. And patches are written into the live map before they are sent, so a snapshot carries them: without that, tapping "Save waypoint here" moved the tile to #5 and the next reconnect put it back to #4.

⚠️ **Amended 2026-09-15 (#170).** This paragraph used to say the annotated sheet deliberately has no heartbeat, because its panels render neither the link dot nor any `.stale` tile and a five-second re-render would only add flake to close-up assertions. **The sheet now shares the heartbeat**, because it shares the harness — and the flake argument turned out to be wrong rather than merely superseded: `settle()` polls a DOM predicate on `requestAnimationFrame`, and the assertion after an `await settle(...)` runs synchronously when that resumes on a **microtask**, which a `setInterval` callback (a macrotask) cannot interleave with. What the sheet had instead was worse than a re-render: with a one-shot socket per panel and `SILENCE_LIMIT_MS` at 12 s, each of its six panels was churning a link roughly every 14 s. §11.9 has the rest.

#### Two things the scenes found on their first run

- **A temporal dead zone in `views/charge-current.js`.** `CHARGE_ACK_WAITING` was declared below the `van.derive` that reads it. `van.derive` runs its body once immediately, so a store that already held `charge_cmd_ack` threw `Cannot access 'CHARGE_ACK_WAITING' before initialization` and took the charge tab with it. On the bike it is unreachable — `app.js` imports every view before `connect()`, so the store is always empty at that moment — which means it survived by import order rather than by design. The preview seeds before it mounts and hit it on the first DC fixture ever rendered. The declaration now sits above its use.
- **`A form field element should have an id or name attribute`**, twice on the shipped fixture and **twelve times on the annotated sheet**, which mounts the module graph once per panel. That count is why the fix is `name` and not `id`: seven copies of one control cannot have unique ids, and the DevTools issue asks for either. `autocomplete="off"` rides along, because a name is also what Chrome keys autofill history on and a remembered value offered on the control that commands current into the pack is a number nobody typed.

A `<link rel="icon">` copied from `public/index.html` silences the last console line: Chrome's automatic `/favicon.ico` request, which over `file://` surfaces as an `Unsafe attempt to load URL` error. "The console is clean" is only a usable gate if it can actually be reached — it now is on the whole-dashboard preview, on all three scenes, on all five tabs and on the sheet. The annotated sheet answers `/fan` with a **404**, which is what a Pi with `FAN_ENABLED` unset does and what `views/fan.js` documents as "not an error": no panel there renders a fan section, so serving a live `FanReply` into it would be inventing a fan to hide.

### 11.8 `check-phone-width.ts` — the one check that opens a page

The dashboard has no build step and no VDOM, and until #253 nothing in this repo had ever asked a browser how wide the rendered page came out. Source-reading cannot answer it, and neither can reasoning about the CSS: the Faults tab overflowed by 59 px with every box doing exactly what it was told, and the mechanism was written down wrong **twice** before the computed values were read out box by box — once blaming a grid track that computes identically before and after, once blaming a tile that turned out to be exactly as wide as the column it had floored. Both wrong stories predict the same screenshot (`docs/dashboard-decisions.md`, "Fitting a 390 px phone").

**What it runs.** `scripts/build-service-preview.ts` builds the committed template against the shipped `public/`, i.e. the same file the dashboard gate looks at, into a temp directory. Then one page at 390×844 DPR 3 with mobile emulation, and **every tab of every scene** — 25 combinations, the scene list read out of the built page by `scripts/preview-scenes.ts` rather than restated, so a sixth scene is swept without anyone remembering to add it. All five scenes because four of the five tabs render almost nothing off the parked bike the `faults` scene inherits, and a width guard blind to the panels it is guarding is the failure `app-preview-template.html`'s own header warns about.

⚠️ **Each combination is a REAL page load, and getting that wrong is silent.** The first version navigated to `…?scene=faults#<tab>` — a fragment-only URL, which is a _same-document_ navigation: the page is not reloaded, `readyState` is already `complete`, the wait does not wait, and the measurement can belong to the previous tab if the re-render is a frame late. Proved rather than assumed, with a marker set on `window`: it survives `#faults` → `#ride` and is gone the moment the query string changes. Hence the inert `&tab=` parameter — the template reads only `scene` — whose whole job is to make each URL differ outside the fragment.

**Zero new dependencies, which is the whole reason it is allowed to exist.** `scripts/headless-page.ts` speaks CDP over the `ws` that already ships for the dashboard socket, and the browser is whichever Chrome or Chromium the machine already has — `$CHROME_PATH` first, then the usual paths. There is no Puppeteer, no driver, no download step.

**It never passes by default.** No browser is a red exit and the message says so; a selector that stops matching throws rather than narrowing; the fixture's long row is pinned BY ITS TEXT, because a Faults tab with nothing long on it would fit trivially and report a clean ✓ for a page nothing had tested.

**What it asserts, per tab:** the viewport really is 390 px (a failed emulation, or a scrollbar eating 15 px, would measure a different page and say nothing); `body.scrollWidth ≤ clientWidth`; and `window.innerWidth === 390`, which is a second witness from the other side — the layout viewport EXPANDS to fit a page that overflows, so it read 449 before the fix. On the Faults tab it also asserts that the longest stored-code row is present and not clipped.

**And one synthetic probe**, which exists because of something the fixture cannot show. Either half of #253's fix takes the page back to 390 on its own, so with the description wrapping, nothing the bike can store can widen anything, and reverting `.tile { min-width: 0 }` leaves every fixture-based assertion green. The probe appends a `white-space: nowrap` span to the stored-codes tile, measures the tile against the VIEWPORT — not against its group, which is sized by that same tile and agrees with it all the way to 3883 px — and removes it again. It asks the one question that line answers: is the tile's BOX still the phone's width, or has its content been allowed to set it? ⚠️ The box, not the page: with the fix in place and unbreakable content in the tile, `body.scrollWidth` still reports 3878. Nothing clips it, and no line of CSS in this repo claims to.

**The mutation matrix**, run one at a time against the real page:

| mutant | what happened |
| --- | --- |
| the whole CSS fix reverted | ✗ `body.scrollWidth 449`, `innerWidth 449` — the issue's own numbers, reproduced by the check |
| the wrap reverted, `.tile { min-width: 0 }` kept | ✗ the long row clipped to an ellipsis |
| `.tile { min-width: 0 }` reverted, wrap kept | ✗ the probe's tile 3883 px against a 390 px viewport — and every fixture assertion green, which is the point of having it |
| the long row dropped from the `faults` fixture | ✗ the row this check exists for is no longer there |
| `Emulation.setDeviceMetricsOverride` removed | ✗ `clientWidth === 390` — while the width assertion passed at 756 ≤ 756, which is what that guard is there to stop |
| `CHROME_PATH` pointing at nothing, and no browser on the machine | exit 1 both ways, with the reason |

**What it does not cover:** both themes (nothing here depends on the palette — that is what the gate's screenshots are for), Safari and WebKit, which is where Daniel actually reads this and which has caught a rendering difference before (#191), and anything vertical, which is #183.

**The menu sheet, which the tab sweep above cannot see at all.** `.sheet` is `position: fixed; inset: 0`, so a fixed subtree contributes nothing to the document's scrollable overflow: `body.scrollWidth` and `innerWidth` can never witness a menu sheet that is too wide, and every assertion in the sweep is green over one. That gap stood, named, from #253 until the waypoint list — a list of coordinates and sentences, on exactly that surface — made it worth closing.

It is closed the only way it can be: **from inside the sheet**, on ONE scene (it is the same sheet behind all five), with seven assertions and a probe.

- ⚠️ **The `.menu` click is an assertion, not a convenience.** `.sheet` is `visibility: hidden`, not `display: none`, so the sheet and every row in it have full layout boxes whether or not anything opened it — every one of the seven passes on a sheet nobody opened. So `open` is checked first, off `.sheet.open`.
- ⚠️ **`.sheet-body`'s BOX cannot fail and is not asserted.** It is `width: 100%` inside `position: fixed; inset: 0`, so its border box _is_ the viewport whatever it holds — an assertion derived from the thing under test. What is asserted is **`scrollWidth ≤ clientWidth`**, the same question the body half asks, because `overflow-y: auto` makes `overflow-x` compute to `auto` and that is where a too-wide row goes to hide.
- **The widest `.waypoint-row`'s right edge against the viewport**, as the second witness from outside the scroll container: an overflowing child keeps its real laid-out box even when the box holding it scrolls.
- **The longest refusal sentence, pinned by its text** — the same argument `LONGEST_ROW` makes for the Faults tab. Four short coordinates fit trivially; at 74 characters `FIX_IMPLAUSIBLE`'s sentence is the row that decides. It is older than the six the list previews, so the check **expands the list first**, which is also how it asserts the preview is real: the row count must go up.
- **And a synthetic probe**, for the same reason the stored-codes tile gets one. Nothing a waypoint row can really hold is an unbreakable token — a coordinate has a space in it and every sentence in `WAYPOINT_REFUSAL_TEXT` breaks at spaces — so no fixture can falsify `.waypoint-body { overflow-wrap: anywhere }`. Energica's identifiers are exactly that shape, so the probe appends a 145-character one and measures **the scroll container**: `.sheet-body.scrollWidth` reads 969 without the rule and 390 with it. ⚠️ **Not the row's box**, which is 355 px either way — #253's `.tile { min-width: 0 }` was copied here first and measured to do nothing, because a tile is a grid item whose track was sized by its content while a row is a block inside a block. A probe on the row would have been an assertion that cannot fail, which is how that line came to be deleted.

What is still not covered here: `.action-note.output`, `views/vcu-write.js`'s 269-option select, and the rest of what the sheet holds. The door is open now — the measurement is one selector each.

### 11.9 Time as an oracle: what load can and cannot move

A check that measures a real duration and asserts on it can go red because the laptop was busy. `scripts/check-virtual-clock.ts` did exactly that once (#258) and did not reproduce; three more sites were recorded in #126. This is where the reasoning lives, because the useful part is not "those checks were fixed" but **which comparisons a scheduler can invert and which it cannot.**

**The rule.** A stall delays things; it never makes them early. So a bound is safe when load pushes the measurement _away_ from the boundary, and unsafe when it pushes it _across_:

| shape                                                         | safe? | why                                 |
| ------------------------------------------------------------- | ----- | ----------------------------------- |
| a lower bound on a measured duration (`separation >= 35`)     | ✅    | a stall can only make the gap wider |
| an upper bound on one (`separation < 60`)                     | ❌    | a stall walks straight through it   |
| two independently measured durations compared (`a < b`)       | ❌    | load inflates them unequally        |
| a count, an ordering, or a name                               | ✅    | no amount of load changes a count   |
| a bound read from the same clock, _after_ the value it bounds | ✅    | the bracket only widens             |

That last row is what `scripts/check-fan-curve.ts` §10 uses. The reading is handed to the store already `AGE_JUMP_MS` old through `recordArrival()`, and the age it reports back is bracketed between that and `AGE_JUMP_MS + since(theSameMark)`. Both bounds hold at any stall — the lower one because the reconstruction inside `sampleTemperature()` subtracts a gap that is itself inside the interval being measured, the upper one because the bound is read after the value. What it replaced was a _ratio_ — six ticks of real time against one — which load inflates on both sides at once.

**Which orderings real timers keep under starvation.** The differential in `check-virtual-clock.ts` §1 compares the fake clock against real `setTimeout`. Real timers are only an oracle when what is asked of them is scheduling-independent, so each scenario was measured with the event loop deliberately blocked (a synchronous busy-wait at the start of the run), at 5, 12, 18, 25, 30, 45 and 60 ms:

| scenario | invariant? | why |
| --- | --- | --- |
| `sameInstantTimers` | ✅ | one due time, so insertion order decides, and a stall does not reorder insertions |
| `promiseChainBetweenTimers` | ✅ | Node drains microtasks between two timer callbacks, whatever the delay |
| `asyncCallbackAwaitingSleep` | ✅ | the sleep is armed _inside_ the callback, so it is due after the timer it must not block |
| `nestedArming` at +5 | ❌ | **inverts from a 15 ms stall up**, which is derivable rather than merely measured |
| `nestedArming` at +15 | ✅ | due at ≥ 25 against 20, by construction |
| `zeroDelayFirst` | ✅ | `setTimeout(fn, 0)` and `setTimeout(fn, 1)` share a deadline; insertion order decides |

`nestedArming` is the interesting one. A timer armed from inside a callback is due from when that callback **actually ran**, so its deadline slides with the stall while an already-armed timer's does not. With a stall of `S` the outer runs at `S`, so the nested timer is due at `S + 5` against the 20 armed up front — and it loses the moment `S + 5 ≥ 20`, i.e. **from S = 15**, the tie at exactly 15 going to the pre-armed timer because libuv orders equal deadlines by start id. Measured, that is exactly where it goes: identical at 12, 13 and 14 ms, inverted at 15 and at everything above. At +15 the nested one is due at `S + 15 ≥ 25` against 20 and no stall can reorder them, because a stall only ever pushes it further out. Which means the differential can ask the question **in one direction only** — that a nested arm does not jump _ahead_ of an earlier deadline. The other half, that it is queued by due time rather than appended, is asserted against the fake clock alone in §2, where there is no scheduler to interfere.

**The second failure mode, which the ordering fix does not touch.** The oracle used to sleep `byMs + 10` and compare whatever had been recorded. A timer armed _mid-scenario_ whose deadline lands past that window is simply missing, and the comparison fails on a short list rather than a wrong one. Measured, with the loop blocked from t≈1 to t≈46 ms:

```
real (advance returned): ["outer","armed up front for 20"]
real 50 ms later:        ["outer","armed up front for 20","armed from inside the outer"]
```

Both `nestedArming` and `asyncCallbackAwaitingSleep` lose an event this way. Pre-armed timers cannot: the oracle's own sleep is a timer too, with a later deadline, so Node runs them first however long the stall. The fix is that `advance()` waits for **what it armed** — a count that load can only make slower — rather than for a duration.

**The stalled third pass.** Every scenario is then run again with the loop deliberately blocked for longer than any delay it arms, and must produce the same order. That is the reproduction above kept as a regression test: it is what would have caught #258 before it shipped, and it is what keeps the table in this section true when somebody adds a sixth scenario.

**Seams, and why each one is also a bypass.** Three exist for these checks: `FreezeFrameReadOptions.now` (§5), `recordArrival()` in `src/can/signals.ts`, and `arm(key, reading)` in `public/lib/arming.js`. Each removes the machine from a measurement, and each would also switch off the thing it measures if production used it — a backdated arrival defeats every freshness gate, an injected `now` defeats a deadline, an injected reading defeats a dwell. So each is guarded by a scan asserting no shipping file calls it — and **a scan whose expected answer is zero cannot fail on its own**, so each needs a positive control as well. They do not all carry the same one, and the difference is worth knowing:

- `recordArrival()` and `FreezeFrameReadOptions.now` share `scripts/seam-scan.ts`. It builds its pattern from the imported symbol, so a rename retargets it instead of leaving it behind; it strips `//` comments, so the pointer comment this repo asks you to leave at the code is not read as a call; and it reports how many files it read. Their controls assert that count and put a LITERAL through the matcher — never the check file's own text, which contains the seam's name in prose and would satisfy a self-scan even after the function had been renamed out from under it.
- `arm(key, reading)` in `check-arming.ts` §7 is rename-proof for a different reason: its pattern matches eleven real call sites and the check asserts it found at least eight, so a rename drops that to zero and goes red. What nothing there asserts yet is that the predicate separating an injecting call from an ordinary one still recognises either — issue #271.

### 11.10 One harness, two pages — what the copies had drifted into

**Current:** one template remains. The harness check retains declaration order, every page-contract member, template/harness shadowing, silent duplicates between or within harness parts and placeholder guards. The cross-template comparison and annotated-only branches are deleted. The two-page findings below record the extraction history; they are not instructions to rebuild the deleted sheet.

Historically, `scripts/build-service-preview.ts` built two pages from two templates, and until #170 each carried its own copy of the harness: the fixtures, the stubbed `fetch`, the stubbed `WebSocket`, the module registry and the shims for `location`. The copy was created by `85b8643`, which made `app-preview-template.html` out of `service-preview-template.html`. It has now been merged into `scripts/preview-harness-{browser,bike,write,pi}.js`, injected at one placeholder by the builder.

**What the copies had actually become.** The issue that asked for this recorded 653 identical lines out of 708 and 681, and three occasions when the drift had bitten. By the time the merge happened both files had roughly doubled and the numbers were quite different: **665 identical lines in order** — `difflib.SequenceMatcher(None, app, service, autojunk=False)` over the harness regions, trailing newline stripped — out of 1 432 and 1 163. That is 57 % of the smaller harness, not 92 %. Of the 18 top-level blocks present in both files, every one was identical once whole-line comments were stripped; eight more differed by a handful of code lines each; only `SCENES` and the route set of `previewFetch` genuinely diverged.

**And there were seven live disagreements, not three.** None of them was visible to `npm test`, because none is a fixture type, a scene reading, an endpoint-coverage gap or a parse error — which is everything the two preview checks look at:

1. **`clear-dtcs` was two different fixtures.** The annotated sheet carried the `?clear=nothing|retry` endings with the real 2026-09-13 numbers (46 → 5 stored, PID 31 19 671 km → 0) and a `clear` object; the whole-dashboard page still returned one sentence and no `clear` object at all. One page was updated; the other was not.
2. **`/vcu-read`'s sweep-start tally.** The sheet sent `byStatus: { read: 0 }` where the dashboard sent all eight statuses — under a ⚠️ _both_ files carried on `READ_STATE` saying "All eight, because `tallyOf()` seeds every status at 0 — the Pi never sends a partial one". The sheet contradicted its own comment. (`/lifetime-read`, next door, was byte-identical in both; the two are easy to confuse and the distinction matters to anyone re-deriving this.)
3. **`stepSweep` lost `expected` on one page only.** The dashboard deleted `run.expected` when a sweep finished, because `VcuReadState`'s `finished` arm does not carry it; the sheet did not, so its finished run was a shape the Pi cannot produce.
4. **The sheet broadcast `range_km` in the wrong group** — `battery`, against `src/can/registry.ts`'s `energy`. Invisible because `check-preview-fixtures.ts`'s `checkReadings()` reads `PARKED_SIGNALS` and `SCENES[].signals`, and the sheet had neither: it hand-wrote a 45-line `snapshot()` of 18 signals instead. This is the _same_ `range_km` mistake that check was written to stop, sitting in the one file it could not see.
5. **`const __TABLES = __TABLES__` was dead on the sheet** — declared, never read. The copy brought the declaration and left the route behind.
6. **`location.hash`** was missing from the sheet's `__previewLocation`, because the annotated harness never ran the router. The dashboard's copy carries a ⚠️ about it.
7. **The `.pv-stage` link filter** existed on the sheet and not on the dashboard, where the class does not exist and the filter therefore matched nothing — so "Open the full parameter table →" navigated out of the preview to a `file://` 404. Also ⚠️-documented, in the copy that did not have the bug.

Only 6 and 7 are real differences between the pages; they are now the parameter `INTERCEPT_LINKS_WITHIN` and one unified `__previewLocation`. The other five were one page being right and the other being old.

**Why one injected harness and not one parameterised template.** Outside the harness the two files share almost nothing: the dashboard page is about 6 lines of body and 32 of its own `<style>`; the sheet is about 240 lines of `<style>`, 30 of prose markup, and a 357-line panel renderer the dashboard has no use for. Their `SCENES` are different objects for different jobs — five scenes with whole signal tables against three gate-only ones. One template would have been some 1 400 lines of conditionals, and `check-service-preview.ts`'s `whole === annotated` assertion would then be guarding a flag rather than two pages.

**The contract, and why it is an ordering.** The parts are concatenated into ONE script scope, so the injection order in `scripts/preview-harness.ts` is the temporal-dead-zone contract and nothing in the files themselves would tell you so. Each template declares six names above the placeholder — `__TABLES`, `__MODULES`, `SERVER`, `SCENES`, `INTERCEPT_LINKS_WITHIN` and a hoisted `pageFetch` — and each one is there because it _cannot_ move into the harness: three are builder placeholders, `SERVER` must precede the page's `SCENES` (which reads `SERVER.*`), `SCENES` is the page's own bikes, and `pageFetch` is the page's own endpoints. `previewFetch` answers in one fixed order — shared routes, the generated tables, `pageFetch`, then the external-URL rejection and the final reject — so a page can neither shadow a shared route nor be reached by one.

`GATE` is a plain object literal that each page MUTATES rather than rebuilds, and both halves of that are forced: `check-preview-fixtures.ts` splices the declaration into `WRITE_STATUS`, `READ_STATE` and `LIFETIME_READ` to type-check them, so it must be a literal — and those three capture the same reference, so the scene has to be applied over it. A scene therefore states a DELTA or nothing; the annotated sheet's `parked` used to restate the default value for value, which is a second copy a change to the default would have left behind.

Two things stayed in the templates on purpose. `gateOf` is a `const` arrow used only by the dashboard's `SCENES`; as a hoisted `function` it would be invisible to `check-preview-fixtures.ts`'s `topLevelDeclarations`, which collects `VariableStatement` alone, and `gate: gateOf(SERVER.ridingGate)` would emit an unresolvable call into that check's throwaway `.ts`. And each page applies its own scene overlays as one contiguous block: hoisting just `Object.assign(GATE, SCENE.gate)` into the harness while its five siblings stayed behind would have re-created this section's bug class one layer down.

**What the sheet gained.** It now inherits `PARKED_SIGNALS` (40 signals rather than 18) and the `SERVER.heartbeatMs` heartbeat in place of a one-shot socket, which is what fixes drift 4 and what puts its signals under `checkReadings()` for the first time. Why the heartbeat cannot race its `settle()` waits is in §11.7's amendment, stated once rather than in both places. `liveSocket` also became a `Set`, because the sheet mounts one dashboard instance per panel and holds **six** sockets (one `renderSheet`, five `renderWriteSection`; the `key` panel never calls `instantiate()`), and a single slot kept only the last — so a waypoint saved in the first panel delivered its patch into the sixth panel's store.

**Why `seed()` takes the caller's word on connecting.** `store.connect()` is not idempotent: a second call builds a second link over a second socket, the store then applies every heartbeat twice for ever, and the first socket's interval keeps a connection the page can no longer see alive with it. The dashboard's entry point connects for itself when it imports the app, so it passes `false`; the sheet has no such entry point and passes `true`. This was eight lines of comment in one template and absent from the other, which is exactly the shape §11.9 exists to relocate.

**What `check-preview-harness.ts` asserts, and the parse matrix behind rule D.** After the merge a name declared by both templates is a copy by definition, and so is a name a template declares that the harness already declares — so the check needs no threshold: every contract name is declared by both pages, nothing else is, no template shadows a harness name, and nothing is declared twice across the harness parts. That last rule is narrowed to the redeclarations that are **silent**, measured under `new Script()` on the non-strict script the builder emits:

| written twice at the top level | `new Script()` |
| --- | --- |
| `const` / `let` / `class` | **throws** — `Identifier 'x' has already been declared` |
| any mixed pair involving one of those three — `var` then `const` included | **throws** |
| `function` twice, `var` twice, or `var` and `function` in either order | **parses**, and the last one wins |
| `window.fetch = …` twice | **parses**, and the last one wins |

The middle rows are worth reading twice: `var` is silent against another `var` or a `function` and **loud** against a `const`, so "is `var` covered by rule D" has no single answer. A mutant planting `var NOW` against the harness's `const NOW` is killed by `new Script()` rather than by rule D — which looks like a hole in rule D and is not one; the mutant that does exercise it plants a `var` over a `function` in another part.

So `check-service-preview.ts`'s `new Script()` owns the first two rows with a better message, and rule D covers the rest — which includes `window.fetch` and `window.WebSocket`, the two most load-bearing names in the harness. Rule D also fires on a name declared twice **inside one part**, which is the same silent redeclaration and which its first spelling let through. The check further refuses, in any harness part, the dashboard's entry import (`check-preview-fixtures.ts` decides which contract a page is held to by searching for it, so a harness that merely mentioned it in a comment would make the sheet answer for eighteen endpoints it does not serve) and **any** token shaped like a builder placeholder — not merely the harness's own, since `String.replace` substitutes only the first occurrence and a second copy of any of them ships live into the page.

**Left undone, deliberately.** `check-service-preview.ts`'s `panelsArray()` is a bracket-matched slice of source that re-implements `scripts/source-blocks.ts`'s brace-matched `blockAt()`; sharing them means taking the delimiter pair as a parameter, which is a different file and a different risk. Worth writing down once rather than rediscovering per copy: **neither skips string literals or comments**, so a bracket or brace inside prose truncates the slice. For `panelsArray` that fails red — the panel count comes up short — which is the safe direction.

### 11.11 Real-server simulator

`npm run simulate` is not an assertion command: it runs the actual app with recorded input. `scripts/check-simulator.ts`, registered in npm test, supplies synthetic candump input and asserts date/midnight/jitter/gap rules, monotonic pacing despite wall-clock changes, cancellation, shared filtering and Mode-01 decoding. The whole server runs under a preload which refuses native CAN/SPI imports and intercepts process/Node filesystem I/O. Named ESM exports are synchronised after patching; observed git calls are the positive control. No shell exec is allowed. Node state reads/writes must stay in the temporary root (code and the chosen input may be read); git's own I/O is outside that hook, so GIT_OPTIONAL_LOCKS=0 prevents its optional index refresh.

The synthetic stream supplies five GPS fixes at 1× spacing, both long-press gestures with fresh zero speed, Mode-01 and extended BMS temperatures. The child must listen and deliver those values over WebSocket, stay up beyond the Wi-Fi hold, refuse every mutation with the right endpoint shape, and keep both waypoint counters zero. Every literal router GET is swept too. Two passes prove fresh child PIDs, a reused port, unchanged scratch contents, stable settings instance and exited lock holders. Tests bind port 0 rather than occupying a person's simulator on 8080.

The required mutants remove the HTTP fence, enable link monitoring, remove external-clock ownership, enable gestures and restore a native import. Their witnesses are blocked ip/exec, a clock warning even without root (or blocked date on root), blocked Wi-Fi commands plus waypoint counters, and native resolution failure. `scripts/simulator-browser.ts` extends the existing phone-width gate sequentially, preserving every fixture case and checking real-server navigation, reconnection/drafts and each action's actual refusal render in both themes. Recording download deliberately retains its generic failure because that client never reads error bodies. No reply type gains fields to accommodate replay.

## 12. Extracting Energica's VCU parameter tables

`scripts/extract-vcu-tables.ts` reads the manufacturer's parameter-definition assembly and writes `src/vcu/table-catalog.data.ts`. docs/vcu-parameters.md §"Adding your bike's VCU parameter table" is the operator-facing walkthrough.

**⚠️ This is the script that makes this repo usable on somebody else's bike.** A VCU addresses its calibration parameters BY INDEX, and what an index means comes from the table the VCU is running. Energica ships many; the 2024 definitions have 28 and another owner has reported a build with roughly five more, including one for a Corsa. If this repo does not carry your bike's table it will refuse to write anything (`src/vcu/table-gate.ts`) — correctly, because it would otherwise be writing a number into whichever parameter our table happens to give your name to.

**⚠️ It MERGES, and that is not a nicety.** Energica builds do not all carry the same tables. The 2021 build has 18 where the 2024 build has 28 — a strict subset, and the ten it lacks include every table with the battery cell block at ids 70–94. An owner running this against a 2021 install and getting a straight overwrite would delete this repo's own bike's table, and 19 others, while believing they had contributed something. **⚠️ A `TABLE_TYPE` present in both with DIFFERENT content stops the script.** Across the two builds available when this was written, every shared table is byte-identical, export stamp included — so a conflict means either Energica reissued a table under the same number or the base `params.ecf` text has moved underneath the catalogue. Both are worth a human deciding, and neither is worth guessing at. `--replace` is the deliberate escape hatch.

**⚠️ The resource name is the answer. Do not byte-scan.** The input is a .NET assembly and each table is a ZIP archive stored as a `ManifestResource` byte array. The resource is NAMED `_<TABLE_TYPE>` — `_16407` is the table a VCU reporting 16407 runs — and that name is the ONLY thing in the binary that binds a table to the number the bike reports. It is corroborated by 28 accessors in the same assembly and Energica's own change notes ("Parameters bundle 61451 fixed").

An earlier attempt scanned the file for ZIP archives instead. That finds MORE archives — **58, because every resource is stored twice, covering 28 distinct export stamps of which only 24 are reachable by a `TABLE_TYPE` name** — and it throws the binding away, which is how it managed to identify the wrong table for the bike this repo runs on. Four of those stamps have no numeric resource name at all and they are therefore not selectable by table type. Hence: walk the resource directory, take the name, and ignore anything not called `_<digits>`.

**What a bundle does and does not contain.** Each ZIP holds `<stamp>.emcpd` (the parameter table: id, name, datatype, signedness, ecu, min, max) and `<stamp>.emcpc` (GUI editor panels, empty in 20 of the 28). ⚠️ There are **NO VALUES and NO SECTIONS** in a bundle: `vehicleValue` is null in all of them and `min`/`max` are just the datatype's range. That is why `src/vcu/param-file.ts` keeps `params.ecf`'s text — it is the only source of the `[SECTION]` grouping and the comparison column — and why this script emits DELTAS against it rather than 28 standalone tables.

**Why the output is a delta and not 28 tables.** `id → ecu` and `id → datatype` are byte-identical across all 28 bundles, and only names (151 ids) and signedness (30 ids) vary. Writing all 28 out in full would be ~1.1 MB of JSON to ship to a Pi Zero to say the same thing 28 times. The delta form is ~32 KB and is also the more reviewable artefact: the diff for a new table is a list of exactly which ids it renames.

Each emitted table carries a FINGERPRINT taken by the extractor, from the bundle's own records, before any delta arithmetic. `src/vcu/table-catalog.ts` recomputes it from the reconstruction, so a delta that does not rebuild the bundle it came from is a loud failure rather than a subtly wrong name table.

---

## 13. `scripts/read-freeze-frame.ts` — the live test

**⚠️ Read this before running it.** The only way to run the multi-frame KWP transport against the bike. It exists because the read cannot be done by hand: a First Frame has to be answered with a flow-control frame within milliseconds (`src/can/obd-dtc.ts` measured **4/12 transfers completing at 0 ms of added delay and 1/12 at 40 ms**), which is not something you can type into `cansend` in time.

- **Stop the service first:** `sudo systemctl stop cool-eva`. It holds its own socket on `can0` and restarting it re-initialises the interface, which kills ours (CLAUDE.md). Two testers on one bus is also how you get a reply matched to the wrong request — these micros answer on ONE id with no request tag.
- **It does NOT bring up `can0`**, deliberately, because `bringUpCan` may take the interface DOWN and that kills every other socket on it. ⚠️ **Read the link before typing any of this.** Stopping the service does not take it down, so on an `OBD_ENABLED=1` Pi it is normally still up ACTIVE and these three commands are unnecessary; on an `OBD_ENABLED=0` one it really is listen-only and they are exactly what you need. ACTIVE is the **absence** of `LISTEN-ONLY` from the `can <…>` group, not a field that says so — [`docs/can-capture.md`](can-capture.md) §"Reading the link by hand". If you do run them, the capture loses only the seconds the interface is actually down:
  ```
  sudo ip link set can0 down
  sudo ip link set can0 type can bitrate 500000 restart-ms 100 listen-only off
  sudo ip link set can0 up
  ```
- **Park the bike.** There is no service gate on this script — it is a scratch tool, not a feature — so that judgement is yours. Reading is read-only, but a bus shared with the ABS is not somewhere to be careless.
- **Run it detached** if you are over ssh. `DIAG_ADDRESSES.md`'s method note is from a link drop that cost a whole result set:
  ```
  nohup setsid node --experimental-strip-types scripts/read-freeze-frame.ts --log > /tmp/ff.txt 2>&1 &
  ```

**⚠️ Every reply is printed as raw hex first.** That is the point of the run, not the decode. The reply layout of all three services is unverified (see `src/vcu/multiframe-codec.ts` for which bytes are guessed), so the bytes are the evidence and the decode is a hypothesis printed beside them. **If the two disagree, the bytes are right.**

**⚠️ Read-only.** Everything goes through the same closed union as the rest of the client: `0x10`, `0x3E`, `0x17`, `0x18`, `0x35`, `0x36`, `0x37`. There is no argument that names a service and none that names a value.

> The following sections preserve the former README at commit `58c7eba` (2026-11-03), including dated measurements and limitations. For first installation, use the [current README](../README.md). Older validation/status claims are historical; the existing subsystem findings and current code take precedence.

## Trouble codes

The bike keeps several completely different fault records, and the Faults tab shows them apart because merging them would be wrong — they answer different questions:

|  | What it is | How many, right now | Where from |
| --- | --- | --- | --- |
| **Active** | What the bike says is wrong _at this moment_. It flickers — one code was present on 2 of 8 consecutive polls at a standstill | 0-1 | Connectivity-Hub message type 25, over Bluetooth and on CAN `0x410`, which the instrument cluster transmits |
| **Stored** | Everything that has _ever_ been wrong and not been cleared. It only climbs | **39** | OBD-II **mode 03**, over ISO-TP |
| **Pending / permanent** | Would be OBD-II modes 07 and 0A | — | **no response.** See below |
| **Freeze frames** | The conditions the bike recorded _at the moment_ one specific code latched | not read yet | KWP `0x17` on the A8 micro. Decoder, tables and transport are in, and the wire format is verified against 29 captured replies. See [Freeze frames](freeze-frame.md#freeze-frames) |
| **Freeze-frame log** | The whole stored history of the above, **with timestamps** | not read yet | KWP `0x35`/`0x36`/`0x37` bulk upload on A8 — the factory tool pulled 1198 records in one ~7-minute transfer. See [The multi-frame transport](vcu-parameters.md#the-multi-frame-transport) |

**Historical status:** These counts and "not read yet" entries describe the old snapshot. [Stored codes were later cleared on 2026-09-13](clear-dtcs.md#1-it-works--2026-09-13-parked-nothing-plugged-in), and the service now offers [per-code recorded-value reads](freeze-frame.md#the-read).

Mode 03's reply is 80 bytes, so it needs ISO-TP: a First Frame, a flow-control frame back from us, then eleven Consecutive Frames. `src/can/iso-tp.ts` reassembles it and `src/diagnostics/obd-dtc.ts` decodes it — both pure, bytes in and codes out, so a captured transfer replays on a laptop:

```bash
node --experimental-strip-types scripts/decode-dtc-response.ts
# → replays a real 2026-08-04 transfer and checks it still decodes to the same 39 codes
```

Codes are named from Energica's own type-approval table, reconciled against the manufacturer's diagnostic dictionary (`src/diagnostics/dtc-table.ts`, 154 codes). All 39 of this bike's are in it. **Mode 01 PID 02** — the freeze-frame code, i.e. the one the bike captured when it lit the lamp — reads `P0514`, _"Error reading temperature"_, which is why the warning light is on.

**Modes 07 and 0A return nothing at all** — silence, not a refusal, across six attempts. That means "not implemented" and "implemented but withheld" cannot be told apart from here, so the dashboard says **"no response"** rather than "none pending". Those are different claims and only one of them is true.

The transfer is not reliable — the First Frame arrives every time and the Consecutive Frames sometimes never do, at somewhere between 25 % and 70 % per attempt. It is retried, and it is read once a minute from inside the sequential OBD poll loop so nothing else of ours is on the bus while it runs.
