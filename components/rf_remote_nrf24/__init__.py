"""rf_remote_nrf24: nRF24L01(+) radio module for rf_remote."""

from esphome import pins
import esphome.codegen as cg
from esphome.components import rf_remote, spi
import esphome.config_validation as cv
from esphome.const import CONF_ID

CODEOWNERS = ["@andy840119"]
DEPENDENCIES = ["spi"]
AUTO_LOAD = ["rf_remote"]
MULTI_CONF = True

CONF_CE_PIN = "ce_pin"
CONF_PA_LEVEL = "pa_level"

rf_remote_nrf24_ns = cg.esphome_ns.namespace("rf_remote_nrf24")
RfRemoteNrf24 = rf_remote_nrf24_ns.class_(
    "RfRemoteNrf24", rf_remote.RfRadio, spi.SPIDevice
)

PA_LEVELS = {"min": 0, "low": 1, "high": 2, "max": 3}

CONFIG_SCHEMA = (
    cv.Schema(
        {
            cv.GenerateID(): cv.declare_id(RfRemoteNrf24),
            cv.Required(CONF_CE_PIN): pins.gpio_output_pin_schema,
            cv.Optional(CONF_PA_LEVEL, default="max"): cv.enum(PA_LEVELS, lower=True),
        }
    )
    .extend(cv.COMPONENT_SCHEMA)
    .extend(spi.spi_device_schema(cs_pin_required=True))
)


async def to_code(config):
    var = cg.new_Pvariable(config[CONF_ID])
    await cg.register_component(var, config)
    await spi.register_spi_device(var, config)
    ce = await cg.gpio_pin_expression(config[CONF_CE_PIN])
    cg.add(var.set_ce_pin(ce))
    cg.add(var.set_pa_level(config[CONF_PA_LEVEL]))
