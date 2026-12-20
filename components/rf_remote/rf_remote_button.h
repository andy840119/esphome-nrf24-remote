#pragma once

#include <string>

#include "esphome/components/button/button.h"
#include "rf_remote.h"

namespace esphome::rf_remote {

/// Home Assistant button created by `button:` inside a key or hold key.
class RfRemoteButton : public button::Button {
 public:
  void set_remote(RfRemote *remote) { this->remote_ = remote; }
  void set_command(const char *command) { this->command_ = command; }
  void set_duration(uint32_t ms) { this->duration_ms_ = ms; }

 protected:
  void press_action() override { this->remote_->send(this->command_, this->duration_ms_); }

  RfRemote *remote_{nullptr};
  std::string command_;
  uint32_t duration_ms_{0};
};

}  // namespace esphome::rf_remote
