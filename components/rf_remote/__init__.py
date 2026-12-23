"""rf_remote: clone proprietary 2.4 GHz remote controls with a radio module.

See README.md and docs/design-decisions.md in the repository for the design.
"""

import re
import zlib

from esphome import automation
import esphome.codegen as cg
from esphome.components import button
import esphome.config_validation as cv
from esphome.const import CONF_ADDRESS, CONF_DEVICE_ID, CONF_ID
from esphome.core import ID

CODEOWNERS = ["@andy840119"]
AUTO_LOAD = ["button"]
MULTI_CONF = True
# Loaded by the radio block even without a remote, e.g. while a remote is still being captured.
MULTI_CONF_NO_DEFAULT = True

CONF_RADIO = "radio"
CONF_FRAMING = "framing"
CONF_TYPE = "type"
CONF_DATA_RATE = "data_rate"
CONF_CHANNELS = "channels"
CONF_SYNC = "sync"
CONF_SCRAMBLED = "scrambled"
CONF_PAYLOAD = "payload"
CONF_FORMAT = "format"
CONF_FRAME_INTERVAL = "frame_interval"
CONF_SEQ = "seq"
CONF_START = "start"
CONF_STEP = "step"
CONF_PERSIST = "persist"
CONF_CHECKSUM = "checksum"
CONF_FROM = "from"
CONF_TO = "to"
CONF_MAX_HOLD = "max_hold"
CONF_COMMANDS = "commands"
CONF_KEYS = "keys"
CONF_HOLD_KEYS = "hold_keys"
CONF_CODE = "code"
CONF_FRAMES = "frames"
CONF_LOOP = "loop"
CONF_END = "end"
CONF_BUTTON = "button"
CONF_DURATION = "duration"
CONF_REMOTE = "remote"
CONF_COMMAND = "command"

# Bytes the radio and the framing add around the payload: 55 55 + 71 0F 55 + CRC16.
XN297_OVERHEAD = 5 + 2
MAX_PACKET = 32

rf_remote_ns = cg.esphome_ns.namespace("rf_remote")
RfRadio = rf_remote_ns.class_("RfRadio", cg.Component)
RfRemote = rf_remote_ns.class_("RfRemote", cg.Component)
RfRemoteButton = rf_remote_ns.class_("RfRemoteButton", button.Button)
SendAction = rf_remote_ns.class_("SendAction", automation.Action)

DataRate = rf_remote_ns.enum("DataRate", is_class=True)
DATA_RATES = {
    "250kbps": DataRate.RATE_250KBPS,
    "1mbps": DataRate.RATE_1MBPS,
    "2mbps": DataRate.RATE_2MBPS,
}
Framing = rf_remote_ns.enum("Framing", is_class=True)
FRAMINGS = {"xn297": Framing.XN297, "raw": Framing.RAW}
ChecksumType = rf_remote_ns.enum("ChecksumType", is_class=True)
CHECKSUM_TYPES = {
    "none": ChecksumType.NONE,
    "sum8": ChecksumType.SUM8,
    "xor8": ChecksumType.XOR8,
}

PLACEHOLDERS = ("code", "seq", "sum")


def hex_bytes(value):
    """Accept "CC:CC:CC", "CC CC CC", "CC-CC-CC" or "CCCCCC"."""
    value = cv.string_strict(value).strip()
    parts = re.split(r"[\s:\-]+", value)
    if len(parts) == 1 and len(value) > 2:
        if len(value) % 2:
            raise cv.Invalid(f"Odd number of hex digits in '{value}'")
        parts = [value[i : i + 2] for i in range(0, len(value), 2)]
    try:
        return [int(p, 16) for p in parts if p]
    except ValueError as err:
        raise cv.Invalid(f"'{value}' is not a list of hex bytes") from err


def xn297_address(value):
    data = hex_bytes(value)
    if not 3 <= len(data) <= 5:
        raise cv.Invalid("XN297 address must be 3 to 5 bytes")
    return data


def sync_bytes(value):
    data = hex_bytes(value)
    if not data:
        raise cv.Invalid("sync needs at least 1 byte")
    return data


def code_bytes(value):
    """Accept one byte (0x06) or several ("8B 30 5F"). Returns a list of ints."""
    if isinstance(value, str) and not value.strip().lower().startswith("0x"):
        data = hex_bytes(value)
        if not data:
            raise cv.Invalid("code is empty")
        return data
    return [cv.hex_uint8_t(value)]


def payload_format(value):
    """Parse "42 4B {code} {seq} {sum}" into a list of ints and placeholder names."""
    value = cv.string_strict(value)
    tokens = value.split()
    if not tokens:
        raise cv.Invalid("Payload format is empty")
    result = []
    for tok in tokens:
        m = re.fullmatch(r"\{(\w+)\}", tok)
        if m:
            name = m.group(1)
            if name not in PLACEHOLDERS:
                raise cv.Invalid(
                    f"Unknown placeholder '{tok}', use one of "
                    + ", ".join("{" + p + "}" for p in PLACEHOLDERS)
                )
            if name in result:
                raise cv.Invalid(f"Placeholder '{tok}' is used twice")
            result.append(name)
            continue
        try:
            byte = int(tok, 16)
        except ValueError as err:
            raise cv.Invalid(f"'{tok}' is neither a hex byte nor a placeholder") from err
        if not 0 <= byte <= 0xFF:
            raise cv.Invalid(f"'{tok}' is not a byte")
        result.append(byte)
    if "code" not in result:
        raise cv.Invalid("Payload format needs a {code} placeholder")
    return result


def channel(value):
    return cv.int_range(min=0, max=125)(value)


def inject_device_id(config):
    """Apply the remote's device_id to every button that does not set its own.

    Runs before the schema, so the buttons are validated with the device_id in place.
    An empty device_id means "not set" (presets pass "" by default).
    """
    if not isinstance(config, dict):
        return config
    config = dict(config)
    device_id = config.pop(CONF_DEVICE_ID, None)
    if device_id in (None, ""):
        return config
    commands = config.get(CONF_COMMANDS)
    if not isinstance(commands, dict):
        return config
    commands = dict(commands)
    for kind in (CONF_KEYS, CONF_HOLD_KEYS):
        entries = commands.get(kind)
        if not isinstance(entries, list):
            continue
        new_entries = []
        for entry in entries:
            if isinstance(entry, dict) and isinstance(entry.get(CONF_BUTTON), dict):
                entry = dict(entry)
                btn = dict(entry[CONF_BUTTON])
                btn.setdefault(CONF_DEVICE_ID, device_id)
                entry[CONF_BUTTON] = btn
            new_entries.append(entry)
        commands[kind] = new_entries
    config[CONF_COMMANDS] = commands
    return config


PHASE_SCHEMA = cv.Schema(
    {
        cv.Required(CONF_CODE): code_bytes,
        cv.Optional(CONF_FRAMES, default=1): cv.int_range(min=1, max=1000),
    }
)
LOOP_SCHEMA = cv.Schema({cv.Required(CONF_CODE): code_bytes})

KEY_SCHEMA = cv.Schema(
    {
        cv.Required(CONF_ID): cv.string_strict,
        cv.Required(CONF_CODE): code_bytes,
        cv.Optional(CONF_FRAMES, default=2): cv.int_range(min=1, max=1000),
        cv.Optional(CONF_BUTTON): button.button_schema(RfRemoteButton),
    }
)


def has_a_phase(config):
    if not any(k in config for k in (CONF_START, CONF_LOOP, CONF_END)):
        raise cv.Invalid("A hold key needs at least one of start, loop or end")
    return config


HOLD_KEY_SCHEMA = cv.All(
    cv.Schema(
        {
            cv.Required(CONF_ID): cv.string_strict,
            cv.Optional(CONF_START): PHASE_SCHEMA,
            cv.Optional(CONF_LOOP): LOOP_SCHEMA,
            cv.Optional(CONF_END): PHASE_SCHEMA,
            cv.Optional(CONF_BUTTON): button.button_schema(RfRemoteButton).extend(
                {
                    cv.Required(
                        CONF_DURATION
                    ): cv.positive_time_period_milliseconds,
                }
            ),
        }
    ),
    has_a_phase,
)


def unique_command_ids(config):
    seen = set()
    for kind in (CONF_KEYS, CONF_HOLD_KEYS):
        for entry in config.get(kind, []):
            if entry[CONF_ID] in seen:
                raise cv.Invalid(f"Command id '{entry[CONF_ID]}' is used twice")
            seen.add(entry[CONF_ID])
    if not seen:
        raise cv.Invalid("A remote needs at least one key or hold key")
    return config


COMMANDS_SCHEMA = cv.All(
    cv.Schema(
        {
            cv.Optional(CONF_KEYS, default=[]): cv.ensure_list(KEY_SCHEMA),
            cv.Optional(CONF_HOLD_KEYS, default=[]): cv.ensure_list(HOLD_KEY_SCHEMA),
        }
    ),
    unique_command_ids,
)

FRAMING_BASE_SCHEMA = cv.Schema(
    {
        cv.Optional(CONF_DATA_RATE, default="1mbps"): cv.enum(DATA_RATES, lower=True),
        cv.Required(CONF_CHANNELS): cv.All(
            cv.ensure_list(channel), cv.Length(min=1)
        ),
    }
)

FRAMING_SCHEMA = cv.typed_schema(
    {
        "xn297": FRAMING_BASE_SCHEMA.extend(
            {
                cv.Required(CONF_ADDRESS): xn297_address,
                cv.Optional(CONF_SCRAMBLED, default=True): cv.boolean,
            }
        ),
        # Sent as is after a 0101 preamble: no scrambling, no CRC.
        "raw": FRAMING_BASE_SCHEMA.extend({cv.Required(CONF_SYNC): sync_bytes}),
    },
    lower=True,
    default_type="xn297",
)

PAYLOAD_SCHEMA = cv.Schema(
    {
        cv.Required(CONF_FORMAT): payload_format,
        cv.Optional(
            CONF_FRAME_INTERVAL, default="90ms"
        ): cv.positive_time_period_milliseconds,
        cv.Optional(CONF_SEQ, default={}): cv.Schema(
            {
                cv.Optional(CONF_START, default=0): cv.uint8_t,
                cv.Optional(CONF_STEP, default=1): cv.uint8_t,
                cv.Optional(CONF_PERSIST, default=False): cv.boolean,
            }
        ),
        cv.Optional(CONF_CHECKSUM): cv.Schema(
            {
                cv.Optional(CONF_TYPE, default="sum8"): cv.enum(
                    CHECKSUM_TYPES, lower=True
                ),
                cv.Optional(CONF_FROM): cv.uint8_t,
                cv.Optional(CONF_TO): cv.uint8_t,
            }
        ),
    }
)


def command_codes(config):
    """Every code used by the commands of a remote."""
    commands = config[CONF_COMMANDS]
    codes = [key[CONF_CODE] for key in commands[CONF_KEYS]]
    for key in commands[CONF_HOLD_KEYS]:
        codes += [
            key[phase][CONF_CODE]
            for phase in (CONF_START, CONF_LOOP, CONF_END)
            if phase in key
        ]
    return codes


def expand_format(fmt, code_len):
    """One list entry per payload byte: {code} takes as many bytes as the codes have."""
    result = []
    for item in fmt:
        result += [item] * (code_len if item == "code" else 1)
    return result


def validate_remote(config):
    code_len = len(command_codes(config)[0])
    if any(len(code) != code_len for code in command_codes(config)):
        raise cv.Invalid("All codes of a remote must have the same number of bytes")
    fmt = expand_format(config[CONF_PAYLOAD][CONF_FORMAT], code_len)
    framing = config[CONF_FRAMING]
    if framing[CONF_TYPE] == "raw":
        name, overhead = "Sync", len(framing[CONF_SYNC])
        size = overhead + len(fmt)
    else:
        name, overhead = "Address", len(framing[CONF_ADDRESS])
        size = overhead + len(fmt) + XN297_OVERHEAD
    if size > MAX_PACKET:
        raise cv.Invalid(
            f"{name} ({overhead} bytes) and payload ({len(fmt)} bytes) do not fit in one "
            f"radio packet: {size} of {MAX_PACKET} bytes"
        )
    checksum = config[CONF_PAYLOAD].get(CONF_CHECKSUM)
    if "sum" in fmt:
        sum_index = fmt.index("sum")
        if checksum is None or checksum[CONF_TYPE] == "none":
            raise cv.Invalid("Payload format uses {sum}, so set payload: checksum:")
        start = checksum.get(CONF_FROM, 0)
        end = checksum.get(CONF_TO, sum_index - 1)
        if not 0 <= start <= end < len(fmt) or start <= sum_index <= end:
            raise cv.Invalid(
                "checksum from/to must be inside the payload and must not include {sum}"
            )
    elif checksum is not None and checksum[CONF_TYPE] != "none":
        raise cv.Invalid("checksum is set but the payload format has no {sum}")
    return config


REMOTE_SCHEMA = cv.All(
    inject_device_id,
    cv.Schema(
        {
            cv.GenerateID(): cv.declare_id(RfRemote),
            cv.GenerateID(CONF_RADIO): cv.use_id(RfRadio),
            cv.Required(CONF_FRAMING): FRAMING_SCHEMA,
            cv.Required(CONF_PAYLOAD): PAYLOAD_SCHEMA,
            cv.Optional(
                CONF_MAX_HOLD, default="10s"
            ): cv.positive_time_period_milliseconds,
            cv.Required(CONF_COMMANDS): COMMANDS_SCHEMA,
        }
    ).extend(cv.COMPONENT_SCHEMA),
    validate_remote,
)

CONFIG_SCHEMA = REMOTE_SCHEMA


async def _new_button(remote, conf, command_id, duration_ms):
    btn = await button.new_button(conf)
    cg.add(btn.set_remote(remote))
    cg.add(btn.set_command(command_id))
    cg.add(btn.set_duration(duration_ms))


async def to_code(config):
    var = cg.new_Pvariable(config[CONF_ID])
    await cg.register_component(var, config)

    radio = await cg.get_variable(config[CONF_RADIO])
    cg.add(var.set_radio(radio))

    framing = config[CONF_FRAMING]
    cg.add(var.set_framing(FRAMINGS[framing[CONF_TYPE]]))
    if framing[CONF_TYPE] == "raw":
        cg.add(var.set_sync(framing[CONF_SYNC]))
    else:
        cg.add(var.set_address(framing[CONF_ADDRESS]))
        cg.add(var.set_scrambled(framing[CONF_SCRAMBLED]))
    cg.add(var.set_data_rate(framing[CONF_DATA_RATE]))
    cg.add(var.set_channels(framing[CONF_CHANNELS]))

    payload = config[CONF_PAYLOAD]
    fmt = expand_format(payload[CONF_FORMAT], len(command_codes(config)[0]))
    cg.add(var.set_payload_template([b if isinstance(b, int) else 0 for b in fmt]))
    cg.add(var.set_code_index(fmt.index("code")))
    if "seq" in fmt:
        cg.add(var.set_seq_index(fmt.index("seq")))
    if "sum" in fmt:
        sum_index = fmt.index("sum")
        checksum = payload[CONF_CHECKSUM]
        cg.add(var.set_sum_index(sum_index))
        cg.add(
            var.set_checksum(
                checksum[CONF_TYPE],
                checksum.get(CONF_FROM, 0),
                checksum.get(CONF_TO, sum_index - 1),
            )
        )
    cg.add(var.set_frame_interval(payload[CONF_FRAME_INTERVAL].total_milliseconds))
    seq = payload[CONF_SEQ]
    cg.add(var.set_seq(seq[CONF_START], seq[CONF_STEP], seq[CONF_PERSIST]))
    cg.add(var.set_persist_key(zlib.crc32(str(config[CONF_ID]).encode()) & 0xFFFFFFFF))
    cg.add(var.set_max_hold(config[CONF_MAX_HOLD].total_milliseconds))

    commands = config[CONF_COMMANDS]
    for key in commands[CONF_KEYS]:
        cg.add(var.add_key(key[CONF_ID], key[CONF_CODE], key[CONF_FRAMES]))
        if CONF_BUTTON in key:
            await _new_button(var, key[CONF_BUTTON], key[CONF_ID], 0)
    for key in commands[CONF_HOLD_KEYS]:
        start = key.get(CONF_START)
        loop = key.get(CONF_LOOP)
        end = key.get(CONF_END)
        cg.add(
            var.add_hold_key(
                key[CONF_ID],
                start[CONF_CODE] if start else [],
                start[CONF_FRAMES] if start else 0,
                loop[CONF_CODE] if loop else [],
                end[CONF_CODE] if end else [],
                end[CONF_FRAMES] if end else 0,
            )
        )
        if CONF_BUTTON in key:
            conf = key[CONF_BUTTON]
            await _new_button(
                var, conf, key[CONF_ID], conf[CONF_DURATION].total_milliseconds
            )


SEND_ACTION_SCHEMA = cv.Schema(
    {
        cv.Required(CONF_REMOTE): cv.use_id(RfRemote),
        cv.Required(CONF_COMMAND): cv.templatable(cv.string_strict),
        cv.Optional(CONF_DURATION, default="0ms"): cv.templatable(
            cv.positive_time_period_milliseconds
        ),
    }
)


@automation.register_action(
    "rf_remote.send", SendAction, SEND_ACTION_SCHEMA, synchronous=False
)
async def send_action_to_code(config, action_id: ID, template_arg, args):
    var = cg.new_Pvariable(action_id, template_arg)
    await cg.register_parented(var, config[CONF_REMOTE])
    command = await cg.templatable(config[CONF_COMMAND], args, cg.std_string)
    cg.add(var.set_command(command))
    duration = config[CONF_DURATION]
    if not cg.is_template(duration):
        duration = duration.total_milliseconds
    duration = await cg.templatable(duration, args, cg.uint32)
    cg.add(var.set_duration(duration))
    return var
