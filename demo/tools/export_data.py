#!/usr/bin/env python3
"""Export the castle-map data of the three.js demos from the C sources.

The output (demo/data/castle.json and the identical game/data/castle.json)
is generated, never hand-written.  It follows the contracts in
demo/DATA_SCHEMA.md and game/GAME_DESIGN.md.

Sources parsed:
  src/data/castle_map.c          sMapCellRoomInfo, sMapCellEdges,
                                 sBreakableWallMapEdges
  src/data/rooms_*.c             RoomDefinition, RoomBgLayerDefinition,
                                 RoomEntityRecord and RoomTransitionPart
                                 arrays, plus the generated room comments
  include/constants/*.h          AREA_*, ENEMY_ID_*, OBJECT_ID_*,
                                 ITEM_CATEGORY_*, SOUL_TYPE_*,
                                 ROOM_ENTITY_KIND_*

Run from anywhere with:

    python3 -I demo/tools/export_data.py

Only the Python standard library is used, and the output is deterministic:
cells are sorted by (y, x), rooms by (area, room) with the special rooms
that are not in the castle map last (sorted by key), and breakable walls
keep their source order.  The final self-check compares every benchmark
from demo/DATA_SCHEMA.md and the game-data extension checks from
game/GAME_DESIGN.md, and exits non-zero on a mismatch.
"""

import ast
import hashlib
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC_DATA = ROOT / "src" / "data"
INCLUDE = ROOT / "include"
OUT_PATHS = (
    ROOT / "demo" / "data" / "castle.json",
    ROOT / "game" / "data" / "castle.json",
)

MAP_WIDTH = 64
MAP_HEIGHT = 47
GAME_DATA_VERSION = 2

# Headers whose numeric #defines the entity records and layer arrays use.
CONSTANT_HEADERS = (
    "enemy_ids.h",
    "item_categories.h",
    "item_ids.h",
    "room_entities.h",
    "soul_types.h",
)

# RoomBgLayerDefinition fields, in declaration order.  Entries of a
# sXxxLayers array are normally designated initializers, but the parser
# also accepts positional ones ({ 22, 1, 0x1d48, 512, 768, &map }).
LAYER_FIELDS = (
    "layer",
    "scrollMode",
    "control",
    "pixelWidth",
    "pixelHeight",
    "dimensions",
)

EDGE_NAMES = {0: "open", 1: "breakable", 2: "door", 3: "wall"}

# Room entity kinds, in the order used by DATA_SCHEMA.md.
KIND_KEYS = {
    "ENEMY": "enemy",
    "OBJECT": "object",
    "PICKUP_SOURCE": "pickupSource",
    "ITEM": "item",
    "HARD_MODE_ITEM": "hardModeItem",
    "COMPLETION_ITEM": "completionItem",
}
ITEM_KIND_KEYS = ("item", "hardModeItem", "completionItem")


def read_text(path):
    return path.read_text(encoding="utf-8")


def clean_comment(body):
    """Flatten a C block comment into one line, dropping the leading '*'.

    Line wrapping in the generated comments can split a word; joining the
    stripped lines with a single space restores the original sentence.
    """
    lines = []
    for line in body.splitlines():
        line = line.strip()
        if line.startswith("*"):
            line = line[1:]
        line = line.strip()
        if line:
            lines.append(line)
    return " ".join(lines)


def title_from_macro(macro):
    """AREA_DANCE_HALL -> 'Dance Hall'; CLOCK_TOWER -> 'Clock Tower'."""
    return " ".join(word.capitalize() for word in macro.split("_"))


def camel_from_macro(macro):
    """PICKUP_SOURCE -> 'pickupSource'; HARD_MODE_ITEM -> 'hardModeItem'."""
    words = macro.lower().split("_")
    return words[0] + "".join(word.capitalize() for word in words[1:])


def readable_constant(name):
    """LUCKY_CHARM -> 'Lucky Charm'; ARMOR_OF_FIRE -> 'Armor Of Fire'."""
    return " ".join(word.capitalize() for word in name.split("_"))


# ---------------------------------------------------------------------------
# Headers: areas, enemy ids, room entity kinds
# ---------------------------------------------------------------------------

def parse_areas():
    """Return the 12 AREAS_* entries, sorted by index."""
    text = read_text(INCLUDE / "constants" / "areas.h")
    areas = []
    pattern = re.compile(
        r"#define\s+AREA_(\w+)\s+(\d+)\s*/\*\s*(.*?)\s*\*/"
    )
    for match in pattern.finditer(text):
        macro, index, full_name = match.groups()
        index = int(index)
        if index >= 12:
            # AREA_CEMETERY (12) is a banner-only name, not a map area.
            continue
        areas.append({
            "id": index,
            "name": full_name.strip(),
            "short": title_from_macro(macro),
            "macro": macro,
        })
    areas.sort(key=lambda area: area["id"])
    if [area["id"] for area in areas] != list(range(12)):
        raise SystemExit("areas.h: expected exactly AREA_* 0..11")
    return areas


def parse_enemy_ids():
    """ENEMY_ID_* -> numeric id, and numeric id -> macro suffix."""
    text = read_text(INCLUDE / "constants" / "enemy_ids.h")
    by_name = {}
    by_value = {}
    for match in re.finditer(r"#define\s+(ENEMY_ID_\w+)\s+(0x[0-9A-Fa-f]+|\d+)", text):
        name = match.group(1)
        value = int(match.group(2), 0)
        by_name[name] = value
        by_value[value] = name[len("ENEMY_ID_"):]
    return by_name, by_value


def parse_entity_kinds():
    """ROOM_ENTITY_KIND_* -> numeric kind."""
    text = read_text(INCLUDE / "constants" / "room_entities.h")
    kinds = {}
    for match in re.finditer(r"#define\s+ROOM_ENTITY_KIND_(\w+)\s+(\d+)", text):
        kinds[match.group(1)] = int(match.group(2))
    if sorted(kinds) != sorted(KIND_KEYS):
        raise SystemExit("room_entities.h: unexpected ROOM_ENTITY_KIND_* set")
    return kinds


def parse_object_ids():
    """OBJECT_ID_* -> numeric id, and numeric id -> macro suffix."""
    text = read_text(INCLUDE / "constants" / "room_entities.h")
    by_name = {}
    by_value = {}
    for match in re.finditer(r"#define\s+(OBJECT_ID_\w+)\s+(\d+)\b", text):
        name = match.group(1)
        value = int(match.group(2))
        by_name[name] = value
        by_value[value] = name[len("OBJECT_ID_"):]
    if not by_name:
        raise SystemExit("room_entities.h: no OBJECT_ID_* defines")
    return by_name, by_value


# ---------------------------------------------------------------------------
# Numeric C expressions (entity ids and coordinates)
# ---------------------------------------------------------------------------

def eval_integer_literal(expression, context):
    """Evaluate an integer expression made of literals and + - * / ()."""
    try:
        tree = ast.parse(expression.strip(), mode="eval")
    except SyntaxError:
        raise SystemExit("%s: cannot parse integer expression %r" % (context, expression))

    def walk(node):
        if isinstance(node, ast.Expression):
            return walk(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, int):
            return node.value
        if isinstance(node, ast.UnaryOp):
            value = walk(node.operand)
            if isinstance(node.op, ast.UAdd):
                return value
            if isinstance(node.op, ast.USub):
                return -value
        if isinstance(node, ast.BinOp):
            left = walk(node.left)
            right = walk(node.right)
            if isinstance(node.op, ast.Add):
                return left + right
            if isinstance(node.op, ast.Sub):
                return left - right
            if isinstance(node.op, ast.Mult):
                return left * right
            if isinstance(node.op, ast.Div):
                if right == 0:
                    raise SystemExit("%s: division by zero in %r" % (context, expression))
                return left // right
        raise SystemExit("%s: unsupported integer expression %r" % (context, expression))

    return walk(tree)


def parse_integer_constants():
    """Resolve the numeric #defines used by room data.

    Alias defines such as ITEM_ID_FIRST_WEAPON -> ITEM_ID_KNIFE are resolved
    iteratively.  Non-integer macros (ROOM_ENTITY_LIST_END and similar) are
    ignored; eval_integer() fails loudly if an expression needs one.
    """
    raw = {}
    for header in CONSTANT_HEADERS:
        text = read_text(INCLUDE / "constants" / header)
        for match in re.finditer(r"^#define\s+([A-Za-z_]\w*)\s+(.+?)\s*$", text, re.M):
            name = match.group(1)
            value = match.group(2).split("/*", 1)[0].strip()
            # Keep integer-looking values only: arithmetic on hex/decimal
            # literals and other macro names.
            if re.fullmatch(r"[0-9A-Fa-fxX_+\-*/() \tA-Za-z]*", value):
                raw[name] = value

    constants = {}
    progress = True
    while progress:
        progress = False
        for name, expression in raw.items():
            if name in constants:
                continue
            identifiers = re.findall(r"(?<![0-9A-Za-z_])[A-Za-z_]\w*", expression)
            if any(identifier not in constants for identifier in identifiers):
                continue
            substituted = re.sub(
                r"(?<![0-9A-Za-z_])[A-Za-z_]\w*",
                lambda match: str(constants[match.group(0)]),
                expression,
            )
            try:
                constants[name] = eval_integer_literal(substituted, name)
            except SystemExit:
                continue
            progress = True
    return constants


def eval_integer(expression, constants, context):
    """Evaluate a C integer expression after substituting known macros."""
    expression = (expression or "").strip()
    if not expression:
        return 0

    def replace(match):
        name = match.group(0)
        if name in constants:
            return str(constants[name])
        raise SystemExit("%s: unresolved constant %r in %r" % (context, name, expression))

    substituted = re.sub(r"(?<![0-9A-Za-z_])[A-Za-z_]\w*", replace, expression)
    return eval_integer_literal(substituted, context)


# ---------------------------------------------------------------------------
# castle_map.c
# ---------------------------------------------------------------------------

def extract_braced_body(text, declaration_pattern):
    match = re.search(declaration_pattern + r"\s*=\s*\{(.*?)\n\};", text, re.S)
    if not match:
        raise SystemExit("could not find declaration: %s" % declaration_pattern)
    return match.group(1)


def parse_map_cells(area_by_macro):
    """Expand sMapCellRoomInfo into {(x, y): cell dict} for all 3008 cells."""
    text = read_text(SRC_DATA / "castle_map.c")
    body = extract_braced_body(
        text, r"const\s+u16\s+sMapCellRoomInfo\[[^\]]*\]"
    )

    entry_pattern = re.compile(
        r"\[AT\((\d+),\s*(\d+)\)"
        r"(?:\s*\.\.\.\s*AT\((\d+),\s*(\d+)\))?\]\s*=\s*(.+?),\s*$",
        re.M,
    )
    all_cells = {}
    for match in entry_pattern.finditer(body):
        x0, y0 = int(match.group(1)), int(match.group(2))
        if match.group(3) is not None:
            x1, y1 = int(match.group(3)), int(match.group(4))
        else:
            x1, y1 = x0, y0
        expr = match.group(5).strip()
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                if not (0 <= x < MAP_WIDTH and 0 <= y < MAP_HEIGHT):
                    raise SystemExit("cell out of bounds: AT(%d, %d)" % (x, y))
                if (x, y) in all_cells:
                    raise SystemExit("duplicate map cell: AT(%d, %d)" % (x, y))
                all_cells[(x, y)] = expr

    if len(all_cells) != MAP_WIDTH * MAP_HEIGHT:
        raise SystemExit(
            "sMapCellRoomInfo: expanded %d cells, expected %d"
            % (len(all_cells), MAP_WIDTH * MAP_HEIGHT)
        )

    cells = {}
    for (x, y), expr in all_cells.items():
        if expr == "MAP_CELL_EMPTY":
            continue
        match = re.search(r"CELL\(\s*(\w+)\s*,\s*(\d+)\s*\)", expr)
        if not match:
            raise SystemExit("unparsed map cell expression: %r" % expr)
        macro = match.group(1)
        if macro.startswith("AREA_"):
            macro = macro[len("AREA_"):]
        if macro not in area_by_macro:
            raise SystemExit("unknown area in map cell: %r" % expr)
        cells[(x, y)] = {
            "area": area_by_macro[macro],
            "room": int(match.group(2)),
            "save": "MAP_CELL_SAVE" in expr,
            "warp": "MAP_CELL_WARP" in expr,
        }
    return all_cells, cells


def parse_map_edges():
    """Return {(x, y): (top_nibble, left_nibble)} from sMapCellEdges."""
    text = read_text(SRC_DATA / "castle_map.c")
    body = extract_braced_body(
        text, r"const\s+u8\s+sMapCellEdges\[[^\]]*\]"
    )
    rows = defaultdict(list)
    row = -1
    for line in body.splitlines():
        row_match = re.match(r"\s*/\*\s*row\s+(\d+)\s*\*/", line)
        if row_match:
            new_row = int(row_match.group(1))
            if new_row != row + 1:
                raise SystemExit("sMapCellEdges: unexpected row %d" % new_row)
            row = new_row
            continue
        for byte in re.findall(r"0x([0-9A-Fa-f]{2})", line):
            rows[row].append(int(byte, 16))
    if len(rows) != MAP_HEIGHT:
        raise SystemExit("sMapCellEdges: %d rows, expected %d" % (len(rows), MAP_HEIGHT))

    edges = {}
    for y in range(MAP_HEIGHT):
        byte_row = rows[y]
        if len(byte_row) != MAP_WIDTH // 2:
            raise SystemExit(
                "sMapCellEdges row %d: %d bytes, expected %d"
                % (y, len(byte_row), MAP_WIDTH // 2)
            )
        for index, byte in enumerate(byte_row):
            for offset in (0, 1):
                x = 2 * index + offset
                # High nibble = even x, low nibble = odd x.  Each nibble
                # packs MAP_EDGES(top, left) = (top << 2) | left.
                nibble = (byte >> 4) if offset == 0 else (byte & 0x0F)
                top, left = (nibble >> 2) & 0x3, nibble & 0x3
                if top not in EDGE_NAMES or left not in EDGE_NAMES:
                    raise SystemExit(
                        "sMapCellEdges: bad nibble 0x%X at (%d, %d)"
                        % (nibble, x, y)
                    )
                edges[(x, y)] = (top, left)
    return edges


def parse_breakable_walls():
    """sBreakableWallMapEdges entries in source order (terminator skipped)."""
    text = read_text(SRC_DATA / "castle_map.c")
    body = extract_braced_body(
        text, r"const\s+s8\s+sBreakableWallMapEdges\[\]\[2\]"
    )
    walls = []
    pattern = re.compile(
        r"\[(FLAG_\w+)\]\s*=\s*MAP_BREAKABLE_WALL_(TOP|LEFT)"
        r"\(\s*(\d+)\s*,\s*(\d+)\s*\)"
    )
    for match in pattern.finditer(body):
        walls.append({
            "x": int(match.group(3)),
            "y": int(match.group(4)),
            "side": match.group(2).lower(),
            "flag": match.group(1),
        })
    return walls


# ---------------------------------------------------------------------------
# rooms_*.c
# ---------------------------------------------------------------------------

def split_top_level(text):
    """Split an initializer body on commas outside parentheses/brackets."""
    parts = []
    current = []
    depth = 0
    for char in text:
        if char in "([":
            depth += 1
        elif char in ")]":
            depth -= 1
        if char == "," and depth == 0:
            parts.append("".join(current).strip())
            current = []
        else:
            current.append(char)
    tail = "".join(current).strip()
    if tail:
        parts.append(tail)
    return parts


def parse_layer_entries(body, file_name):
    """Parse one sXxxLayers array.

    Entries are normally designated initializers such as
    ``{ .layer = 22, .pixelWidth = 512, ... }`` but positional entries
    ``{ 22, 1, 0x1d48, 512, 768, &sRoomBgMap_0811DB1C }`` are accepted too.
    """
    entries = []
    body = re.sub(r"/\*.*?\*/", "", body, flags=re.S)
    for match in re.finditer(r"\{([^{}]*)\}", body):
        text = match.group(1).strip()
        if not text:
            continue
        if "=" in text:
            fields = {}
            for field, value in re.findall(r"\.(\w+)\s*=\s*([^,]+)", text):
                fields[field] = value.strip()
        else:
            values = split_top_level(text)
            if len(values) > len(LAYER_FIELDS):
                raise SystemExit(
                    "%s: layer entry has %d fields: %r" % (file_name, len(values), text)
                )
            fields = dict(zip(LAYER_FIELDS, values))
        entries.append(fields)
    return entries


def parse_room_layers():
    """Every sXxxLayers array in rooms_*.c, in file order."""
    layers = {}
    for path in sorted(SRC_DATA.glob("rooms_*.c")):
        text = read_text(path)
        for match in re.finditer(
            r"^struct RoomBgLayerDefinition\s+(\w+)\[\]\s*=\s*\{(.*?)^\};",
            text,
            re.S | re.M,
        ):
            layers[match.group(1)] = parse_layer_entries(match.group(2), path.name)
    return layers


def parse_comment_fields(body):
    """Parse the generated room comment ("Room 3: map cell (2, 21), ...")."""
    match = re.match(
        r"(?:Room\s+(\d+)(?:\s+\((s\w+)\))?|(s\w+)):\s*map cell"
        r"\s*\((\d+),\s*(\d+)\)"
        r"(?:,\s*(\d+)\s*x\s*(\d+)\s*screens?)?",
        body,
    )
    if not match:
        return None
    room = int(match.group(1)) if match.group(1) else None
    width = int(match.group(6)) if match.group(6) else None
    height = int(match.group(7)) if match.group(7) else None

    enemies = []
    enemies_match = re.search(r"Enemies:\s*(.*?)(?:\.\s|\.$)", body)
    if enemies_match:
        enemies = [name.strip() for name in enemies_match.group(1).split(",") if name.strip()]

    items = []
    items_match = re.search(r"Items:\s*(.*?)(?:\.\s|\.$)", body)
    if items_match:
        items = [name.strip() for name in items_match.group(1).split(",") if name.strip()]

    return {
        "room": room,
        "comment_x": int(match.group(4)),
        "comment_y": int(match.group(5)),
        "width": width,
        "height": height,
        "enemies": enemies,
        "items": items,
        "text": body,
    }


def parse_fields(record_text):
    """Parse designated initializer fields without nesting."""
    fields = {}
    for match in re.finditer(r"\.(\w+)\s*=\s*([^,]+)", record_text):
        fields[match.group(1)] = match.group(2).strip()
    return fields


def parse_entity_records(body):
    records = []
    for match in re.finditer(r"\{([^{}]*)\}", body):
        text = match.group(1).strip()
        if "ROOM_ENTITY_LIST_END" in text:
            continue
        fields = parse_fields(text)
        # Defensive: a literal terminator record may be written out.
        if fields.get("x") == "0x7FFF" and fields.get("y") == "0x7FFF":
            continue
        records.append(fields)
    return records


def parse_transition_records(body):
    entries = []
    for match in re.finditer(r"\{([^{}]*)\}", body):
        fields = parse_fields(match.group(1))
        destination = re.search(r"&\s*(s\w+)", fields.get("destination", ""))
        if not destination:
            continue
        entries.append({
            "destination": destination.group(1),
            "cellX": int(fields.get("cellX", "0"), 0),
            "cellY": int(fields.get("cellY", "0"), 0),
        })
    return entries


def parse_room_file(path):
    """Parse one rooms_*.c file into definitions, entity and exit arrays."""
    text = read_text(path)
    file_name = path.name

    area_macro = None
    header = re.search(r"/\*(.*?)\*/", text, re.S)
    if header:
        match = re.search(r"\((AREA_[A-Z_]+)\)", header.group(1))
        if match:
            area_macro = match.group(1)[len("AREA_"):]

    # Generation comments, associated with the first RoomDefinition after
    # them (the comment precedes the room's BG layer / graphics arrays).
    comments = {}
    for match in re.finditer(r"/\*(.*?)\*/", text, re.S):
        body = clean_comment(match.group(1))
        parsed = parse_comment_fields(body)
        if not parsed:
            continue
        definition = re.search(
            r"struct RoomDefinition\s+(s\w+)\s*=\s*\{", text[match.end():]
        )
        if not definition:
            raise SystemExit("%s: room comment without definition: %r" % (file_name, body))
        comments[definition.group(1)] = parsed

    entities = {}
    for match in re.finditer(
        r"^struct RoomEntityRecord\s+(s\w+Entities)\[\]\s*=\s*\{(.*?)^\};",
        text,
        re.S | re.M,
    ):
        entities[match.group(1)] = parse_entity_records(match.group(2))

    transitions = {}
    for match in re.finditer(
        r"^struct RoomTransitionPart\s+(s\w+Exits)\[\]\s*=\s*\{(.*?)^\};",
        text,
        re.S | re.M,
    ):
        room_name = match.group(1)[:-len("Exits")]
        transitions[room_name] = parse_transition_records(match.group(2))

    definitions = []
    for match in re.finditer(
        r"^struct RoomDefinition\s+(s\w+)\s*=\s*\{(.*?)^\};",
        text,
        re.S | re.M,
    ):
        name = match.group(1)
        body = match.group(2)
        map_x = re.search(r"\.mapX\s*=\s*(\d+)", body)
        map_y = re.search(r"\.mapY\s*=\s*(\d+)", body)
        entity_records = re.search(r"\.entityRecords\s*=\s*(\w+)", body)
        bg_layers = re.search(r"\.bgLayers\s*=\s*(\w+)", body)
        definitions.append({
            "name": name,
            "file": file_name,
            "area_macro": area_macro,
            "mapX": int(map_x.group(1)) if map_x else 0,
            "mapY": int(map_y.group(1)) if map_y else 0,
            "bgLayers": bg_layers.group(1) if bg_layers else None,
            # NULL / missing falls back to the room-name array below.
            "entityRecords": entity_records.group(1) if entity_records else None,
            "comment": comments.get(name),
        })

    return definitions, entities, transitions, file_name


def collect_room_sources():
    definitions = []
    entities = {}
    transitions = {}
    source_files = []
    for path in sorted(SRC_DATA.glob("rooms_*.c")):
        file_definitions, file_entities, file_transitions, file_name = parse_room_file(path)
        definitions.extend(file_definitions)
        entities.update(file_entities)
        transitions.update(file_transitions)
        source_files.append("src/data/" + file_name)
    return definitions, entities, transitions, source_files


# ---------------------------------------------------------------------------
# Build the JSON document
# ---------------------------------------------------------------------------

def resolve_enemy_id(raw, enemy_by_name):
    raw = (raw or "").strip()
    if not raw:
        # Omitted .entityId is zero, i.e. ENEMY_ID_BAT (first enemy).
        return 0
    if raw in enemy_by_name:
        return enemy_by_name[raw]
    try:
        return int(raw, 0)
    except ValueError:
        raise SystemExit("unresolved enemy entityId: %r" % raw)


def fallback_item_name(record):
    """Readable name from ITEM_ID_* / SOUL_TYPE_* when the comment is missing."""
    entity_id = record.get("entityId", "")
    spawn_param1 = record.get("spawnParam1", "")

    soul = re.search(r"SOUL_TYPE_(\w+)", entity_id)
    if soul:
        name = readable_constant(soul.group(1)) + " soul"
        if spawn_param1.isdigit():
            name += " " + spawn_param1
        return name

    item_id = re.search(r"ITEM_ID_(\w+)", spawn_param1)
    if item_id:
        return readable_constant(item_id.group(1))
    if "ITEM_CATEGORY_GOLD" in entity_id:
        return "Gold"
    return entity_id or "Item"


def fallback_enemy_name(enemy_id, enemy_by_value):
    suffix = enemy_by_value.get(enemy_id)
    return readable_constant(suffix) if suffix else "Enemy %d" % enemy_id


def object_name(entity_id, object_by_value):
    """OBJECT_ID_CANDLE (15) -> 'Candle'."""
    suffix = object_by_value.get(entity_id)
    return readable_constant(suffix) if suffix else "Object %d" % entity_id


def resolve_entity_id(record, kind_name, enemy_by_name, constants, context):
    """Numeric entityId; omitted fields are zero, macro expressions resolve."""
    raw = (record.get("entityId") or "").strip()
    if not raw:
        return 0
    if kind_name == "enemy":
        return resolve_enemy_id(raw, enemy_by_name)
    return eval_integer(raw, constants, context)


def room_pixel_dimensions(definition, layer_arrays, width_cells, height_cells,
                          constants):
    """Max pixel size over the room's BG layers, with a cell-size fallback."""
    layer_name = definition["bgLayers"]
    layer_entries = layer_arrays.get(layer_name) if layer_name else None
    if layer_name and layer_entries is None:
        raise SystemExit(
            "%s: unknown bgLayers array %r" % (definition["name"], layer_name)
        )

    context = definition["name"] + " pixel size"
    widths = [
        eval_integer(entry["pixelWidth"], constants, context)
        for entry in layer_entries or []
        if entry.get("pixelWidth")
    ]
    heights = [
        eval_integer(entry["pixelHeight"], constants, context)
        for entry in layer_entries or []
        if entry.get("pixelHeight")
    ]
    pixel_width = max(widths) if widths else width_cells * 256
    pixel_height = max(heights) if heights else height_cells * 256
    return pixel_width, pixel_height


# ---------------------------------------------------------------------------
# Gameplay tables: enemy stats, souls, equipment, room object ids
# ---------------------------------------------------------------------------

def parse_item_ids():
    """ITEM_ID_* -> numeric id, and numeric id -> macro suffix."""
    text = read_text(INCLUDE / "constants" / "item_ids.h")
    by_name = {}
    by_value = {}
    for match in re.finditer(r"#define\s+(ITEM_ID_\w+)\s+(0x[0-9A-Fa-f]+|\d+)", text):
        name = match.group(1)
        value = int(match.group(2), 0)
        by_name[name] = value
        by_value[value] = name[len("ITEM_ID_"):]
    if not by_name:
        raise SystemExit("item_ids.h: no ITEM_ID_* defines")
    return by_name, by_value


def split_array_entries(body):
    """Split an initializer body into (index expression, entry body) pairs.

    Handles indexed entries ([ENEMY_ID_BAT] = { ... }) and nested braces such
    as .stats = { 0, 2, 0, 0 }.  Sequential entries have a None index.
    """
    entries = []
    pending = None
    i = 0
    while i < len(body):
        match = re.match(r"\s*\[([^\]]+)\]\s*=\s*", body[i:])
        if match:
            pending = match.group(1).strip()
            i += match.end()
            continue
        if body[i] == "{":
            depth = 1
            j = i + 1
            while j < len(body) and depth:
                if body[j] == "{":
                    depth += 1
                elif body[j] == "}":
                    depth -= 1
                j += 1
            entries.append((pending, body[i + 1:j - 1]))
            pending = None
            i = j
            continue
        i += 1
    return entries


def parse_gameplay_array(text, symbol):
    """Entries of `const struct X sSymbol[] = { ... };` in source order."""
    match = re.search(
        r"^const struct \w+\s+%s\[\]\s*=\s*\{(.*?)^\};" % re.escape(symbol),
        text, re.S | re.M,
    )
    if not match:
        raise SystemExit("gameplay: %s[] not found" % symbol)
    return split_array_entries(match.group(1))


def numeric(fields, key, constants, context, default=0):
    raw = (fields.get(key) or "").strip()
    if not raw:
        return default
    return eval_integer(raw, constants, context)


def camel_words(name):
    """WingedSkeleton -> 'Winged Skeleton'."""
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", name).strip()


def skill_label(func_name):
    """SkillWingedSkeletonUse -> 'Winged Skeleton'.

    Shared handlers are written Skill_Skeleton_ZombieSoldier_..._Use; show the
    first family member.  Empty when the entry has no update function.
    """
    name = func_name
    if name.startswith("Skill"):
        name = name[len("Skill"):]
    elif name.startswith("Enemy"):
        name = name[len("Enemy"):]
    else:
        return ""
    for suffix in ("Use", "Create", "Update"):
        if name.endswith(suffix):
            name = name[:-len(suffix)]
            break
    name = name.strip("_")
    if "_" in name:
        name = name.split("_", 1)[0]
    return camel_words(name)


def item_label(encoded, item_by_value):
    """Enemy drops store item id + 1; 0 means no drop."""
    if encoded <= 0:
        return None
    item_id = encoded - 1
    suffix = item_by_value.get(item_id)
    return readable_constant(suffix) if suffix else "Item %d" % item_id


def build_gameplay(constants, enemy_by_value, item_by_value, object_by_name,
                   object_by_value):
    soul_type_names = {0: "red", 1: "blue", 2: "yellow", 3: "ability"}

    enemy_entries = parse_gameplay_array(
        read_text(SRC_DATA / "enemy_data.c"), "sEnemyData")
    enemies = []
    for index_expression, body in enemy_entries:
        if index_expression is None:
            raise SystemExit("sEnemyData: entry without [ENEMY_ID_*] index")
        context = "sEnemyData[%s]" % index_expression
        fields = parse_fields(body)
        enemy_id = eval_integer(index_expression, constants, context)
        suffix = enemy_by_value.get(enemy_id, "ENEMY_%d" % enemy_id)
        # Omitted soulType is RED: the first entry (Bat) drops a red soul.
        soul_type = numeric(fields, "soulType", constants, context, 0)
        drop0 = numeric(fields, "dropItem0", constants, context)
        drop1 = numeric(fields, "dropItem1", constants, context)
        enemies.append({
            "id": enemy_id,
            "idName": suffix,
            "name": readable_constant(suffix),
            "hp": numeric(fields, "hp", constants, context),
            "mp": numeric(fields, "mp", constants, context),
            "exp": numeric(fields, "exp", constants, context),
            "attack": numeric(fields, "attack", constants, context),
            "defense": numeric(fields, "defense", constants, context),
            "soulRate": numeric(fields, "soulRate", constants, context),
            "soulType": soul_type_names.get(soul_type),
            "soulIndex": numeric(fields, "soulIndex", constants, context),
            "dropItem0": item_label(drop0, item_by_value),
            "dropItem1": item_label(drop1, item_by_value),
            "dropItemId0": drop0 - 1 if drop0 > 0 else None,
            "dropItemId1": drop1 - 1 if drop1 > 0 else None,
            "dropRate0": numeric(fields, "dropRate0", constants, context),
            "dropRate1": numeric(fields, "dropRate1", constants, context),
            "resist": numeric(fields, "resist", constants, context),
            "weak": numeric(fields, "flags_1C", constants, context),
        })

    def indexed_entries(path, symbol, keys):
        entries = []
        for index_expression, body in parse_gameplay_array(read_text(path), symbol):
            context = "%s[%s]" % (symbol, index_expression or len(entries))
            fields = parse_fields(body)
            index = (eval_integer(index_expression, constants, context)
                     if index_expression else len(entries))
            entry = {"index": index}
            for key in keys:
                entry[key] = numeric(fields, key, constants, context)
            entry["updateFunc"] = (fields.get("updateFunc") or "").strip()
            entry["name"] = skill_label(entry["updateFunc"]) or None
            entries.append(entry)
        return entries

    red_souls = indexed_entries(
        SRC_DATA / "soul_info_red.c", "sSomaRedSoulInfo",
        ("castAnimKind", "mpCost", "activeEntityLimit", "baseAttack",
         "attackAttributes", "param"),
    )
    red_shots = indexed_entries(
        SRC_DATA / "red_soul_data.c", "sRedSoulShotInfo",
        ("velX", "velY", "accelY", "graphicsIndex", "frame", "animation",
         "param", "song", "flags", "spin"),
    )
    blue_souls = indexed_entries(
        SRC_DATA / "soul_info_blue.c", "sBlueSoulInfo",
        ("mpPerSecond", "activationFlags", "effectParam", "effectValue"),
    )
    yellow_souls = indexed_entries(
        SRC_DATA / "soul_info_yellow.c", "sYellowSoulInfo",
        ("allowUnforcedRestart", "effectParam", "effectValue"),
    )

    def equipment_entries(path, symbol, keys):
        entries = []
        for index, (_, body) in enumerate(
                parse_gameplay_array(read_text(path), symbol)):
            context = "%s[%d]" % (symbol, index)
            fields = parse_fields(body)
            name_macro = (fields.get("name") or "").strip()
            suffix = (name_macro[len("ITEM_ID_"):]
                      if name_macro.startswith("ITEM_ID_") else name_macro)
            entry = {
                "index": index,
                "id": eval_integer(name_macro, constants, context) if name_macro else None,
                "idName": suffix,
                "name": readable_constant(suffix) if suffix else None,
            }
            for key in keys:
                entry[key] = numeric(fields, key, constants, context)
            entries.append(entry)
        return entries

    weapons = equipment_entries(
        SRC_DATA / "item_data.c", "sWeaponInfo",
        ("price", "attack", "defense", "attackAttributes", "attackAnimKind"),
    )
    armor = equipment_entries(
        SRC_DATA / "item_data.c", "sArmorInfo",
        ("price", "attack", "defense", "type"),
    )
    consumables = equipment_entries(
        SRC_DATA / "item_data.c", "sConsumableInfo",
        ("price", "effect", "value"),
    )

    platform_names = (
        "SWINGING_PLATFORM", "VERTICAL_PLATFORM", "HORIZONTAL_PLATFORM",
        "CRUMBLING_PLATFORM", "PENDULUM_PLATFORM", "ROTATING_PLATFORM",
    )
    platform_objects = {}
    for name in platform_names:
        value = object_by_name.get("OBJECT_ID_" + name)
        if value is not None:
            platform_objects[camel_from_macro(name)] = value

    return {
        "enemyTemplates": enemies,
        "redSouls": red_souls,
        "redShots": red_shots,
        "blueSouls": blue_souls,
        "yellowSouls": yellow_souls,
        "weapons": weapons,
        "armor": armor,
        "consumables": consumables,
        "objects": [
            {"id": value, "idName": suffix, "name": readable_constant(suffix)}
            for value, suffix in sorted(object_by_value.items())
        ],
        "platformObjects": platform_objects,
        # Aria of Sorrow starts Soma with the Baselard and Casual Clothes;
        # both records come from sWeaponInfo / sArmorInfo above.
        "playerDefaults": {"weapon": "BASELARD", "armor": "CASUAL_CLOTHES"},
    }


def build_rooms(definitions, cells, entities, transitions, areas, enemy_by_name,
                enemy_by_value, layer_arrays, object_by_value, constants):
    area_by_macro = {area["macro"]: area["id"] for area in areas}
    area_by_macro.update({"AREA_" + area["macro"]: area["id"] for area in areas})
    area_name = {area["id"]: area["name"] for area in areas}

    # Cell statistics per (area, room).
    room_cells = defaultdict(list)
    for (x, y), cell in cells.items():
        room_cells[(cell["area"], cell["room"])].append((x, y))

    # Key of every definition, and (area, room) -> definition for the map.
    key_by_name = {}
    map_definition = {}
    for definition in definitions:
        area = area_by_macro.get(definition["area_macro"]) if definition["area_macro"] else None
        match = None
        if area is not None:
            area_short = definition["area_macro"]
            base = "".join(word.capitalize() for word in area_short.split("_"))
            match = re.fullmatch("s" + re.escape(base) + r"(\d\d)", definition["name"])
        if match:
            room = int(match.group(1))
            key = "%s_%02d" % (definition["area_macro"], room)
            regular_room = room
        else:
            key = definition["name"][1:] if definition["name"].startswith("s") else definition["name"]
            regular_room = None

        comment = definition["comment"]
        comment_room = comment["room"] if comment else None
        if regular_room is not None:
            if comment_room is not None and comment_room != regular_room:
                raise SystemExit(
                    "%s: comment room %d disagrees with name room %d"
                    % (definition["name"], comment_room, regular_room)
                )
            order_room = regular_room
        else:
            order_room = comment_room

        definition["area"] = area
        definition["room"] = order_room
        definition["key"] = key
        definition["inMap"] = (
            area is not None and order_room is not None
            and (area, order_room) in room_cells
        )
        key_by_name[definition["name"]] = key
        if definition["inMap"]:
            pair = (area, order_room)
            if pair in map_definition:
                raise SystemExit("duplicate definition for map room %r" % (pair,))
            map_definition[pair] = definition

    if set(map_definition) != set(room_cells):
        missing = sorted(set(room_cells) - set(map_definition))
        extra = sorted(set(map_definition) - set(room_cells))
        raise SystemExit("map/definition mismatch: missing=%r extra=%r" % (missing, extra))

    if len(set(key_by_name.values())) != len(key_by_name):
        raise SystemExit("duplicate room keys")

    in_map_rooms = []
    special_rooms = []
    for definition in definitions:
        comment = definition["comment"]
        if comment is None:
            raise SystemExit("%s: no generation comment" % definition["name"])

        pair = (definition["area"], definition["room"])
        if definition["inMap"]:
            cell_list = room_cells[pair]
            xs = [x for x, _ in cell_list]
            ys = [y for _, y in cell_list]
            map_x = min(xs)
            map_y = min(ys)
            bbox_width = max(xs) - map_x + 1
            bbox_height = max(ys) - map_y + 1
            if (definition["mapX"], definition["mapY"]) != (map_x, map_y):
                raise SystemExit(
                    "%s: .mapX/.mapY (%d, %d) != map bbox (%d, %d)"
                    % (definition["name"], definition["mapX"], definition["mapY"],
                       map_x, map_y)
                )
            if (comment["comment_x"], comment["comment_y"]) != (map_x, map_y):
                raise SystemExit(
                    "%s: comment map cell (%d, %d) != map bbox (%d, %d)"
                    % (definition["name"], comment["comment_x"], comment["comment_y"],
                       map_x, map_y)
                )
            if comment["width"] is not None and (
                (comment["width"], comment["height"]) != (bbox_width, bbox_height)
            ):
                raise SystemExit(
                    "%s: comment dimensions %dx%d != map bbox %dx%d"
                    % (definition["name"], comment["width"], comment["height"],
                       bbox_width, bbox_height)
                )
            width = comment["width"] if comment["width"] is not None else bbox_width
            height = comment["height"] if comment["height"] is not None else bbox_height
            cell_count = len(cell_list)
            save = any(cells[position]["save"] for position in cell_list)
            warp = any(cells[position]["warp"] for position in cell_list)
            area = definition["area"]
            room = definition["room"]
        else:
            width = comment["width"] if comment["width"] is not None else 0
            height = comment["height"] if comment["height"] is not None else 0
            map_x = definition["mapX"]
            map_y = definition["mapY"]
            cell_count = 0
            save = False
            warp = False
            # Not in the castle map: use sentinel values and sort last by key.
            area = -1
            room = -1

        pixel_width, pixel_height = room_pixel_dimensions(
            definition, layer_arrays, width, height, constants
        )

        # Follow the definition's .entityRecords pointer; save and warp rooms
        # reuse the shared sCorridor14Entities / sCorridor01Entities arrays.
        records = None
        if definition["entityRecords"] is not None:
            records = entities.get(definition["entityRecords"])
        if records is None:
            # Fallback for a missing/NULL pointer: the room-name array.
            records = entities.get(definition["name"] + "Entities", [])
        by_kind = {key: 0 for key in KIND_KEYS.values()}
        enemy_ids = []
        for record in records:
            kind_macro = record.get("kind", "")
            suffix = kind_macro[len("ROOM_ENTITY_KIND_"):] if kind_macro.startswith("ROOM_ENTITY_KIND_") else ""
            if suffix not in KIND_KEYS:
                raise SystemExit("%s: unknown kind %r" % (definition["name"], kind_macro))
            by_kind[KIND_KEYS[suffix]] += 1
            if KIND_KEYS[suffix] == "enemy":
                enemy_id = resolve_enemy_id(record.get("entityId", ""), enemy_by_name)
                if enemy_id not in enemy_ids:
                    enemy_ids.append(enemy_id)

        comment_enemies = comment["enemies"]
        if len(comment_enemies) == len(enemy_ids):
            enemies = [
                {"id": enemy_id, "name": name}
                for enemy_id, name in zip(enemy_ids, comment_enemies)
            ]
        else:
            enemies = [
                {"id": enemy_id, "name": fallback_enemy_name(enemy_id, enemy_by_value)}
                for enemy_id in enemy_ids
            ]

        item_records = [
            record for record in records
            if KIND_KEYS.get(record.get("kind", "")[len("ROOM_ENTITY_KIND_"):]) in ITEM_KIND_KEYS
        ]
        comment_items = comment["items"]
        if len(comment_items) == len(item_records):
            item_names = list(comment_items)
        else:
            item_names = [fallback_item_name(record) for record in item_records]
        seen_items = set()
        items = []
        for name in item_names:
            if name in seen_items:
                continue
            seen_items.add(name)
            items.append({"name": name})

        # One record per source entry, in source order.  Shared arrays
        # (sCorridor01Entities / sCorridor14Entities) are repeated for each
        # room that points at them, exactly like the game does.
        enemy_names_by_id = {enemy["id"]: enemy["name"] for enemy in enemies}
        entity_records = []
        item_cursor = 0
        for record in records:
            kind_macro = record.get("kind", "")
            suffix = kind_macro[len("ROOM_ENTITY_KIND_"):] if kind_macro.startswith("ROOM_ENTITY_KIND_") else ""
            kind_name = KIND_KEYS[suffix]
            entity_id = resolve_entity_id(
                record, kind_name, enemy_by_name, constants,
                definition["name"] + " entityId",
            )
            if kind_name == "enemy":
                name = enemy_names_by_id.get(entity_id)
                if name is None:
                    name = fallback_enemy_name(entity_id, enemy_by_value)
            elif kind_name in ITEM_KIND_KEYS:
                name = item_names[item_cursor]
                item_cursor += 1
            elif kind_name == "object":
                name = object_name(entity_id, object_by_value)
            else:
                # Pickup sources carry no room-comment or OBJECT_ID name.
                name = "Pickup Source"
            def spawn_param(key):
                raw = (record.get(key) or "").strip()
                if not raw:
                    return None
                return eval_integer(
                    raw, constants, definition["name"] + " " + key
                )

            entity_records.append({
                "x": eval_integer(
                    record.get("x", "0"), constants,
                    definition["name"] + " entity x",
                ),
                "y": eval_integer(
                    record.get("y", "0"), constants,
                    definition["name"] + " entity y",
                ),
                "kind": eval_integer(
                    kind_macro, constants, definition["name"] + " entity kind"
                ),
                "kindName": kind_name,
                "entityId": entity_id,
                "name": name,
                "spawnParam0": spawn_param("spawnParam0"),
                "spawnParam1": spawn_param("spawnParam1"),
            })

        transitions_out = []
        for entry in transitions.get(definition["name"], []):
            destination = key_by_name.get(entry["destination"])
            if destination is None:
                # The contract says: fall back to the definition name.
                destination = entry["destination"]
            transitions_out.append({
                "destination": destination,
                "cellX": entry["cellX"],
                "cellY": entry["cellY"],
            })

        room_document = {
            "key": definition["key"],
            "area": area,
            "areaName": area_name.get(area, "") if area >= 0 else "",
            "room": room,
            "mapX": map_x,
            "mapY": map_y,
            "widthCells": width,
            "heightCells": height,
            "pixelWidth": pixel_width,
            "pixelHeight": pixel_height,
            "cells": cell_count,
            "save": save,
            "warp": warp,
            "inMap": definition["inMap"],
            "entities": {
                "total": len(records),
                "byKind": by_kind,
                "enemies": enemies,
                "items": items,
            },
            "entityRecords": entity_records,
            "transitions": transitions_out,
        }
        if definition["inMap"]:
            in_map_rooms.append(room_document)
        else:
            special_rooms.append(room_document)

    in_map_rooms.sort(key=lambda room: (room["area"], room["room"]))
    special_rooms.sort(key=lambda room: room["key"])
    return in_map_rooms + special_rooms


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    areas = parse_areas()
    area_by_macro = {area["macro"]: area["id"] for area in areas}
    area_by_macro.update({"AREA_" + area["macro"]: area["id"] for area in areas})

    enemy_by_name, enemy_by_value = parse_enemy_ids()
    object_by_name, object_by_value = parse_object_ids()
    item_by_name, item_by_value = parse_item_ids()
    parse_entity_kinds()  # validates the header, kinds are handled by name
    constants = parse_integer_constants()

    all_cells, cells = parse_map_cells(area_by_macro)
    edges = parse_map_edges()
    breakable_walls = parse_breakable_walls()

    definitions, entity_arrays, transition_arrays, room_source_files = collect_room_sources()
    layer_arrays = parse_room_layers()
    rooms = build_rooms(
        definitions, cells, entity_arrays, transition_arrays, areas,
        enemy_by_name, enemy_by_value, layer_arrays, object_by_value, constants,
    )

    cells_document = []
    for (x, y) in sorted(cells, key=lambda position: (position[1], position[0])):
        cell = cells[(x, y)]
        top, left = edges[(x, y)]
        cells_document.append({
            "x": x,
            "y": y,
            "area": cell["area"],
            "room": cell["room"],
            "save": cell["save"],
            "warp": cell["warp"],
            "edges": {"top": EDGE_NAMES[top], "left": EDGE_NAMES[left]},
        })

    areas_document = []
    for area in areas:
        area_cells = [cell for cell in cells.values() if cell["area"] == area["id"]]
        area_rooms = {(cell["area"], cell["room"]) for cell in area_cells}
        areas_document.append({
            "id": area["id"],
            "name": area["name"],
            "short": area["short"],
            "cellCount": len(area_cells),
            "roomCount": len(area_rooms),
        })

    unique_map_rooms = {(cell["area"], cell["room"]) for cell in cells.values()}
    save_cell_count = sum(1 for cell in cells.values() if cell["save"])
    warp_cell_count = sum(1 for cell in cells.values() if cell["warp"])

    gameplay = build_gameplay(
        constants, enemy_by_value, item_by_value, object_by_name, object_by_value)

    document = {
        "meta": {
            "gameDataVersion": GAME_DATA_VERSION,
            "mapWidth": MAP_WIDTH,
            "mapHeight": MAP_HEIGHT,
            "cellCount": len(cells_document),
            "roomCountInMap": len(unique_map_rooms),
            "roomDefinitionCount": len(definitions),
            "saveCellCount": save_cell_count,
            "warpCellCount": warp_cell_count,
            "areaCount": len(areas_document),
            "breakableWallCount": len(breakable_walls),
            "sourceFiles": ["src/data/castle_map.c"] + room_source_files,
            "gameplaySourceFiles": [
                "src/data/enemy_data.c",
                "src/data/soul_info_red.c",
                "src/data/soul_info_blue.c",
                "src/data/soul_info_yellow.c",
                "src/data/red_soul_data.c",
                "src/data/item_data.c",
            ],
        },
        "areas": areas_document,
        "cells": cells_document,
        "rooms": rooms,
        "breakableWalls": breakable_walls,
        "gameplay": gameplay,
    }

    # Serialize once so demo/data/castle.json and game/data/castle.json are
    # byte-identical.
    serialized = json.dumps(document, indent=2, ensure_ascii=False) + "\n"
    payload = serialized.encode("utf-8")
    digest = hashlib.sha256(payload).hexdigest()
    for path in OUT_PATHS:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)

    # ------------------------------------------------------------------
    # Self-check against the benchmarks in demo/DATA_SCHEMA.md.
    # ------------------------------------------------------------------
    expected_area_cells = {
        "RESERVOIR": 179,
        "CORRIDOR": 125,
        "GARDEN": 87,
        "REALM": 84,
        "TOP_FLOOR": 67,
        "CHAPEL": 67,
        "QUARTERS": 64,
        "DANCE_HALL": 60,
        "ARENA": 58,
        "CLOCK_TOWER": 57,
        "STUDY": 50,
        "FORBIDDEN": 34,
    }
    actual_area_cells = {
        areas[area["id"]]["macro"]: area["cellCount"] for area in areas_document
    }

    checks = [
        ("assigned map cells", len(all_cells), MAP_WIDTH * MAP_HEIGHT),
        ("non-empty cells", document["meta"]["cellCount"], 932),
        ("save cells", save_cell_count, 20),
        ("warp cells", warp_cell_count, 8),
        ("unique (area, room) in map", len(unique_map_rooms), 343),
        ("RoomDefinition definitions", len(definitions), 368),
        ("areas", len(areas_document), 12),
        ("breakable walls", len(breakable_walls), 13),
    ]
    failed = False
    print("self-check (demo/DATA_SCHEMA.md):")
    for label, actual, expected in checks:
        status = "OK" if actual == expected else "FAIL"
        failed = failed or actual != expected
        print("  %-30s %6s (expected %s) %s" % (label, actual, expected, status))

    print("area cells:")
    for macro in sorted(expected_area_cells):
        actual = actual_area_cells.get(macro)
        expected = expected_area_cells[macro]
        status = "OK" if actual == expected else "FAIL"
        failed = failed or actual != expected
        print("  %-14s %4s (expected %s) %s" % (macro, actual, expected, status))

    rooms_in_map = sum(1 for room in rooms if room["inMap"])
    rooms_special = len(rooms) - rooms_in_map
    entity_record_total = sum(len(room["entityRecords"]) for room in rooms)
    print("diagnostics:")
    print("  room comments parsed            %d/%d" % (
        sum(1 for definition in definitions if definition["comment"]), len(definitions)))
    print("  rooms in map / special          %d / %d" % (rooms_in_map, rooms_special))
    print("  entity arrays                   %d" % len(entity_arrays))
    print("  rooms without own entity array  %d" % (
        sum(1 for definition in definitions
            if definition["name"] + "Entities" not in entity_arrays)))
    print("  shared .entityRecords pointers  %d" % (
        sum(1 for definition in definitions
            if definition["entityRecords"] is not None
            and definition["entityRecords"] != definition["name"] + "Entities")))
    print("  entity records                  %d" % entity_record_total)
    print("  transition arrays               %d (entries %d)" % (
        len(transition_arrays), sum(len(entries) for entries in transition_arrays.values())))
    print("  edge rows                       %d x %d bytes" % (len(edges) // MAP_WIDTH, MAP_WIDTH // 2))
    print("  BG layer arrays                 %d" % len(layer_arrays))
    print("outputs:")
    for path in OUT_PATHS:
        print("  %s (%d bytes)" % (path, path.stat().st_size))
    print("  sha256                          %s" % digest)

    # ------------------------------------------------------------------
    # Game-data extension checks (game/GAME_DESIGN.md).
    # ------------------------------------------------------------------
    print("self-check (game/GAME_DESIGN.md):")
    extension_checks = [
        ("gameDataVersion", document["meta"]["gameDataVersion"], GAME_DATA_VERSION),
        ("entityRecords total", entity_record_total, 2379),
    ]
    for label, actual, expected in extension_checks:
        status = "OK" if actual == expected else "FAIL"
        failed = failed or actual != expected
        print("  %-30s %6s (expected %s) %s" % (label, actual, expected, status))

    gameplay_checks = [
        ("enemy templates", len(gameplay["enemyTemplates"])),
        ("red souls", len(gameplay["redSouls"])),
        ("red soul shots", len(gameplay["redShots"])),
        ("blue souls", len(gameplay["blueSouls"])),
        ("yellow souls", len(gameplay["yellowSouls"])),
        ("weapons", len(gameplay["weapons"])),
        ("armor", len(gameplay["armor"])),
        ("consumables", len(gameplay["consumables"])),
        ("room object ids", len(gameplay["objects"])),
        ("platform object kinds", len(gameplay["platformObjects"])),
    ]
    for label, count in gameplay_checks:
        status = "OK" if count > 0 else "FAIL"
        failed = failed or count == 0
        print("  %-30s %6s %s" % (label, count, status))

    weapon_names = {weapon["idName"] for weapon in gameplay["weapons"]}
    armor_names = {piece["idName"] for piece in gameplay["armor"]}
    default_checks = [
        ("player weapon BASELARD", "BASELARD" in weapon_names),
        ("player armor CASUAL_CLOTHES", "CASUAL_CLOTHES" in armor_names),
    ]
    for label, ok in default_checks:
        status = "OK" if ok else "FAIL"
        failed = failed or not ok
        print("  %-30s %6s %s" % (label, "yes" if ok else "no", status))

    pixel_out_of_range = [
        (room["key"], room["pixelWidth"], room["pixelHeight"])
        for room in rooms
        if not (0 < room["pixelWidth"] <= 4096 and 0 < room["pixelHeight"] <= 4096)
    ]
    pixel_status = "OK" if not pixel_out_of_range else "FAIL"
    failed = failed or bool(pixel_out_of_range)
    print("  %-30s %6s (expected %s) %s" % (
        "pixel size 0 < w/h <= 4096", "%d bad" % len(pixel_out_of_range), "0 bad",
        pixel_status,
    ))
    for key, pixel_width, pixel_height in pixel_out_of_range:
        print("    %s: %dx%d" % (key, pixel_width, pixel_height))

    bounds_violations = []
    for room in rooms:
        offending = [
            record for record in room["entityRecords"]
            if not (0 <= record["x"] < room["pixelWidth"]
                    and 0 <= record["y"] < room["pixelHeight"])
        ]
        if offending:
            bounds_violations.append((room, offending))
    outside_count = sum(len(offending) for _, offending in bounds_violations)

    # Four ROM records sit outside their room's BG extent.  They are known
    # source-data anomalies: keep them unchanged, but require exactly this
    # set so a future parser regression cannot hide among them.
    known_out_of_bounds = [
        ("RESERVOIR_05", "Needles", 336, 704),
        ("EndingRoomDefinition", "Event Scene Controller", 138, 703),
        ("EndingRoomDefinition", "Event Scene Controller", 138, 703),
        ("BossRushGraham", "Graham", 256, 191),
    ]
    actual_out_of_bounds = [
        (room["key"], record["name"], record["x"], record["y"])
        for room, offending in bounds_violations
        for record in offending
    ]
    bounds_ok = sorted(actual_out_of_bounds) == sorted(known_out_of_bounds)
    failed = failed or not bounds_ok
    print("  %-30s %6s (expected %s) %s" % (
        "known entity bounds warnings", outside_count, len(known_out_of_bounds),
        "OK" if bounds_ok else "FAIL",
    ))
    if actual_out_of_bounds:
        print("warnings (entity records outside their room, kept unchanged):")
        for room, offending in bounds_violations:
            for record in offending:
                print("  %s %dx%d: %s (%d,%d) kind=%s entityId=%d" % (
                    room["key"], room["pixelWidth"], room["pixelHeight"],
                    record["name"], record["x"], record["y"],
                    record["kindName"], record["entityId"],
                ))
    if not bounds_ok:
        print("    unexpected out-of-bounds set:")
        for entry in actual_out_of_bounds:
            print("      %r" % (entry,))

    outputs_identical = OUT_PATHS[0].read_bytes() == OUT_PATHS[1].read_bytes()
    failed = failed or not outputs_identical
    print("  %-30s %6s (expected %s) %s" % (
        "demo/game output bytes", "same" if outputs_identical else "differ", "same",
        "OK" if outputs_identical else "FAIL",
    ))

    if failed:
        print("SELF-CHECK FAILED")
        return 1
    print("SELF-CHECK PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
