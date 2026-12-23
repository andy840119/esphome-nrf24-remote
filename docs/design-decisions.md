# Design decisions

Conclusions reached while designing this component (PR #1 and the discussion before it).
Each item says what was decided and why, so later changes do not undo it by accident.

## Scope

- **Sending is the main job; receiving is only for capturing.** `rf_remote_learner` captures simple
  remotes with the nRF24 (see [`capture-wizard.md`](capture-wizard.md)). The rest is captured with the
  nRF52840 sniffer in [UEV250-xn297-sniffer](https://github.com/andy840119/UEV250-xn297-sniffer).
- **Why the nRF24 cannot capture every remote:** the UEV250 remote sends a long unmodulated carrier instead of a
  `0101` preamble before the XN297 sync word, so a 1 Mbps receiver never locks. The sniffer works
  around it by receiving at 2 Mbps with sync `55 55 55`, capturing 160 bytes and decimating 2:1.
  The packet itself is short (20 bytes), but doubled it is 40 and the nRF24 stores at most 32 bytes, so
  this trick does not fit as is. The capture page tries it in sections (experimental, see
  [`capture-wizard.md`](capture-wizard.md)). Ordinary XN297
  transmitters with a normal preamble can be received by an nRF24 (DIY-Multiprotocol XN297Dump
  does this), and so can other formats with a normal preamble.
- **Out of scope:** 433 MHz OOK fixed-code remotes (EV1527, PT2262; ESPHome's built-in
  `remote_transmitter` already handles them), BLE remotes (use the ESP32's own Bluetooth), Zigbee
  remotes (802.15.4, not possible with nRF24), and remotes with encryption or rolling codes.
- Sub-GHz FSK packet radios (CC1101 and similar) fit the same model and could be added later as
  another radio block.

## Hardware facts

- The nRF24L01+ has no firmware to flash. The ESP32 configures it over SPI at every boot
  (channel, data rate, address width, CRC off) and loads payloads into its FIFO.
- Limits: 250 kbps / 1 Mbps / 2 Mbps; channels 2400–2525 MHz; 3–5 byte address; max 32-byte
  payload; hardware CRC only in Nordic format (must be off for XN297); no automatic hopping.
- Most modules sold as nRF24L01+ are clones (Si24R1 is common). Mostly compatible, different
  power steps. Recommend a 10–100 µF capacitor on VCC; unstable modules are usually a power issue.

## Layers and naming

- Three layers: radio block (hardware + TX queue) → framing (on-air format, e.g. `xn297`) →
  remote (`rf_remote`: payload, commands, entities).
- **Every block starts with `rf_remote`.** ESPHome component names are global, and an external
  component silently replaces any component with the same name, including built-in ones. A
  generic name such as `nrf24` could clash, so the radio block is `rf_remote_nrf24`, and future
  chips follow `rf_remote_<chip family>` (e.g. `rf_remote_cc2500`).
- Component names must be valid Python identifiers (cannot start with a digit).
- **Several radios are allowed, chosen by `radio:`.** The radio block may be a list, and `rf_remote` and
  `rf_remote_learner` take `radio: <id>`. With a single radio neither the id nor `radio:` is needed. With
  several, leaving `radio:` out is a configuration error (ESPHome checks this itself).

## XN297 framing

- Sync word `71 0F 55`, then address, payload and a CRC16, scrambled (whitening x^7 + x^3 + 1)
  and bit-reversed. The nRF24 sends this by using its own address field for the sync bytes and
  putting the rest, already scrambled and with the CRC computed in software, in the payload
  (the approach of DIY-Multiprotocol-TX-Module). That code is GPLv3, which is why this repository
  is GPL-3.0.

## Transmission

- **Non-blocking.** `rf_remote.send` must not busy-wait in the ESPHome main loop. Sends go into a
  queue that the radio works through in `loop()`. lindby-velua-rf-bridge blocks for the whole
  press (up to 5 s) and drops commands while busy; avoid both.
- A **frame** is one payload with one sequence number. During `frame_interval` (90 ms for the
  UEV250) the same frame is sent on every configured channel; then `{seq}` advances.
- One transmission at a time; commands from several remotes are queued.
- `rf_remote.send` waits until its transmission is done, so steps in an automation run in order.

## Commands

- Commands are grouped by type under `commands:` because each type sends differently. Types are
  kept separate on purpose, not merged into one format. More types (e.g. `sliders` sending an
  absolute value) are expected later as new lists.
- Not called `triggers`: in ESPHome a trigger is an automation hook (`on_press`, `on_value`).
- **`keys`** (short press): one `code`, sent for `frames` frames (default 2). No release signal.
- **`hold_keys`** (long press): optional `start`, `loop`, `end` phases, at least one required.
  Covers: start + loop (UEV250: `46` ×10 then `C6` until release), loop only (same code until
  release), start + end (press packet, then a release packet).
- Release behaviour differs by remote: no release packet (UEV250: packets just stop), a common
  release code, or a per-key release packet (lindby). Hence `end` is optional.
- The action parameter is `command:` (not `key:`), since later types are not keys.

## Hold duration

- Home Assistant buttons only have "pressed", never "released", so a true press-and-hold is not
  possible from HA (HomeKit is the same). A hold always runs for a fixed time.
- The duration is chosen by the caller, not the remote definition: `button: { duration: }` on a
  hold key, or the required `duration` of `rf_remote.send` for hold keys.
- `max_hold` (per remote, optional, default 10 s) caps every hold so a wrong value cannot keep the
  radio busy. Per remote because a sensible limit depends on the product.
- A switch entity ("hold while on") was considered and dropped as confusing.

## Home Assistant entities

- Entities are opt-in per command: `button:` on a key or hold key. Hold keys create no entity
  unless asked.
- The `button:` option is defined by this component but creates a standard ESPHome `button`.
- **Sub-devices** (ESPHome 2025.7+): `rf_remote` takes an optional `device_id`, applied to every
  entity of that remote, so several remotes on one ESP32 show up as separate HA devices. It is
  optional and empty by default; presets take it as a variable and must not force a sub-device.
  An empty string must be treated as "not set" by the schema.
- Combined actions (e.g. reset then dim) are plain ESPHome `button: platform: template` with
  `on_press:` steps calling `rf_remote.send`. Each step names its `remote`, so one button can
  control several remotes.
- There is no serial console for commands in ESPHome. Debugging goes through the logger; manual
  testing through API actions and buttons.
- No API action is registered automatically. Users add `api: actions:` that call
  `rf_remote.send` (`command` and `duration` are templatable), which keeps the API surface explicit.
- Sub-devices need `relation: via` (ESPHome requires a relation; `via` means a separate device
  reached through this node, which matches an RF-controlled light).
- XN297 on nRF24: the radio's TX address is `55 55 55` with CRC off; the payload starts with
  `55 55 71 0F 55` followed by the scrambled XN297 address, payload and CRC. Same layout as the
  sniffer's verified `send` command, so the receiver sees a normal preamble and sync word.

## Presets

- Presets in `remotes/` are ESPHome packages with `defaults:` variables. Users override variables
  and use `!extend` / `!remove` for anything else.
- File naming `<ic>-<purpose>-<model>.yaml`; `<ic>` is the original remote's protocol (= the
  framing type), `<purpose>` must be listed in `remotes/purposes.md`.
- Hold keys are named `<key>_hold`.
- Values that can differ per remote (`address` or `sync`, `payload_prefix`) are set in the user's
  configuration and have no default in new presets. A default would be the ID of whoever captured the
  remote, and forgetting the variable would give a remote that silently does nothing.
- The capture page writes presets in this form, so users can submit what they captured.
- Channels are part of the preset (same for every remote of a model); users should not need to
  change them.

## UEV250 facts and open questions

- Everlight UEV250 ceiling light, remote chip Panchip PAN125C5V. XN297 normal mode, scrambled,
  1 Mbps, address `CC CC CC CC CC`, 10-byte payload: `42 4B 72 00 07 4E 00` + key + seq + sum8.
- Key byte: low 6 bits = button, high 2 bits `00` short / `40` long detected / `C0` holding.
  Night light and center react only once to a long press.
- Sending from the nRF52840 sniffer controls the lamp, so the lamp does not check the sequence.
- Open: whether address and the 7 prefix bytes differ between remotes of this model (needs a
  second remote), which channels the lamp listens on (ch 8 is the strongest), and whether nRF24
  sending works (not tested yet).

## Documentation style

- The whole repository is in English.
- README: basics and important concepts only. Examples: complete parameter reference, with
  optional parameters shown commented out.
- Comment YAML blocks that are not obvious with "ESPHome built-in" or "This component"; do not
  comment obvious ESPHome blocks (`wifi`, `api`, `logger`, ...).
