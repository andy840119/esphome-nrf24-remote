# Remote presets

Each file in this folder describes one remote model as an
[ESPHome package](https://esphome.io/components/packages/). Users include the file and only
override what differs for their own remote. See [Option A](../README.md#option-a-use-a-preset-and-override-a-few-values)
in the main README for how to use a preset.

## Available presets

| File | Product | Remote chip | Status |
|---|---|---|---|
| [`xn297-light-UEV250.yaml`](xn297-light-UEV250.yaml) | Everlight (億光) UEV250 ceiling light | Panchip PAN125C5V (XN297) | Captured, sending verified with the nRF52840 sniffer; not yet tested with nRF24 |

The [capture page](../README.md#capture-your-remote) offers every preset in this folder on the `main` branch.

## Naming

```
<ic>-<purpose>-<model>.yaml
```

| Part | Meaning | Example |
|---|---|---|
| `<ic>` | The on-air protocol family of the **original remote**, which is also the `framing.type` value (`raw` if the protocol is unknown). Lowercase. Not the module connected to the ESP32. | `xn297` |
| `<purpose>` | What the remote controls. Must be listed in [`purposes.md`](purposes.md). | `light` |
| `<model>` | Product model as printed on the product or box, keeping its original letters and case. Use `-` instead of spaces. | `UEV250` |

Example: `xn297-light-UEV250.yaml`.

If two brands use the same model number, put the brand before the model: `xn297-light-Everlight-UEV250.yaml`.
If the product has no model number, use `<brand>-<short name>` instead, for example `xn297-fan-Acme-ceiling52`.

## Adding a remote

**With the capture page** (simple remotes):

1. Capture the remote with the [capture page](../README.md#capture-your-remote). In its last step choose
   "A preset to share" and fill in what it controls, the brand and the model.
2. Save the preset next to your configuration and try it with the second block the page shows. Your
   remote's address and prefix are in that block, not in the preset. Leave them out of the pull request.
3. Follow "Propose it on GitHub" on the page. Before you submit, fill in the header comment and rename
   the keys to the [shared names](#shared-command-names) where they fit.
4. Add a row to the table above in the same pull request.

**By hand** (all other remotes):

1. **Capture the remote.** XN297 remotes: use
   [UEV250-xn297-sniffer](https://github.com/andy840119/UEV250-xn297-sniffer): run `learn`, press
   every button with both a short and a long press, then `export`. Write down:
   - address, payload length and the fixed payload bytes
   - which byte is the key code, the sequence number and the checksum
   - the key code of every button for a short press, and the codes sent during a long press
   - the channels the remote uses and the time between sequence numbers
2. **Copy an existing preset** with the same `<ic>` and rename it by the rules above.
3. **Fill in the header comment**: product, where it is sold, remote chip, what is confirmed and
   what is a guess, and the list of variables.
4. **Put per-remote values in variables** (`defaults:`), and everything that is the same for
   every remote of this model in the body. If you only have one remote, you cannot know which
   bytes are per-remote; say so in the header and make the ID bytes a variable. Give such a
   variable no default, so a user who forgets it gets an error instead of a remote that does nothing.
5. **Use the shared key names** below where they fit, so automations read the same across
   presets.
6. **Test** with an ESP32 + nRF24 module: every key and every hold key. Record the result in the
   status column above.
7. Open a pull request that adds the file and a row to the table above (and to
   [`purposes.md`](purposes.md) if you need a new purpose).

### Shared command names

| Key id | Meaning |
|---|---|
| `power_on`, `power_off`, `power_toggle` | Power |
| `night` | Night light |
| `brightness_up`, `brightness_down` | Brightness |
| `warmer`, `cooler` | Colour temperature |
| `up`, `down`, `left`, `right`, `center` | Direction pad, when the function is not printed on the remote |
| `speed_1` … `speed_n`, `speed_up`, `speed_down` | Fan speed |
| `timer` | Timer |
| `<key>_hold` | Long press of `<key>`, in `commands.hold_keys` (e.g. `up_hold`) |

Use lowercase with `_` for anything else, and describe what the button does when it is known.

### Variables every preset should accept

| Variable | Meaning |
|---|---|
| `remote_id` | ESPHome id of this remote |
| `name_prefix` | Text in front of entity names in Home Assistant (default: none) |
| `device_id` | ESPHome sub-device for this remote (default: none) |

Variables for the values that differ per remote, without a default:

| Variable | Meaning |
|---|---|
| `payload_prefix` | Payload bytes before the key code |
| `address` | Address, for `xn297` framing |
| `sync` | First bytes on the air, for `raw` framing |

`xn297-light-UEV250.yaml` is older and still has defaults for `address` and `payload_prefix`.
