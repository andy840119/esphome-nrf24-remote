#include "rf_radio.h"

#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace esphome::rf_remote {

static const char *const TAG = "rf_remote.radio";

void RfRadio::enqueue(std::unique_ptr<RadioJob> job) {
  if (this->is_failed()) {
    ESP_LOGW(TAG, "Radio not available, command dropped");
    job->finish();
    return;
  }
  if (this->queue_.size() >= MAX_QUEUE) {
    ESP_LOGW(TAG, "Transmit queue full, command dropped");
    job->finish();
    return;
  }
  this->queue_.push_back(std::move(job));
  this->high_freq_.start();
}

void RfRadio::loop() {
  if (!this->current_) {
    if (this->queue_.empty()) {
      this->high_freq_.stop();
      return;
    }
    this->current_ = std::move(this->queue_.front());
    this->queue_.pop_front();
  }
  if (!this->current_->run(this, millis())) {
    this->end_tx();
    auto job = std::move(this->current_);
    job->finish();
  }
}

}  // namespace esphome::rf_remote
