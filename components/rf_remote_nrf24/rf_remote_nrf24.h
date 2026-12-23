#pragma once

#include "esphome/components/rf_remote/rf_radio.h"
#include "esphome/components/spi/spi.h"
#include "esphome/core/hal.h"

namespace esphome::rf_remote_nrf24 {

/// nRF24L01(+) and register-compatible clones, used as a transmitter, and as a receiver by rf_remote_learner.
///
/// The chip has no firmware: setup() writes its registers over SPI. Every packet is sent with
/// the 3-byte address 55 55 55, no hardware CRC, no auto-ack and a static payload, so the bytes
/// on the air are: preamble, 55 55 55, then exactly the data given to transmit().
class RfRemoteNrf24 : public rf_remote::RfRadio,
                      public spi::SPIDevice<spi::BIT_ORDER_MSB_FIRST, spi::CLOCK_POLARITY_LOW,
                                            spi::CLOCK_PHASE_LEADING, spi::DATA_RATE_4MHZ> {
 public:
  void setup() override;
  void dump_config() override;

  void set_ce_pin(GPIOPin *pin) { this->ce_pin_ = pin; }
  /// 0 = -18 dBm (min) ... 3 = 0 dBm (max) on a genuine nRF24L01+.
  void set_pa_level(uint8_t level) { this->pa_level_ = level & 0x03; }

  const char *chip_name() const override { return "nRF24L01+"; }
  bool begin_tx(rf_remote::DataRate rate) override;
  bool transmit(uint8_t channel, const uint8_t *data, uint8_t len) override;
  void end_tx() override;
  uint8_t max_packet_size() const override { return 32; }

  bool start_rx(const rf_remote::RxConfig &config) override;
  bool read_rx(uint8_t *data) override;
  bool detect_signal(uint8_t channel) override;
  void stop_rx() override;

 protected:
  uint8_t read_register_(uint8_t reg);
  void write_register_(uint8_t reg, uint8_t value);
  void write_register_(uint8_t reg, const uint8_t *data, uint8_t len);
  void command_(uint8_t cmd);
  void configure_tx_();
  uint8_t rf_setup_value_(rf_remote::DataRate rate) const;

  GPIOPin *ce_pin_{nullptr};
  uint8_t pa_level_{3};
  uint32_t tx_ok_{0};
  uint32_t tx_timeout_{0};
};

}  // namespace esphome::rf_remote_nrf24
