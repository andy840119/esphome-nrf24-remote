# Notes for agents working on this repository

Read [`docs/design-decisions.md`](docs/design-decisions.md) before changing anything. It records
the conclusions behind the current design; do not reverse them without asking the owner.

## Working rules

- Everything in the repository is written in English (code, comments, docs, commit messages).
  The owner may talk to you in Traditional Chinese.
- Design changes go through a pull request first. The owner reviews with inline comments; answer
  every comment on its thread and resolve the ones you addressed. Do not start implementing a
  design that has not been reviewed.
- One logical change per commit, with a message that says why.
- When a discussion reaches a conclusion that is not obvious from the code, add it to
  `docs/design-decisions.md` in the same pull request.
- Keep README short (basics only); put full parameter references in `examples/`.

## Status

First implementation in `components/rf_remote` (core, XN297 framing, TX queue, button, action)
and `components/rf_remote_nrf24` (radio driver). It compiles with ESPHome 2026.12 on ESP32-C3
(ESP-IDF). Not yet verified on hardware.

`components/rf_remote_learner` is the capture page. Its analysis runs in the browser; after changing
`analysis.js` or `presets.js`, run `node tests/learner/test_analysis.js` and `node tests/learner/test_presets.js`.
Receiving is verified on hardware with the UEV250 only.

## Related repositories

- [UEV250-xn297-sniffer](https://github.com/andy840119/UEV250-xn297-sniffer): nRF52840 sniffer
  firmware and the UEV250 protocol analysis. Source of all UEV250 values.
- [DIY-Multiprotocol-TX-Module](https://github.com/pascallanger/DIY-Multiprotocol-TX-Module):
  reference for XN297 emulation on nRF24L01 (GPLv3).
- [lindby-velua-rf-bridge](https://github.com/HenrikBiscuit/lindby-velua-rf-bridge): example of a
  2.4 GHz remote clone as an ESPHome external component (CC2500).
