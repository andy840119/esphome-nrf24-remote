# esphome-nrf24-remote

An [ESPHome](https://esphome.io) external component that turns an ESP32 plus a cheap
nRF24L01+ module into a clone of your proprietary 2.4 GHz remote controls (ceiling lights,
fans, and similar), so they can be controlled from Home Assistant.

> **Status: design draft.** This README describes the planned structure and YAML format.
> Nothing is implemented yet; the configuration below may still change.

## How it works

Many cheap 2.4 GHz remotes are not Bluetooth, Wi-Fi, or Zigbee. They use a small proprietary
radio chip (for example Panchip XN297) that sends a short packet every time a button is held.
The lamp or fan only checks that the packet looks right and carries the ID of the remote it was
paired with. There is no encryption or rolling code, so a radio that can send the same bytes in
the same on-air format can act as a second remote.

This component splits that job into layers:

1. **Radio** (`nrf24:`): drives the transceiver module over SPI and queues transmissions.
2. **Framing** (per remote, for example `xn297`): converts the packet into what the original chip
   puts on the air (sync word, bit order, scrambling, CRC), done in software.
3. **Remote** (`rf_remote:`): what one physical remote sends: its address, payload format,
   press types (click / hold), and buttons. Each button can optionally become a Home Assistant
   entity.

One radio module can emulate any number of remotes. Transmissions are queued and sent one at a
time without blocking the ESPHome main loop.

To find out what your remote sends, use a sniffer first. For XN297-based remotes, see
[UEV250-xn297-sniffer](https://github.com/andy840119/UEV250-xn297-sniffer) (nRF52840 firmware).
Receiving / learning directly with the nRF24 module is not planned for now; see
[Limitations](#limitations).

## Supported chips

The chip here means the **transceiver module connected to the ESP32**, not the chip inside the
original remote. All chips are listed by how much of the nRF24L01+ driver they can reuse, so new
chips can be added to the right group later.

### 1. nRF24L01+ and register-compatible clones

Same register map and on-air format. These use the `nrf24` radio as-is.

| Chip | Status | Notes |
|---|---|---|
| Nordic nRF24L01+ | Planned (primary target) | Reference chip. Most modules sold today are clones even when marked nRF24L01+. |
| Nordic nRF24L01 (non-plus) | Planned, untested | No 250 kbps mode. Fine for 1 / 2 Mbps remotes. |
| Si24R1 | Planned, untested | Common clone. Output power steps differ (up to +7 dBm). |

### 2. Partially compatible

nRF24-style chips that need extra initialisation or have register differences. They would reuse
most of the `nrf24` driver with a chip-specific option.

| Chip | Status | Notes |
|---|---|---|
| _(none yet)_ | | Candidates: Beken BK2423 / BK2425 (extra register bank), SE8R01. |

### 3. Other 2.4 GHz chips with a similar packet structure

Different register map, but the same idea (sync word, address, payload, CRC). Each would get its
own radio driver next to `nrf24`, and the framing / remote layers stay the same.

| Chip | Status | Notes |
|---|---|---|
| _(none yet)_ | | Candidates: Panchip XN297L, TI CC2500, AMICCOM A7105, LT8900 / PL1167. |

If most supported chips end up outside group 1, the project may be renamed.

## Repository layout

```
esphome-nrf24-remote/
├── components/
│   ├── nrf24/              # Radio driver: SPI, CE pin, init, non-blocking TX queue
│   └── rf_remote/          # Remotes, keys, press types, HA entities, actions
│       └── framing/        # On-air formats (xn297, ...)
├── remotes/                # Ready-made remote presets (ESPHome packages)
│   ├── README.md           # Naming rules and how to add a remote
│   ├── purposes.md         # Allowed purpose names (light, fan, ...)
│   └── xn297-light-UEV250.yaml
├── examples/               # Complete device configs
└── docs/                   # Protocol notes, wiring, design
```

`components/` and `docs/` are not created yet.

## Wiring

| nRF24L01+ pin | ESP32 (example) | Notes |
|---|---|---|
| VCC | 3V3 | **3.3 V only.** Add a 10–100 µF capacitor close to the module. |
| GND | GND | |
| SCK | GPIO18 | `spi: clk_pin` |
| MOSI | GPIO23 | `spi: mosi_pin` |
| MISO | GPIO19 | `spi: miso_pin` |
| CSN | GPIO5 | `nrf24: cs_pin` |
| CE | GPIO4 | `nrf24: ce_pin` |
| IRQ | not used | |

## Configuration

### Option A: use a preset and override a few values

Presets in [`remotes/`](remotes/) are [ESPHome packages](https://esphome.io/components/packages/).
They contain everything about a remote model; you only pass what differs for your remote
(usually its ID, and which radio to use).

```yaml
external_components:
  - source: github://andy840119/esphome-nrf24-remote

spi:
  clk_pin: GPIO18
  mosi_pin: GPIO23
  miso_pin: GPIO19

nrf24:
  id: radio
  cs_pin: GPIO5
  ce_pin: GPIO4

packages:
  living_room:
    url: https://github.com/andy840119/esphome-nrf24-remote
    files:
      - path: remotes/xn297-light-UEV250.yaml
        vars:
          remote_id: living_room_light
          name: Living room light
          radio_id: radio
          payload_prefix: "42 4B 72 00 07 4E 00"   # from your sniffer capture
```

Each preset documents its variables at the top of the file. To change something that is not a
variable, use `!extend` on the remote's ID, or `!remove` to drop an entity:

```yaml
rf_remote:
  - id: !extend living_room_light
    framing:
      channels: [8, 23]
```

### Option B: define your own remote

```yaml
rf_remote:
  - id: my_remote
    radio: radio                    # nrf24 id; optional when there is only one radio

    framing:                        # how bytes go on the air
      type: xn297
      address: CC:CC:CC:CC:CC       # 3-5 bytes
      data_rate: 1mbps              # 250kbps / 1mbps / 2mbps
      channels: [8]                 # the same frame is repeated on each channel
      scrambled: true               # xn297 only, default true

    payload:                        # what bytes are sent
      format: "42 4B 72 00 07 4E 00 {key} {seq} {sum}"
      frame_interval: 90ms          # time per frame; seq advances once per frame
      seq: { start: 0, step: 1, persist: false }
      checksum: { type: sum8, from: 0, to: 8 }   # sum8 / xor8 / none

    press_types:                    # each step: {key} = key code OR mask
      click:
        - { mask: 0x00, frames: 2 }
      hold:
        - { mask: 0x40, frames: 10 }
        - { mask: 0xC0, repeat: true }           # until duration ends / switch off

    keys:
      - id: power_on
        code: 0x00
        button: { name: Power on }               # HA button, sends "click"
      - id: up
        code: 0x06
        button: { name: Up }
        hold_button: { name: Up (hold), duration: 1.5s }
        hold_switch: { name: Up (continuous), max_duration: 10s }
      - id: night
        code: 0x05                               # no entity; use actions only
```

Placeholders in `payload.format`:

| Placeholder | Meaning |
|---|---|
| `{key}` | Key code OR the mask of the current press-type step |
| `{seq}` | Sequence counter, one byte |
| `{sum}` | Checksum as configured in `checksum` |

Entities per key (all optional):

| Option | Creates | Behaviour |
|---|---|---|
| `button` | ESPHome `button` | Sends `click` |
| `hold_button` | ESPHome `button` | Sends `hold` for a fixed `duration` |
| `hold_switch` | ESPHome `switch` | `hold` while on; turns itself off after `max_duration` |

Home Assistant buttons have no "release" event, which is why a true press-and-hold is modelled
as a fixed duration or as a switch.

### Actions and combined buttons

`rf_remote.send` can be used in any ESPHome automation, and it waits until the transmission is
done, so steps run in order:

```yaml
button:
  - platform: template
    name: Living room 30%
    on_press:
      - rf_remote.send: { remote: living_room_light, key: center }
      - rf_remote.send: { remote: living_room_light, key: down, press: hold, duration: 1.5s }
```

The same action is exposed to Home Assistant through the native API
(`esphome.<device>_rf_remote_send` with `remote`, `key`, `press`, `duration`).

## Limitations

- **Transmit only.** Some remotes (including the UEV250) send a long unmodulated carrier instead
  of a normal preamble. The nRF24 has a 32-byte receive limit, so the trick the nRF52840 sniffer
  uses to work around this is not possible. Use the sniffer to capture codes.
- One transmission at a time. Commands from several remotes are queued.
- Only remotes without encryption or rolling codes can be cloned.
- BLE remotes (common on newer ceiling lights) and Zigbee remotes are out of scope.

## License

To be decided.
