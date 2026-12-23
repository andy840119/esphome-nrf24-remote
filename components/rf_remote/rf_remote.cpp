#include "rf_remote.h"

#include <cstring>

#include "esphome/core/hal.h"
#include "esphome/core/log.h"
#include "xn297.h"

namespace esphome::rf_remote {

static const char *const TAG = "rf_remote";

/// Only send for this long per loop() call, so the main loop stays responsive.
static constexpr uint32_t SLICE_US = 3000;

namespace {

enum class Stage : uint8_t { START, LOOP, WAIT, END, DONE };

class SendJob : public RadioJob {
 public:
  SendJob(RfRemote *remote, const Command *command, uint32_t duration_ms, std::function<void()> &&done)
      : remote_(remote), command_(command), duration_ms_(duration_ms), done_(std::move(done)) {}

  bool run(RfRadio *radio, uint32_t now) override {
    if (!this->started_) {
      this->started_ = true;
      this->start_ms_ = now;
      radio->begin_tx(this->remote_->get_data_rate());
      this->stage_ = this->first_stage_();
      ESP_LOGD(TAG, "Sending '%s'%s", this->command_->id.c_str(), this->command_->hold ? " (hold)" : "");
    }
    if (this->stage_ == Stage::DONE)
      return false;

    if (this->stage_ == Stage::WAIT) {
      // Hold key without a loop phase: stay silent until the hold time is over.
      if (now - this->start_ms_ >= this->duration_ms_)
        this->stage_ = this->command_->end.enabled ? Stage::END : Stage::DONE;
      return this->stage_ != Stage::DONE;
    }

    if (!this->frame_active_) {
      this->remote_->build_packet(this->current_phase_().code, this->packet_);
      this->frame_start_ = now;
      this->frame_active_ = true;
    }

    const auto &channels = this->remote_->get_channels();
    const uint32_t interval = this->remote_->get_frame_interval();
    const uint32_t slice_start = micros();
    do {
      radio->transmit(channels[this->channel_index_], this->packet_.data, this->packet_.len);
      this->channel_index_ = (this->channel_index_ + 1) % channels.size();
    } while (micros() - slice_start < SLICE_US && millis() - this->frame_start_ < interval);

    if (millis() - this->frame_start_ >= interval) {
      this->frame_active_ = false;
      this->frames_++;
      this->remote_->advance_seq();
      this->next_stage_(millis());
    }
    return this->stage_ != Stage::DONE;
  }

  void finish() override {
    this->remote_->save_seq();
    if (this->done_)
      this->done_();
  }

 protected:
  Stage first_stage_() const {
    const Command &c = *this->command_;
    if (c.start.enabled)
      return Stage::START;
    if (c.loop.enabled)
      return Stage::LOOP;
    if (c.end.enabled)
      return Stage::WAIT;
    return Stage::DONE;
  }

  const Phase &current_phase_() const {
    switch (this->stage_) {
      case Stage::LOOP:
        return this->command_->loop;
      case Stage::END:
        return this->command_->end;
      default:
        return this->command_->start;
    }
  }

  void set_stage_(Stage stage) {
    this->stage_ = stage;
    this->frames_ = 0;
  }

  void next_stage_(uint32_t now) {
    const Command &c = *this->command_;
    const bool time_left = now - this->start_ms_ < this->duration_ms_;
    switch (this->stage_) {
      case Stage::START:
        if (this->frames_ < c.start.frames)
          return;
        if (!c.hold) {
          this->set_stage_(Stage::DONE);
        } else if (c.loop.enabled && time_left) {
          this->set_stage_(Stage::LOOP);
        } else if (!c.loop.enabled && c.end.enabled && time_left) {
          this->set_stage_(Stage::WAIT);
        } else {
          this->set_stage_(c.end.enabled ? Stage::END : Stage::DONE);
        }
        break;
      case Stage::LOOP:
        if (!time_left)
          this->set_stage_(c.end.enabled ? Stage::END : Stage::DONE);
        break;
      case Stage::END:
        if (this->frames_ >= c.end.frames)
          this->set_stage_(Stage::DONE);
        break;
      default:
        break;
    }
  }

  RfRemote *remote_;
  const Command *command_;
  uint32_t duration_ms_;
  std::function<void()> done_;

  bool started_{false};
  Stage stage_{Stage::START};
  uint32_t start_ms_{0};
  bool frame_active_{false};
  uint32_t frame_start_{0};
  uint16_t frames_{0};
  size_t channel_index_{0};
  Packet packet_;
};

}  // namespace

void RfRemote::setup() {
  if (this->seq_persist_) {
    this->seq_pref_ = global_preferences->make_preference<uint8_t>(this->persist_key_);
    uint8_t saved;
    if (this->seq_pref_.load(&saved))
      this->seq_ = saved;
  }
}

void RfRemote::dump_config() {
  ESP_LOGCONFIG(TAG, "RF remote:");
  char hex[32 * 3 + 1];
  if (this->framing_ == Framing::RAW) {
    ESP_LOGCONFIG(TAG, "  Framing: raw");
    ESP_LOGCONFIG(TAG, "  Sync: %s", format_hex_pretty_to(hex, this->sync_.data(), this->sync_.size(), ' '));
  } else {
    ESP_LOGCONFIG(TAG, "  Framing: XN297%s", this->scrambled_ ? " (scrambled)" : "");
    ESP_LOGCONFIG(TAG, "  Address: %s", format_hex_pretty_to(hex, this->address_.data(), this->address_.size(), ' '));
  }
  ESP_LOGCONFIG(TAG, "  Payload template: %s",
                format_hex_pretty_to(hex, this->payload_.data(), this->payload_.size(), ' '));
  ESP_LOGCONFIG(TAG, "  Channels: %u, frame interval: %" PRIu32 " ms, max hold: %" PRIu32 " ms",
                static_cast<unsigned>(this->channels_.size()), this->frame_interval_ms_, this->max_hold_ms_);
  for (const auto &c : this->commands_)
    ESP_LOGCONFIG(TAG, "  Command '%s'%s", c.id.c_str(), c.hold ? " (hold)" : "");
}

void RfRemote::add_key(const char *id, const std::vector<uint8_t> &code, uint16_t frames) {
  Command c;
  c.id = id;
  c.hold = false;
  c.start = {true, code, frames};
  this->commands_.push_back(std::move(c));
}

void RfRemote::add_hold_key(const char *id, const std::vector<uint8_t> &start_code, uint16_t start_frames,
                            const std::vector<uint8_t> &loop_code, const std::vector<uint8_t> &end_code,
                            uint16_t end_frames) {
  Command c;
  c.id = id;
  c.hold = true;
  c.start = {!start_code.empty(), start_code, start_frames};
  c.loop = {!loop_code.empty(), loop_code, 0};
  c.end = {!end_code.empty(), end_code, end_frames};
  this->commands_.push_back(std::move(c));
}

const Command *RfRemote::find_command(const std::string &id) const {
  for (const auto &c : this->commands_) {
    if (c.id == id)
      return &c;
  }
  return nullptr;
}

void RfRemote::send(const std::string &command, uint32_t duration_ms, std::function<void()> &&done) {
  const Command *c = this->find_command(command);
  if (c == nullptr || this->radio_ == nullptr || this->channels_.empty()) {
    ESP_LOGE(TAG, "Unknown command '%s'", command.c_str());
    if (done)
      done();
    return;
  }
  if (c->hold) {
    if (duration_ms == 0)
      ESP_LOGW(TAG, "Hold command '%s' sent without a duration", command.c_str());
    if (duration_ms > this->max_hold_ms_) {
      ESP_LOGW(TAG, "Hold time %" PRIu32 " ms limited to max_hold %" PRIu32 " ms", duration_ms, this->max_hold_ms_);
      duration_ms = this->max_hold_ms_;
    }
  }
  this->radio_->enqueue(std::make_unique<SendJob>(this, c, duration_ms, std::move(done)));
}

void RfRemote::build_packet(const std::vector<uint8_t> &code, Packet &out) const {
  uint8_t payload[32];
  const size_t n = this->payload_.size();
  std::memcpy(payload, this->payload_.data(), n);
  if (this->code_index_ >= 0)
    std::memcpy(payload + this->code_index_, code.data(), code.size());
  if (this->seq_index_ >= 0)
    payload[this->seq_index_] = this->seq_;
  if (this->sum_index_ >= 0) {
    uint8_t sum = 0;
    for (int i = this->checksum_from_; i <= this->checksum_to_; i++) {
      if (this->checksum_type_ == ChecksumType::XOR8) {
        sum ^= payload[i];
      } else {
        sum = static_cast<uint8_t>(sum + payload[i]);
      }
    }
    payload[this->sum_index_] = sum;
  }

  if (this->framing_ == Framing::RAW) {
    // The radio's 55 55 55 is the preamble; everything after it is sent as configured.
    std::memcpy(out.data, this->sync_.data(), this->sync_.size());
    std::memcpy(out.data + this->sync_.size(), payload, n);
    out.len = static_cast<uint8_t>(this->sync_.size() + n);
    return;
  }

  // XN297: the radio already sends 55 55 55; add two more 55 bytes as preamble for the XN297
  // receiver, then the XN297 sync word and the encoded packet. This is the frame layout the
  // nRF52840 sniffer's `send` command uses, which the UEV250 lamp accepts.
  int len = 0;
  out.data[len++] = 0x55;
  out.data[len++] = 0x55;
  for (uint8_t b : xn297::SYNC)
    out.data[len++] = b;
  len += xn297::encode(this->address_.data(), this->address_.size(), payload, n, this->scrambled_, out.data + len);
  out.len = static_cast<uint8_t>(len);
}

void RfRemote::save_seq() {
  if (this->seq_persist_)
    this->seq_pref_.save(&this->seq_);
}

}  // namespace esphome::rf_remote
