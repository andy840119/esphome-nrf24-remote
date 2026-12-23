# esphome-nrf24-remote

An [ESPHome](https://esphome.io) external component that turns an ESP32 plus a cheap
nRF24L01+ module into a clone of your proprietary 2.4 GHz remote controls (ceiling lights,
fans, and similar), so they can be controlled from Home Assistant.

> **Status: early implementation.** The component compiles with ESPHome 2026.12 (ESP32-C3,
> ESP-IDF) but has not been tested on real hardware yet. The configuration may still change.

## How it works

Many cheap 2.4 GHz remotes are not Bluetooth, Wi-Fi, or Zigbee. They use a small proprietary
radio chip (for example Panchip XN297) that sends a short packet every time a button is held.
The lamp or fan only checks that the packet looks right and carries the ID of the remote it was
paired with. There is no encryption or rolling code, so a radio that can send the same bytes in
the same on-air format can act as a second remote.

This component splits that job into layers:

1. **Radio** (`rf_remote_nrf24:`): drives the transceiver module over SPI and queues transmissions.
2. **Framing** (per remote, for example `xn297`): converts the packet into what the original chip
   puts on the air (sync word, bit order, scrambling, CRC), done in software.
3. **Remote** (`rf_remote:`): what one physical remote sends: its address, payload format,
   and its commands (short-press keys, long-press hold keys). Each command can optionally become
   a Home Assistant entity.

One radio module can emulate any number of remotes. Transmissions are queued and sent one at a
time without blocking the ESPHome main loop.

To find out what your remote sends, use the [capture page](#capture-your-remote). It only works
for simple remotes; for the others, use an nRF52840 sniffer such as
[UEV250-xn297-sniffer](https://github.com/andy840119/UEV250-xn297-sniffer).

## Supported chips

The chip here means the **transceiver module connected to the ESP32**, not the chip inside the
original remote. All chips are listed by how much of the nRF24L01+ driver they can reuse, so new
chips can be added to the right group later.

### 1. nRF24L01+ and register-compatible clones

Same register map and on-air format. These use the `rf_remote_nrf24` radio as-is.

| Chip | Status | Notes |
|---|---|---|
| Nordic nRF24L01+ | Planned (primary target) | Reference chip. Most modules sold today are clones even when marked nRF24L01+. |
| Nordic nRF24L01 (non-plus) | Planned, untested | No 250 kbps mode. Fine for 1 / 2 Mbps remotes. |
| Si24R1 | Planned, untested | Common clone. Output power steps differ (up to +7 dBm). |

### 2. Partially compatible

nRF24-style chips that need extra initialisation or have register differences. They would reuse
most of the `rf_remote_nrf24` driver with a chip-specific option.

| Chip | Status | Notes |
|---|---|---|
| _(none yet)_ | | Candidates: Beken BK2423 / BK2425 (extra register bank), SE8R01. |

### 3. Other 2.4 GHz chips with a similar packet structure

Different register map, but the same idea (sync word, address, payload, CRC). Each would get its
own radio driver next to `rf_remote_nrf24`, and the framing / remote layers stay the same.

| Chip | Status | Notes |
|---|---|---|
| _(none yet)_ | | Candidates: Panchip XN297L, TI CC2500, AMICCOM A7105, LT8900 / PL1167. |

If most supported chips end up outside group 1, the project may be renamed.

## Repository layout

```
esphome-nrf24-remote/
├── components/
│   ├── rf_remote_nrf24/    # Radio driver: SPI, CE pin, init, non-blocking TX queue
│   ├── rf_remote_learner/  # Optional web page that captures a remote and suggests its YAML
│   └── rf_remote/          # Remotes, commands, HA entities, actions
│       └── framing/        # On-air formats (xn297, ...)
├── remotes/                # Ready-made remote presets (ESPHome packages)
│   ├── README.md           # Naming rules and how to add a remote
│   ├── purposes.md         # Allowed purpose names (light, fan, ...)
│   └── xn297-light-UEV250.yaml
├── examples/               # Complete device configs
├── LICENSE                 # GPL-3.0
├── docs/
│   └── design-decisions.md # Why the design is the way it is
└── AGENTS.md               # Notes for coding agents
```

`components/` is not created yet.

## Wiring

| nRF24L01+ pin | ESP32 (example) | Notes |
|---|---|---|
| VCC | 3V3 | **3.3 V only.** Add a 10–100 µF capacitor close to the module. |
| GND | GND | |
| SCK | GPIO18 | `spi: clk_pin` |
| MOSI | GPIO23 | `spi: mosi_pin` |
| MISO | GPIO19 | `spi: miso_pin` |
| CSN | GPIO5 | `rf_remote_nrf24: cs_pin` |
| CE | GPIO4 | `rf_remote_nrf24: ce_pin` |
| IRQ | not used | |

## Configuration

In the YAML below, a comment says whether each block is **built into ESPHome** or **provided by
this component**.

### Option A: use a preset and override a few values

Presets in [`remotes/`](remotes/) are [ESPHome packages](https://esphome.io/components/packages/).
They contain everything about a remote model; you only pass what differs for your remote
(usually the ID bytes from your sniffer capture).

```yaml
esphome:
  name: rf-bridge
  devices:                        # ESPHome built-in sub-devices (2025.7+): with several remotes on
    - id: living_room_light_device   # one ESP32, give each its own Home Assistant device
      name: Light in the living room
      relation: via               # required: a separate device reached through this ESP32

external_components:              # ESPHome built-in: load this component from GitHub
  - source: github://andy840119/esphome-nrf24-remote

spi:                              # ESPHome built-in: the SPI bus the radio module is wired to
  clk_pin: GPIO18
  mosi_pin: GPIO23
  miso_pin: GPIO19

rf_remote_nrf24:                  # This component: the radio module. The block name is
  cs_pin: GPIO5                   # rf_remote_<chip family>; nrf24 also covers the
  ce_pin: GPIO4                   # register-compatible clones (see Supported chips). Other chip
                                  # families get their own block, e.g. `rf_remote_cc2500:`.

packages:                         # ESPHome built-in: include YAML files from outside this file,
  living_room:                    # here a preset from this repository on GitHub. The name
    url: https://github.com/andy840119/esphome-nrf24-remote   # (living_room) is free to choose.
    files:
      - path: remotes/xn297-light-UEV250.yaml
        vars:                     # Variables defined by xn297-light-UEV250.yaml. Each preset
          remote_id: living_room_light   # lists its own variables at the top of the file, and
          device_id: living_room_light_device   # they can differ between presets.
          payload_prefix: "42 4B 72 00 07 4E 00"   # from your sniffer capture
```

**One Home Assistant device per remote:** declare an ESPHome
[sub-device](https://esphome.io/blog/2025/07/16/esphome-2025-7/) (ESPHome 2025.7+) and pass its id
as the preset's `device_id` variable. All buttons of that remote then show up as their own device
in Home Assistant. `device_id` is optional; without it, the buttons of every remote are mixed
together under the ESP32.

**Why the radio block is called `rf_remote_nrf24` and not `nrf24`:** ESPHome component names are
global, and an external component replaces any other component with the same name, including a
built-in one. A generic name like `nrf24` could clash with another library, so every block of
this component starts with `rf_remote`.

**Why there is no `id` on `rf_remote_nrf24`:** a remote finds the radio automatically when the
device has only one, which is the normal case.
If the device has more than one radio module, give each an `id` and choose one with `radio:`:

```yaml
rf_remote_nrf24:
  - id: radio_a
    cs_pin: GPIO5
    ce_pin: GPIO4
  - id: radio_b
    cs_pin: GPIO17
    ce_pin: GPIO16

rf_remote:
  - id: my_remote
    radio: radio_a                  # also available on rf_remote_learner
    # ...
```

To change something that is not a variable, use ESPHome's built-in `!extend` on the remote's ID,
or `!remove` to drop an entity:

```yaml
rf_remote:
  - id: !extend living_room_light
    framing:
      channels: [8, 23]
```

Full example: [`examples/uev250-ceiling-light-with-template.yaml`](examples/uev250-ceiling-light-with-template.yaml)

### Option B: define your own remote

Use this when your remote is not in [`remotes/`](remotes/).

```yaml
esphome:
  devices:                          # ESPHome built-in sub-devices: one Home Assistant device each
    - id: my_remote_device
      name: My remote
      relation: via

rf_remote:                          # This component: one entry per physical remote
  - id: my_remote
    device_id: my_remote_device     # optional: all entities of this remote go to that device.
                                    # Without it they are mixed in with the main ESPHome device.

    framing:                        # How bytes go on the air
      type: xn297
      address: CC:CC:CC:CC:CC       # 3-5 bytes
      data_rate: 1mbps              # 250kbps / 1mbps / 2mbps
      channels: [8]                 # the same frame is repeated on each channel
      scrambled: true               # xn297 only, default true

    payload:                        # What bytes are sent
      format: "42 4B 72 00 07 4E 00 {code} {seq} {sum}"
      frame_interval: 90ms          # time per frame; seq advances once per frame
      seq: { start: 0, step: 1, persist: false }
      checksum: { type: sum8, from: 0, to: 8 }   # sum8 / xor8 / none

    max_hold: 10s                   # optional safety limit for any hold on this remote (default 10s)

    commands:                       # what this remote can send, grouped by type
      keys:                           # Short presses: sent once
        - id: up
          code: 0x06                  # value of {code}
          frames: 2                   # optional, default 2
          button: { name: Up }        # optional: creates a Home Assistant button

      hold_keys:                      # Long presses: no Home Assistant entity unless asked for
        - id: up_hold                 # start / loop / end are each optional, at least one is needed
          start: { code: 0x46, frames: 10 }   # sent when the hold begins ("long press detected")
          loop:  { code: 0xC6 }               # sent again and again until the hold time is over
          # end: { code: 0x00, frames: 2 }    # sent when the hold ends, for remotes with a release signal
          button: { name: Up (hold), duration: 1.5s }   # optional: a button that holds for 1.5 s
```

Full example: [`examples/uev250-ceiling-light.yaml`](examples/uev250-ceiling-light.yaml)

Framing types:

| `type` | Options | What is sent |
|---|---|---|
| `xn297` | `address`, `scrambled` | XN297 sync word, address, payload and CRC |
| `raw` | `sync` | A preamble, the `sync` bytes and the payload, exactly as written (32 bytes at most) |

A `code` is one byte (`0x06`) or several (`"8B 30 5F"`). All codes of a remote have the same length.

Placeholders in `payload.format`:

| Placeholder | Meaning |
|---|---|
| `{code}` | The code of the key being sent (for hold keys: the `start`, `loop` or `end` code) |
| `{seq}` | Sequence counter, one byte |
| `{sum}` | Checksum as configured in `checksum` |

**Why commands are grouped by type:** each type sends differently. A key sends one command; a
hold key has start / loop / end phases. More types (for example a slider that sends an absolute
value) may be added later as new lists under `commands`.

**Why short and long presses are separate:** many remotes send different bytes for a
long press. The UEV250 sends `06` for a short press of "up", but `46` for about one second and
then `C6` until release for a long press:

```
KEY 06   short press
KEY 46   long press detected
KEY C6   still holding
```

Remotes signal a hold in different ways, which is why a hold key has three optional phases:

| Remote behaviour | Hold key |
|---|---|
| One code first, then another code until release (UEV250) | `start` + `loop` |
| The same code over and over until release | `loop` |
| One or two packets on press, a release packet on release | `start` + `end` |

How long to hold is decided by whoever sends the key, not by the remote definition: a `button:`
gets a `duration`, and `rf_remote.send` takes a `duration` (required for hold keys). Home
Assistant buttons only have a "pressed" event, never "released", so a hold always runs for a
fixed time. `max_hold` on the remote caps every hold, so a wrong value from an automation cannot
keep the radio busy.

The `button:` option inside a key is defined by this component. It creates a standard ESPHome
`button` entity, which shows up in Home Assistant like any other button.

### Actions and combined buttons

`rf_remote.send` (this component) can be used in any ESPHome automation. Every call names the
remote it sends to, so one button can control several remotes. It waits until the transmission
is done, so the steps run in order.

```yaml
button:                             # ESPHome built-in entity type
  - platform: template              # ESPHome built-in: a button whose action you write yourself
    name: Living room 30%
    device_id: living_room_light_device   # optional: show it on the remote's device
    on_press:                       # ESPHome built-in: runs the steps below in order
      - rf_remote.send: { remote: living_room_light, command: center }
      - rf_remote.send: { remote: living_room_light, command: down_hold, duration: 1.5s }

  - platform: template
    name: All lights off            # one button, two remotes
    on_press:
      - rf_remote.send: { remote: living_room_light, command: power_off }
      - rf_remote.send: { remote: bedroom_light, command: power_off }
```

`command` is the id of any key or hold key of that remote. `duration` is required for hold
keys and ignored for short keys. `command` and `duration` accept lambdas, so Home Assistant
automations can call any command through an ESPHome API action without creating buttons:

```yaml
api:
  actions:                          # ESPHome built-in: shows up as esphome.<device>_send_living_room
    - action: send_living_room
      variables: { command: string, duration_ms: int }
      then:
        - rf_remote.send:
            remote: living_room_light
            command: !lambda "return command;"
            duration: !lambda "return duration_ms;"
```

## Capture your remote

Add `rf_remote_learner:` to your configuration, install, and open `http://<device address>/learn`:

```yaml
spi:                                # ESPHome built-in: the SPI bus the radio module is wired to
  clk_pin: GPIO18
  mosi_pin: GPIO23
  miso_pin: GPIO19

rf_remote_nrf24:                    # This component: the radio module, also used for receiving
  # id: radio_a                     # Name of this radio. Only needed if there are several.
  cs_pin: GPIO5
  ce_pin: GPIO4
# With several radios, write a list instead and give each one an id:
# rf_remote_nrf24:
#   - id: radio_a
#     cs_pin: GPIO5
#     ce_pin: GPIO4
#   - id: radio_b
#     cs_pin: GPIO17
#     ce_pin: GPIO16

rf_remote_learner:                  # This component: turns the capture page on. Without this line
                                    # there is no page. Remove it when you are done: it uses memory,
                                    # and anyone on your network can open the page.
  # radio: radio_a                  # Which radio to capture with: an `id` from rf_remote_nrf24
                                    # above. Only needed if there are several. The page shows it.

# web_server:                       # ESPHome built-in, optional: the page works without it.
#   auth:                           # Add it to protect the page with a login.
#     username: admin
#     password: !secret web_password
```

The page only exists while the block is in your configuration. It guides you through five steps
and ends with the YAML for your remote:

1. Choose your remote from the list of [presets](remotes/). Then one key press is enough: the page reads
   your remote's address and prefix, lets you test the keys, and gives you the YAML that uses the preset.
   If it is not in the list, choose the chip in the remote, or "I don't know", and go on:
2. Find the channel, by comparing the air with and without a key held down. Skip this if you know it.
3. Find the data rate and the bytes every packet starts with.
4. Record a short and a long press of every key, and send each key as a test. If the packets look like a
   remote from the list, the page offers its key codes instead.
5. Copy the YAML. For a remote you recorded there are two kinds:
   - **Only for my configuration:** one `rf_remote:` block with everything in it.
   - **A preset to share:** a file for [`remotes/`](remotes/) that describes the model, plus an example
     that uses it. The address and prefix bytes can differ for every remote, so they are not in the
     preset; they stay in your configuration as `vars:`:

     ```yaml
     packages:
       remote_bedroom: !include
         file: xn297-light-UEV250.yaml            # the preset from the page, saved next to this file
         vars:
           remote_id: remote_bedroom
           address: "CC:CC:CC:CC:CC"              # your remote
           payload_prefix: "42 4B 72 00 07 4E 00"   # your remote
     ```

     The page has a link that opens the preset as a new file on GitHub, so others can use it too. See
     [Adding a remote](remotes/README.md#adding-a-remote).

**It is for simple remotes only:** packets of 32 bytes at most that start with a normal preamble.
XN297 remotes that send a long carrier first (the UEV250 is one) are tried in an experimental way.
Those and remotes with longer packets may need a microcontroller such as the nRF52840; see
[UEV250-xn297-sniffer](https://github.com/andy840119/UEV250-xn297-sniffer).

Anyone on your network can open the page and transmit with it, unless ESPHome's `web_server:` is
configured with `auth:`. How it works: [`docs/capture-wizard.md`](docs/capture-wizard.md).

The list comes from this repository. Your browser loads it from GitHub, so a new preset shows up without
installing again. Without internet the page still works, but has no list.

## Limitations

- The device cannot tell whether a lamp or fan reacted: these remotes only send, nothing answers.
- One transmission at a time. Commands from several remotes are queued.
- Only remotes without encryption or rolling codes can be cloned.
- BLE remotes (common on newer ceiling lights) and Zigbee remotes are out of scope.

## Credits

- [UEV250-xn297-sniffer](https://github.com/andy840119/UEV250-xn297-sniffer): the nRF52840
  sniffer and the UEV250 protocol analysis this project is based on.
- [lindby-velua-rf-bridge](https://github.com/HenrikBiscuit/lindby-velua-rf-bridge): reference
  for structuring a 2.4 GHz remote clone as an ESPHome external component.

## License

[GPL-3.0](LICENSE)
