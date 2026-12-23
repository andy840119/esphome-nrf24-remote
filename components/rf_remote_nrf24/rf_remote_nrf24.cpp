#include "rf_remote_nrf24.h"

#include "esphome/core/log.h"

namespace esphome::rf_remote_nrf24 {

static const char *const TAG = "rf_remote_nrf24";

// Commands
static constexpr uint8_t CMD_R_REGISTER = 0x00;
static constexpr uint8_t CMD_W_REGISTER = 0x20;
static constexpr uint8_t CMD_R_RX_PAYLOAD = 0x61;
static constexpr uint8_t CMD_W_TX_PAYLOAD = 0xA0;
static constexpr uint8_t CMD_FLUSH_TX = 0xE1;
static constexpr uint8_t CMD_FLUSH_RX = 0xE2;

// Registers
static constexpr uint8_t REG_CONFIG = 0x00;
static constexpr uint8_t REG_EN_AA = 0x01;
static constexpr uint8_t REG_EN_RXADDR = 0x02;
static constexpr uint8_t REG_SETUP_AW = 0x03;
static constexpr uint8_t REG_SETUP_RETR = 0x04;
static constexpr uint8_t REG_RF_CH = 0x05;
static constexpr uint8_t REG_RF_SETUP = 0x06;
static constexpr uint8_t REG_STATUS = 0x07;
static constexpr uint8_t REG_RPD = 0x09;
static constexpr uint8_t REG_RX_ADDR_P0 = 0x0A;
static constexpr uint8_t REG_TX_ADDR = 0x10;
static constexpr uint8_t REG_RX_PW_P0 = 0x11;
static constexpr uint8_t REG_FIFO_STATUS = 0x17;
static constexpr uint8_t REG_DYNPD = 0x1C;
static constexpr uint8_t REG_FEATURE = 0x1D;

// CONFIG: power up, transmitter, CRC off, IRQs masked (the IRQ pin is not used).
static constexpr uint8_t CONFIG_TX = 0x70 | 0x02;
static constexpr uint8_t CONFIG_RX = CONFIG_TX | 0x01;
static constexpr uint8_t STATUS_RX_DR = 0x40;
static constexpr uint8_t STATUS_TX_DS = 0x20;
static constexpr uint8_t STATUS_MAX_RT = 0x10;
static constexpr uint8_t STATUS_CLEAR = 0x70;

static constexpr uint8_t SYNC_ADDR[3] = {0x55, 0x55, 0x55};
// Settling (130 us) + up to 32+3+1 bytes at 250 kbps is about 1.3 ms; allow some margin.
static constexpr uint32_t TX_TIMEOUT_US = 2500;

uint8_t RfRemoteNrf24::read_register_(uint8_t reg) {
  this->enable();
  this->write_byte(CMD_R_REGISTER | reg);
  uint8_t value = this->read_byte();
  this->disable();
  return value;
}

void RfRemoteNrf24::write_register_(uint8_t reg, uint8_t value) {
  this->enable();
  this->write_byte(CMD_W_REGISTER | reg);
  this->write_byte(value);
  this->disable();
}

void RfRemoteNrf24::write_register_(uint8_t reg, const uint8_t *data, uint8_t len) {
  this->enable();
  this->write_byte(CMD_W_REGISTER | reg);
  this->write_array(data, len);
  this->disable();
}

void RfRemoteNrf24::command_(uint8_t cmd) {
  this->enable();
  this->write_byte(cmd);
  this->disable();
}

uint8_t RfRemoteNrf24::rf_setup_value_(rf_remote::DataRate rate) const {
  uint8_t value = static_cast<uint8_t>(this->pa_level_ << 1);
  switch (rate) {
    case rf_remote::DataRate::RATE_250KBPS:
      value |= 0x20;  // RF_DR_LOW
      break;
    case rf_remote::DataRate::RATE_2MBPS:
      value |= 0x08;  // RF_DR_HIGH
      break;
    default:
      break;
  }
  return value;
}

void RfRemoteNrf24::setup() {
  this->spi_setup();
  this->ce_pin_->setup();
  this->ce_pin_->digital_write(false);
  delay(5);  // power-on reset

  this->configure_tx_();

  // A missing or badly wired module reads back 0x00 or 0xFF.
  if (this->read_register_(REG_SETUP_AW) != 0x01 || this->read_register_(REG_RF_CH) != 8) {
    ESP_LOGE(TAG, "nRF24L01 not found, check wiring and power");
    this->mark_failed();
    return;
  }

  this->write_register_(REG_CONFIG, CONFIG_TX);
  delay(2);  // power down -> standby takes 1.5 ms
}

void RfRemoteNrf24::configure_tx_() {
  this->write_register_(REG_CONFIG, 0x00);  // power down while configuring
  this->write_register_(REG_EN_AA, 0x00);
  this->write_register_(REG_EN_RXADDR, 0x00);
  this->write_register_(REG_SETUP_AW, 0x01);  // 3-byte address
  this->write_register_(REG_SETUP_RETR, 0x00);
  this->write_register_(REG_RF_CH, 8);
  this->write_register_(REG_RF_SETUP, this->rf_setup_value_(rf_remote::DataRate::RATE_1MBPS));
  this->write_register_(REG_DYNPD, 0x00);
  this->write_register_(REG_FEATURE, 0x00);
  this->write_register_(REG_TX_ADDR, SYNC_ADDR, sizeof(SYNC_ADDR));
  this->write_register_(REG_STATUS, STATUS_CLEAR);
  this->command_(CMD_FLUSH_TX);
  this->command_(CMD_FLUSH_RX);
}

void RfRemoteNrf24::dump_config() {
  ESP_LOGCONFIG(TAG, "nRF24L01 radio:");
  LOG_PIN("  CS Pin: ", this->cs_);
  LOG_PIN("  CE Pin: ", this->ce_pin_);
  ESP_LOGCONFIG(TAG, "  PA level: %u (0 = min, 3 = max)", this->pa_level_);
  if (this->is_failed())
    ESP_LOGE(TAG, "  Module not found");
}

bool RfRemoteNrf24::begin_tx(rf_remote::DataRate rate) {
  this->write_register_(REG_RF_SETUP, this->rf_setup_value_(rate));
  return true;
}

bool RfRemoteNrf24::transmit(uint8_t channel, const uint8_t *data, uint8_t len) {
  if (len > 32)
    len = 32;
  this->ce_pin_->digital_write(false);
  this->write_register_(REG_RF_CH, channel & 0x7F);
  this->write_register_(REG_STATUS, STATUS_CLEAR);
  this->command_(CMD_FLUSH_TX);
  this->enable();
  this->write_byte(CMD_W_TX_PAYLOAD);
  this->write_array(data, len);
  this->disable();

  // A CE pulse of at least 10 us starts one transmission, then the chip returns to standby.
  this->ce_pin_->digital_write(true);
  delayMicroseconds(15);
  this->ce_pin_->digital_write(false);

  const uint32_t start = micros();
  while (micros() - start < TX_TIMEOUT_US) {
    uint8_t status = this->read_register_(REG_STATUS);
    if (status & (STATUS_TX_DS | STATUS_MAX_RT)) {
      this->tx_ok_++;
      return true;
    }
  }
  this->tx_timeout_++;
  if ((this->tx_timeout_ & 0x3FF) == 1)
    ESP_LOGW(TAG, "Transmit timeout (%" PRIu32 " so far)", this->tx_timeout_);
  return false;
}

void RfRemoteNrf24::end_tx() {
  this->ce_pin_->digital_write(false);
  ESP_LOGV(TAG, "Sent %" PRIu32 " packets, %" PRIu32 " timeouts", this->tx_ok_, this->tx_timeout_);
}

bool RfRemoteNrf24::start_rx(const rf_remote::RxConfig &config) {
  if (config.address_len < 2 || config.address_len > 5)
    return false;
  uint8_t address[5];
  for (uint8_t i = 0; i < config.address_len; i++)
    address[i] = config.address[config.address_len - 1 - i];  // the chip takes the last on-air byte first

  this->ce_pin_->digital_write(false);
  this->write_register_(REG_EN_RXADDR, 0x01);
  // 2 bytes (value 0) is not in the datasheet, but works and is how unknown remotes are found.
  this->write_register_(REG_SETUP_AW, config.address_len - 2);
  this->write_register_(REG_RX_ADDR_P0, address, config.address_len);
  this->write_register_(REG_RX_PW_P0, RX_SIZE);
  this->write_register_(REG_RF_CH, config.channel & 0x7F);
  this->write_register_(REG_RF_SETUP, this->rf_setup_value_(config.rate));
  this->write_register_(REG_STATUS, STATUS_CLEAR);
  this->command_(CMD_FLUSH_RX);
  this->write_register_(REG_CONFIG, CONFIG_RX);
  this->ce_pin_->digital_write(true);
  return true;
}

bool RfRemoteNrf24::read_rx(uint8_t *data) {
  if (this->read_register_(REG_FIFO_STATUS) & 0x01)  // RX FIFO empty
    return false;
  this->enable();
  this->write_byte(CMD_R_RX_PAYLOAD);
  this->read_array(data, RX_SIZE);
  this->disable();
  this->write_register_(REG_STATUS, STATUS_RX_DR);
  return true;
}

bool RfRemoteNrf24::detect_signal(uint8_t channel) {
  this->ce_pin_->digital_write(false);
  this->write_register_(REG_CONFIG, CONFIG_RX);
  this->write_register_(REG_RF_CH, channel & 0x7F);
  this->ce_pin_->digital_write(true);
  delayMicroseconds(200);  // 130 us settling + 40 us for the power detector
  // The detector latches when CE goes low, so read it after that.
  this->ce_pin_->digital_write(false);
  return this->read_register_(REG_RPD) & 0x01;
}

void RfRemoteNrf24::stop_rx() {
  this->ce_pin_->digital_write(false);
  this->configure_tx_();
  this->write_register_(REG_CONFIG, CONFIG_TX);
  delay(2);  // power down -> standby takes 1.5 ms
}

}  // namespace esphome::rf_remote_nrf24
