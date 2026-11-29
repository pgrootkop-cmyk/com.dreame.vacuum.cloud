#!/usr/bin/env python3
"""Generate lib/dreame-models.json from Tasshack/dreame-vacuum's DEVICE_INFO.

Usage: python3 -I scripts/gen-models.py <tasshack>/custom_components/dreame_vacuum/dreame > lib/dreame-models.json

DEVICE_INFO layout: [devices, capability_sets, keys, model_index]
  device  = [vendor, ui_flavour, capset_index, key_index?]   (no key index = map is not encrypted)
  capset  = [[capability_id, value], ...]  value: number = minimum firmware build, string = parameter
Only dreame.vacuum.* models (vendor 0) and the capabilities this app uses are kept.
"""
import ast
import base64
import json
import re
import sys
import zlib

root = sys.argv[1]
const = open(f'{root}/const.py', encoding='utf-8').read()
types = open(f'{root}/types.py', encoding='utf-8').read()

blob_src = re.search(r'^DEVICE_INFO: Final = \((.*?)^\)', const, re.S | re.M).group(1)
blob = ''.join(ast.literal_eval('(' + blob_src + ',)'))
devices, capsets, keys, index = json.loads(zlib.decompress(base64.b64decode(blob), zlib.MAX_WBITS | 32))

cap_ids = {k: int(v) for k, v in re.findall(
    r'^\s+(\w+) = (\d+)', re.search(r'class DeviceCapability\(IntEnum\):(.*?)\n\n\n', types, re.S).group(1), re.M)}

WANTED = [
    'MOP_PAD_UNMOUNTING', 'MOP_PAD_LIFTING', 'MOP_PAD_LIFTING_PLUS', 'AUTO_EMPTYING', 'WASHLESS_BASE',
    'MAP_V2', 'NEW_STATE', 'IGNORED_WARNINGS', 'LEGACY_WARNINGS', 'AUTO_EMPTY_MODE', 'INTELLIGENT_AUTO_EMPTY',
    'AUTO_EMPTY_AREA', 'MOP_PRESSURE', 'DOCK_STATUS', 'MAX_SUCTION_POWER', 'MAX_SUCTION_POWER_EXTENDED',
    'GEN5', 'CLEANGENIUS', 'SMART_MOP_WASHING', 'MOPPING_TYPE', 'DUST_BAG_DRYING', 'MANUAL_DUST_BAG_DRYING',
    'WASHBOARD_CLEANING', 'DETERGENT', 'NO_DETERGENT', 'EXTENDED_ENDURANCE', 'CLEANING_SEQUENCE_V2',
    'FLUFFING_ROLLER', 'ROLLER_MOP_FILTER', 'WATER_OUTLET_FILTER', 'SQUEEGEE', 'ONBOARD_DIRTY_WATER_TANK',
    'DIRTY_WATER_CHANNEL', 'DEODORIZER', 'WHEEL', 'SCALE_INHIBITOR', 'DEODORIZER_MODULE', 'HOT_WASHING',
    'WATER_TEMPERATURE', 'CLEANGENIUS_MODE', 'DRAINAGE',
    # water / mopping
    'WETNESS_LEVEL', 'ONBOARD_WETNESS_LEVEL', 'MOPPING_SETTINGS', 'CLEANING_ROUTE', 'CLEANING_ROUTE_V2',
    'HOT_WATER_WASHING', 'ULTRA_CLEAN_MODE', 'WASHING_MODE',
    # drying time ranges
    'QUICK_DRY', 'DRYING_TIME_V2', 'DRYING_TIME_V3', 'CUSTOM_DRYING_TIME', 'DRYING_TIME_LIST', 'LONG_DRYING_TIME',
    'DISABLE_SILENT_DRYING', 'SILENT_DRYING',
    # self-clean (mop wash) area
    'SELF_CLEAN_AREA_MIN', 'SELF_CLEAN_AREA_MAX', 'SELF_CLEAN_AREA_DEFAULT', 'SELF_CLEAN_AREA_FIXED_DEFAULT',
    'SELF_CLEAN_FREQUENCY', 'SMALL_WATER_TANK',
    # carpet options
    'AUTO_CARPET_CLEANING', 'CARPET_CROSSING', 'MOPPING_AFTER_SWEEPING',
    # consumable gates
    'DISABLE_SENSOR_CLEANING', 'DISABLE_MOP_CONSUMABLE',
]
wanted_ids = {cap_ids[n]: n for n in WANTED}

caps_out = []          # deduplicated capability sets (only wanted caps)
caps_index = {}
models = {}
for model, i in sorted(index.items()):
    dev = devices[i]
    if not dev or dev[0] != 0 or dev[2] is None or dev[2] < 0:
        continue
    raw = capsets[dev[2]] or []
    cs = {}
    for cap_id, value in raw:
        if cap_id in wanted_ids:
            cs[wanted_ids[cap_id]] = value
    key = json.dumps(cs, sort_keys=True)
    if key not in caps_index:
        caps_index[key] = len(caps_out)
        caps_out.append(cs)
    entry = {'c': caps_index[key]}
    if len(dev) == 4 and dev[3] is not None and 0 <= dev[3] < len(keys):
        entry['k'] = dev[3]
    models[model] = entry

version = re.search(r'"version":\s*"([^"]+)"', open(f'{root}/../manifest.json', encoding='utf-8').read())
json.dump({
    'source': f'Tasshack/dreame-vacuum {version.group(1) if version else "?"} DEVICE_INFO',
    'keys': keys,
    'capsets': caps_out,
    'models': models,
}, sys.stdout, separators=(',', ':'), sort_keys=True)
sys.stdout.write('\n')
