"""rf_remote_learner: a guided web page that captures a remote and suggests its YAML.

Only present while this block is in the configuration. See docs/capture-wizard.md.
"""

import gzip
from pathlib import Path

import esphome.codegen as cg
from esphome.components import rf_remote, web_server_base
from esphome.components.web_server_base import CONF_WEB_SERVER_BASE_ID
import esphome.config_validation as cv
from esphome.const import CONF_ID
from esphome.core import HexInt

CODEOWNERS = ["@andy840119"]
AUTO_LOAD = ["web_server_base"]
DEPENDENCIES = ["network"]

CONF_RADIO = "radio"
CONF_PAGE_ID = "page_id"

rf_remote_learner_ns = cg.esphome_ns.namespace("rf_remote_learner")
RfRemoteLearner = rf_remote_learner_ns.class_("RfRemoteLearner", cg.Component)

CONFIG_SCHEMA = cv.All(
    cv.Schema(
        {
            cv.GenerateID(): cv.declare_id(RfRemoteLearner),
            cv.GenerateID(CONF_RADIO): cv.use_id(rf_remote.RfRadio),
            cv.GenerateID(CONF_WEB_SERVER_BASE_ID): cv.use_id(
                web_server_base.WebServerBase
            ),
            cv.GenerateID(CONF_PAGE_ID): cv.declare_id(cg.uint8),
        }
    ).extend(cv.COMPONENT_SCHEMA),
    cv.only_on_esp32,
)


def build_page():
    """The page with its script inlined, so the device serves a single file."""
    here = Path(__file__).parent
    page = (here / "learn.html").read_text(encoding="utf-8")
    for name in ("analysis.js", "presets.js", "wizard.js"):
        script = (here / name).read_text(encoding="utf-8")
        page = page.replace(
            f'<script src="{name}"></script>', f"<script>\n{script}</script>"
        )
    return page


async def to_code(config):
    base = await cg.get_variable(config[CONF_WEB_SERVER_BASE_ID])
    var = cg.new_Pvariable(config[CONF_ID], base)
    await cg.register_component(var, config)
    radio = await cg.get_variable(config[CONF_RADIO])
    cg.add(var.set_radio(radio))
    # Only an id the user wrote is worth showing, and only that one can be used in YAML.
    if config[CONF_RADIO].is_manual:
        cg.add(var.set_radio_id(str(config[CONF_RADIO])))

    data = gzip.compress(build_page().encode("utf-8"), mtime=0)
    page = cg.progmem_array(config[CONF_PAGE_ID], [HexInt(b) for b in data])
    cg.add(var.set_page(page, len(data)))
