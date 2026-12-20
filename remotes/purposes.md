# Purposes

The `<purpose>` part of a preset file name must be one of the values below. This keeps names
consistent, for example so that one file is not called `lamp` and another `light`.

To add a purpose, add a row to this table in the same pull request as the first preset that
uses it.

| Purpose | Use for | Examples |
|---|---|---|
| `light` | Lights with one function: on/off, brightness, colour temperature, colour | Ceiling lights, LED panels, bulbs |
| `fan` | Fans without a light | Ceiling fans, standing fans |
| `fan-light` | One remote that controls both a fan and its light | Ceiling fans with a built-in light |
| `curtain` | Motorised curtains, blinds, shades | Curtain motors, roller blinds |
| `switch` | Relays and wall switches that only turn something on or off | Wireless wall switches, relay boxes |
| `heater` | Heaters and bathroom heaters (暖風機) | Bathroom heaters, panel heaters |
| `multi` | One remote for several unrelated devices | Universal remotes from the same brand |

Rules:

- Lowercase, words separated by `-`.
- Describe what the remote controls, not its shape (`light`, not `round-remote`).
- If none fits, propose a new one instead of reusing a close match.
