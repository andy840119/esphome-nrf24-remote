#include "xn297.h"

namespace esphome::rf_remote::xn297 {

// Whitening polynomial x^7 + x^3 + 1 with seed 0x71: first 32 bits of the sequence.
static constexpr uint32_t SCRAMBLE_SEED = 0xE3B14BE0u;

static uint8_t bit_reverse(uint8_t b) {
  uint8_t o = 0;
  for (int i = 0; i < 8; i++) {
    o = static_cast<uint8_t>((o << 1) | (b & 1));
    b >>= 1;
  }
  return o;
}

static uint16_t crc16_update(uint16_t crc, uint8_t a) {
  crc ^= static_cast<uint16_t>(a) << 8;
  for (int i = 0; i < 8; i++) {
    if (crc & 0x8000) {
      crc = static_cast<uint16_t>((crc << 1) ^ 0x1021);
    } else {
      crc = static_cast<uint16_t>(crc << 1);
    }
  }
  return crc;
}

int encode(const uint8_t *addr, uint8_t addr_len, const uint8_t *payload, uint8_t len, bool scrambled,
           uint8_t *out) {
  uint32_t lfsr = scrambled ? SCRAMBLE_SEED : 0;
  uint16_t crc = 0xFFFF;
  int n = 0;
  for (int i = 0; i < addr_len + len; i++) {
    uint8_t b = i < addr_len ? addr[addr_len - 1 - i] : bit_reverse(payload[i - addr_len]);
    crc = crc16_update(crc, b);
    uint8_t s = static_cast<uint8_t>(lfsr >> 24);
    lfsr = (lfsr << 8) | static_cast<uint32_t>(static_cast<uint8_t>(s ^ (lfsr >> 8))) << 4;
    out[n++] = b ^ s;
  }
  uint16_t c = static_cast<uint16_t>(~crc ^ (lfsr >> 16));
  out[n++] = static_cast<uint8_t>(c >> 8);
  out[n++] = static_cast<uint8_t>(c);
  return n;
}

}  // namespace esphome::rf_remote::xn297
