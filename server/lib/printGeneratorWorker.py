"""Generate approved Silhouette sheets and CLC's metric manual-punch sheets."""
from datetime import date
import hashlib
import io
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import warnings

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, EncodedStreamObject, NameObject, NumberObject

CROWNED_LANDSCAPE = "crowned-a4-landscape"
CROWNED_PORTRAIT = "crowned-a4"
CROWNED_PORTRAIT_SIX = "crowned-a4-portrait-six"
DAHLE_A4_PUNCH = "dahle-a4-punch"
DAHLE_LETTER_PUNCH = "dahle-letter-punch"
PORTRAIT_PRESETS = {CROWNED_PORTRAIT, CROWNED_PORTRAIT_SIX}
CROWNED_LANDSCAPE_GEOMETRY = json.loads(Path(__file__).with_name("crownedLandscapeGeometry.json").read_text())
CROWNED_PORTRAIT_GEOMETRY = json.loads(Path(__file__).with_name("crownedPortraitGeometry.json").read_text())
DAHLE_GEOMETRY = json.loads(Path(__file__).with_name("dahleA4PunchGeometry.json").read_text())
DAHLE_PAPER = {
    DAHLE_A4_PUNCH: ("a4", DAHLE_GEOMETRY["page"]),
    DAHLE_LETTER_PUNCH: ("letter", DAHLE_GEOMETRY["letterPage"]),
}
PORTRAIT_CARD = CROWNED_PORTRAIT_GEOMETRY["cardPixels"]
PORTRAIT_MARKS = CROWNED_PORTRAIT_GEOMETRY["registrationMillimeters"]

# The largest approved sheet is A4 at 7014 × 4960 pixels. Source cards keep their smaller cap.
APPROVED_PAPER = {
    "letter": {
        "name": "Letter", "version": 6, "width": "11in", "height": "8.5in",
        "registration_length": "8.04mm", "layout_pixels": (3300, 2550), "raster_pixels": (6600, 5100),
        "x": [140, 899, 1658, 2417], "y": [228, 1282],
    },
    "a4": {
        "name": "A4", "version": 5, "width": "297mm", "height": "210mm",
        # The rounded layout and the truncated Matplotlib registration raster differ.
        "registration_length": "9.4mm", "layout_pixels": (3508, 2480), "raster_pixels": (7014, 4960),
        "x": CROWNED_LANDSCAPE_GEOMETRY["cardPixels"]["x"], "y": CROWNED_LANDSCAPE_GEOMETRY["cardPixels"]["y"],
    },
    CROWNED_PORTRAIT: {
        "name": "Crowned A4", "version": 2, "width": "297mm", "height": "210mm",
        "registration_inset": f"{PORTRAIT_MARKS['inset']}mm", "registration_length": f"{PORTRAIT_MARKS['length']}mm",
        "layout_pixels": (2480, 3508), "raster_pixels": (7014, 4960),
        "x": PORTRAIT_CARD["x"], "y": PORTRAIT_CARD["y"],
    },
}
APPROVED_PAPER[CROWNED_LANDSCAPE] = {**APPROVED_PAPER["a4"], "name": "Crowned A4 Landscape"}
APPROVED_PAPER[CROWNED_PORTRAIT_SIX] = {**APPROVED_PAPER[CROWNED_PORTRAIT], "name": "Crowned A4 Portrait 3×2", "version": 1}
SKIPPED_SLOTS = {
    "letter": (4,), "a4": (4,),
    CROWNED_PORTRAIT_SIX: tuple(range(len(PORTRAIT_CARD["x"]) * CROWNED_PORTRAIT_GEOMETRY["sixCardRows"],
                                     len(PORTRAIT_CARD["x"]) * len(PORTRAIT_CARD["y"]))),
}
Image.MAX_IMAGE_PIXELS = max(width * height for width, height in (paper["raster_pixels"] for paper in APPROVED_PAPER.values()))
MAX_SOURCE_PIXELS = 16_000_000
warnings.simplefilter("error", Image.DecompressionBombWarning)
MAX_IMAGE_BYTES = 20 * 1024 * 1024
POINTS_PER_MM = 72 / 25.4
MPC_SOURCE_BLEED_MM = 25.4 / 8
FOIL_PROFILES = {
    "rainbow-v1": ("Rainbow foil", 16, 1.16),
    "surge-v1": ("Surge foil", 10, 1.12),
}
# The flag spreads thin strokes across corners too, for a heavier letter. Where the scan is clean, it redraws
# them with a smooth contour that is wider on darker ground.
TEXT_PROFILES = {
    "light-v1": ("Light text boost", False),
    "medium-v1": ("Medium text boost", True),
}
# Letter sizes are recognized in pixels of a Scryfall scan, about 300 PPI.
TEXT_SCAN_MM_PER_PIXEL = (0.078, 0.1)
MAX_LIGHT_LETTERS = 3000


def paper_key(request):
    size = request.get("paperSize", "letter")
    preset = request.get("printPreset")
    if preset is None and size in ("letter", "a4"):
        return size
    if preset in (CROWNED_PORTRAIT, CROWNED_PORTRAIT_SIX, CROWNED_LANDSCAPE) and size == "a4":
        return preset
    if isinstance(preset, str) and preset in DAHLE_PAPER and size == DAHLE_PAPER[preset][0]:
        return preset
    raise ValueError("Unsupported paper size and print preset")


def approved_geometry(source, recipe):
    if recipe == CROWNED_LANDSCAPE:
        # Crowned Landscape uses the upstream A4 v5 grid and registration marks.
        recipe = "a4"
    elif recipe == CROWNED_PORTRAIT_SIX:
        # The six-card recipe preserves the approved three-row grid, marks and feed orientation.
        recipe = CROWNED_PORTRAIT
    paper = APPROVED_PAPER[recipe]
    portrait = recipe in PORTRAIT_PRESETS
    paper_size = "a4" if portrait else recipe
    variant = "borderless" if portrait else "default"
    inset = paper.get("registration_inset", "10mm")
    sys.path.insert(0, str(source))
    import page_manager
    from enums import Orientation
    config = json.loads((source / "assets/layouts.json").read_text())
    orientation = Orientation.PORTRAIT if portrait else Orientation.LANDSCAPE
    layout = config["layouts"][paper_size]["standard"][variant]
    required = {"orientation": orientation.value, "version": paper["version"],
                "num_rows": len(paper["y"]), "num_cols": len(paper["x"]),
                "registration": {"length": paper["registration_length"]}}
    if layout != required or config["ppi"] != 300:
        raise ValueError(f"Upstream changed the approved {paper['name']} layout")
    if config["card_sizes"]["standard"]["width"] != "63mm" or config["card_sizes"]["standard"]["height"] != "88mm":
        raise ValueError("Upstream changed the approved card dimensions")
    if config["defaults"]["registration"][variant] != {"inset": inset, "thickness": "1mm", "length": "5mm"}:
        raise ValueError("Upstream changed the approved registration settings")
    dimensions = config["paper_sizes"][paper_size]
    if dimensions["width"] != paper["width"] or dimensions["height"] != paper["height"]:
        raise ValueError(f"Upstream changed {paper['name']} dimensions")
    geometry = page_manager.generate_layout(orientation=orientation, card_width="63mm", card_height="88mm",
        paper_width=paper["width"], paper_height=paper["height"], inset=inset, length="6.5mm", ppi=300)
    actual = [geometry.card_width_px, geometry.card_height_px, geometry.paper_width_px, geometry.paper_height_px,
              geometry.x_pos, geometry.y_pos]
    if actual != [744, 1039, *paper["layout_pixels"], paper["x"], paper["y"]]:
        raise ValueError(f"Upstream geometry is incompatible with the approved {paper['name']} cutting template")


def verified_image(source):
    source = Path(source)
    if not source.is_file() or source.stat().st_size > MAX_IMAGE_BYTES:
        raise ValueError("Missing image or image larger than 20 MiB")
    data = source.read_bytes()
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("Image larger than 20 MiB")
    with Image.open(io.BytesIO(data)) as image:
        if image.format not in ("JPEG", "PNG") or image.width * image.height > MAX_SOURCE_PIXELS:
            raise ValueError("Print faces must be bounded JPEG or PNG images")
        image.verify()
    return data


def image_metadata(image, data):
    return {"sha256": hashlib.sha256(data).hexdigest(), "width": image.width, "height": image.height,
            "mode": image.mode, "hasIccProfile": bool(image.info.get("icc_profile"))}


def image_copy(source, destination, *, meld_result=False):
    data = verified_image(source)
    with Image.open(io.BytesIO(data)) as image:
        image.load()  # Detect incomplete JPEG pixel data before calling upstream.
        metadata = image_metadata(image, data)
        if meld_result:
            artwork, _ = opaque_artwork(image)
            fit_meld_result(artwork, upstream=True).save(destination.with_suffix(".png"), "PNG")
            return metadata
        extension = ".jpg" if image.format == "JPEG" else ".png"
    destination.with_suffix(extension).write_bytes(data)
    return metadata


def validate_pdf(filename, count, recipe, *, upstream=False):
    dahle = recipe in DAHLE_PAPER
    if dahle:
        size, page = DAHLE_PAPER[recipe]
        media_box = [0, 0, *(value * POINTS_PER_MM for value in page)]
        description = f"portrait {'A4' if size == 'a4' else 'Letter'} punch"
    else:
        paper = APPROVED_PAPER[recipe]
        width, height = paper["raster_pixels"]
        portrait = recipe in PORTRAIT_PRESETS and not upstream
        page_width, page_height = (height, width) if portrait else (width, height)
        description = f"{'portrait' if portrait else 'landscape'} {paper['name']}"
        media_box = [0, 0, page_width * 72 / 600, page_height * 72 / 600]
    # Passing a filename makes pypdf read the entire file into BytesIO. A file stream
    # plus per-page cache eviction keeps validation proportional to one sheet.
    with open(filename, "rb") as stream:
        reader = PdfReader(stream, strict=True)
        if len(reader.pages) != count:
            raise ValueError(f"Expected {count} pages, got {len(reader.pages)}")
        for page in reader.pages:
            actual_box = list(map(float, page.mediabox))
            if page.rotation or any(abs(actual - expected) > 1e-5 for actual, expected in zip(actual_box, media_box)):
                raise ValueError(f"Generated PDF does not have unrotated {description} pages")
            objects = page["/Resources"]["/XObject"].get_object()
            images = [item.get_object() for item in objects.values() if item.get_object().get("/Subtype") == "/Image"]
            if dahle:
                if not 1 <= len(images) <= len(usable_slots(recipe)):
                    raise ValueError("Generated punch sheet does not contain the expected card images")
            elif len(images) != 1 or images[0]["/Width"] != width or images[0]["/Height"] != height:
                raise ValueError("Generated PDF does not contain the expected 600 PPI page image")
            if any(image["/ColorSpace"] != "/DeviceRGB" for image in images):
                raise ValueError("Generated PDF must contain DeviceRGB images")
            reader.resolved_objects.clear()
        reader.close()


def append_page_commands(page, writer, commands):
    overlay = DecodedStreamObject()
    overlay.set_data(("\n" + "\n".join(commands) + "\n").encode("ascii"))
    contents = page.raw_get("/Contents")
    contents = list(contents.get_object()) if isinstance(contents.get_object(), ArrayObject) else [contents]
    page[NameObject("/Contents")] = ArrayObject([*contents, writer._add_object(overlay)])


def identify_pages(filename, identification, labels, recipe="letter", *, refeed_front=False, proof_scale=False,
                   cut_guides=False, foil_profile=None, text_profile=None, text_cards=0):
    """Add vector identification in the sheet's printable margins."""
    values = [identification.get("requesterName"), identification.get("batchName")]
    if identification.get("version") != 1 or any(not isinstance(value, str) or not value
            or any(ord(char) < 32 or ord(char) > 126 for char in value) for value in values):
        raise ValueError("Page identification must use bounded printable text")
    if len(values[0]) > 48 or len(values[1]) > 96:
        raise ValueError("Page identification exceeds the approved margin")
    dahle = recipe in DAHLE_PAPER
    dahle_letter = recipe == DAHLE_LETTER_PUNCH
    marked_letter = dahle_letter and cut_guides
    generation_details = ""
    if "generatedDate" in identification:
        generated_date = identification["generatedDate"]
        try:
            if date.fromisoformat(generated_date).isoformat() != generated_date:
                raise ValueError("Noncanonical date")
        except (TypeError, ValueError) as error:
            raise ValueError("Page generation date must be YYYY-MM-DD") from error
        paper = "US Letter" if recipe == "letter" or dahle_letter else "A4"
        generation_details = f" | {paper} | Generated {generated_date}"
    if foil_profile is not None:
        generation_details += f" | {FOIL_PROFILES[foil_profile][0]}"
    if text_profile is not None:
        generation_details += f" | {TEXT_PROFILES[text_profile][0]}"
    elif text_cards:
        generation_details += f" | Text boost: {text_cards} {'card' if text_cards == 1 else 'cards'}"
    temporary = filename.with_suffix(".identified.pdf")
    with open(filename, "rb") as source:
        reader = PdfReader(source, strict=True)
        if len(labels) != len(reader.pages):
            raise ValueError("Every generated page requires its exact identification")
        writer = PdfWriter()
        writer.append(reader, import_outline=False)
        font = writer._add_object(DictionaryObject({NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"), NameObject("/BaseFont"): NameObject("/Courier")}))
        for index, page in enumerate(writer.pages):
            item = labels[index]
            label = item.get("label")
            if item.get("page") != index + 1 or item.get("phase") not in ("fronts", "backs") \
                    or not isinstance(label, str) or not 1 <= len(label) <= 96 \
                    or any(ord(char) < 32 or ord(char) > 126 for char in label):
                raise ValueError("Page label must identify its exact sheet and side")
            packet = f"{label} | {'FRONT' if item['phase'] == 'fronts' else 'BACK'}"
            if refeed_front and item["phase"] == "fronts":
                packet += " | REFEED FOR BACK"
            requester_label = "Prepared by" if dahle else "Queued by"
            requester = values[0] if proof_scale else f"{requester_label}: {values[0]}"
            batch = f"{'Recipe' if proof_scale else 'Batch'}: {values[1]}"
            resources = DictionaryObject(page["/Resources"])
            fonts = DictionaryObject(resources.get("/Font", DictionaryObject()).get_object())
            if "/CLCPageIdentity" in fonts:
                raise ValueError("Generated PDF already contains CLC page identification")
            fonts[NameObject("/CLCPageIdentity")] = font
            resources[NameObject("/Font")] = fonts
            page[NameObject("/Resources")] = resources
            portrait = recipe in PORTRAIT_PRESETS
            if portrait:
                # Upstream rotates portrait raster artwork counterclockwise into
                # landscape. Restore portrait on the PDF page without resampling.
                page.rotate(90)
                page.transfer_rotation_to_content()
            top = float(page.mediabox.top)
            # Portrait has more room above the first row. The landscape marks
            # start farther down, leaving space for two lines below their top edge.
            if marked_letter:
                # Each rotated line occupies one strip so the full-width cut
                # guides stay continuous through the side margins.
                strip_height = (DAHLE_GEOMETRY["trim"][1] + 2 * DAHLE_GEOMETRY["bleed"]) * POINTS_PER_MM
                rows = ((top / 2 + strip_height, requester + generation_details), (top / 2, batch), (top / 2 - strip_height, packet))
            elif dahle_letter:
                # The 3.2 mm top and bottom margins hold cut lines. Put the
                # labels in the left 8.95 mm margin, inside the printable area.
                rows = ((5.35, f"{requester}  |  {batch}"), (8.03, packet + generation_details))
            elif dahle:
                # Keep all three labels above the first strip's 12 mm cut line.
                rows = ((15, requester + generation_details), (22.5, batch), (30, packet))
            elif portrait:
                rows = ((18, requester + generation_details), (27, batch), (36, packet))
            else:
                rows = ((34, f"{requester}  |  {batch}"), (41, packet + generation_details))
            inset = 66
            # Courier's advance is 0.6 em. Allow room for the final glyph and for
            # rounding without shortening the packet or the manual refeed message.
            if marked_letter:
                room = strip_height - 6 * POINTS_PER_MM
            else:
                room = (top if dahle_letter else float(page.mediabox.width)) - 2 * inset - 1
            max_size = 6.8 if dahle_letter else 8 if portrait or dahle else 7
            commands = ["q", "0 g", "BT"]
            for offset, text in rows:
                if marked_letter:
                    size = max_size
                    advance = 0.6 * len(text) * size
                    span = min(advance, room)
                    commands.append(f"{100 * span / advance:.4f} Tz")
                    matrix = f"0 1 -1 0 {pdf_coordinates(6.6)} {offset - span / 2:.6f}"
                else:
                    size = min(max_size, room / (0.6 * len(text)))
                    if dahle_letter:
                        begin = (top - 0.6 * len(text) * size) / 2
                        matrix = f"0 1 -1 0 {pdf_coordinates(offset)} {begin:g}"
                    else:
                        matrix = f"1 0 0 1 {inset} {top - offset:g}"
                commands.extend((f"/CLCPageIdentity {size:.3f} Tf", f"{matrix} Tm",
                                 f"<{text.encode('ascii').hex()}> Tj"))
            commands.extend(("ET", "Q"))
            if proof_scale:
                scale_width = 50 * POINTS_PER_MM
                page_width = float(page.mediabox.width)
                if dahle_letter:
                    start, end = (top - scale_width) / 2, (top + scale_width) / 2
                    x = page_width - 5.15 * POINTS_PER_MM
                    commands.extend(("q 0 G 0.5 w", f"{x:.6f} {start:.6f} m {x:.6f} {end:.6f} l S",
                                     f"{x-2:.6f} {start:.6f} m {x+2:.6f} {start:.6f} l S",
                                     f"{x-2:.6f} {end:.6f} m {x+2:.6f} {end:.6f} l S",
                                     f"BT /CLCPageIdentity 7 Tf 0 1 -1 0 {x-4:g} {top / 2 - 11:g} Tm (50 mm) Tj ET Q"))
                else:
                    left = (page_width - scale_width) / 2
                    right = left + scale_width
                    y = 6 * POINTS_PER_MM
                    label_at = (left + right) / 2 - 11
                    commands.extend(("q 0 G 0.5 w", f"{left:.6f} {y:g} m {right:.6f} {y:g} l S",
                                     f"{left:.6f} {y-2:g} m {left:.6f} {y+2:g} l S",
                                     f"{right:.6f} {y-2:g} m {right:.6f} {y+2:g} l S",
                                     f"BT /CLCPageIdentity 7 Tf 1 0 0 1 {label_at:g} {y+4:g} Tm (50 mm) Tj ET Q"))
            append_page_commands(page, writer, commands)
        with open(temporary, "wb") as destination:
            writer.write(destination)
        reader.close()
    temporary.replace(filename)


def usable_slots(recipe):
    if recipe in DAHLE_PAPER:
        return list(range(DAHLE_GEOMETRY["columns"] * DAHLE_GEOMETRY["rows"]))
    paper = APPROVED_PAPER[recipe]
    return [slot for slot in range(len(paper["x"]) * len(paper["y"])) if slot not in SKIPPED_SLOTS.get(recipe, ())]


def dahle_source_bleed(size, source):
    width, height = size
    trim_width, trim_height = DAHLE_GEOMETRY["trim"]

    def matches(bleed):
        expected = (trim_width + 2 * bleed) / (trim_height + 2 * bleed)
        return abs(width / height / expected - 1) <= 0.005

    # MPC contributor files do not expose a trim box. Accept only the recognizable
    # 63 × 88 mm template with 1/8 in bleed or full-card artwork with a trim aspect.
    if source == "saved-mpc" and matches(MPC_SOURCE_BLEED_MM):
        return MPC_SOURCE_BLEED_MM
    if source in (None, "scryfall", "saved-mpc") and matches(0):
        return 0
    raise ValueError("Dahle punch artwork has no recognized 63 × 88 mm trim geometry. "
                     "Choose Scryfall or MPC artwork made for the 63 × 88 mm template.")


def opaque_artwork(image):
    if "A" not in image.getbands() and "transparency" not in image.info:
        return image.convert("RGB"), None
    rgba = image.convert("RGBA")
    rgb = Image.new("RGB", image.size, "white")
    alpha = rgba.getchannel("A")
    rgb.paste(rgba, mask=alpha)
    # Scryfall's PNG corners are transparent. Fill the corner pixels from the
    # artwork edge before extending it so rounded scans do not bleed white.
    opaque = alpha.point(lambda value: 255 if value >= 240 else 0)
    bounds = opaque.getbbox()
    if bounds is None:
        raise ValueError("Dahle punch artwork has no opaque card area")
    for y in range(image.height):
        sample_y = min(max(y, bounds[1]), bounds[3] - 1)
        row = opaque.crop((0, sample_y, image.width, sample_y + 1)).getbbox()
        if row is None:
            continue
        if sample_y != y:
            rgb.paste(rgb.crop((0, sample_y, image.width, sample_y + 1)), (0, y))
        left, _, right, _ = row
        if left:
            rgb.paste(rgb.getpixel((left, y)), (0, y, left, y + 1))
        if right < image.width:
            rgb.paste(rgb.getpixel((right - 1, y)), (right, y, image.width, y + 1))
    return rgb, alpha


def fit_meld_result(artwork, *, upstream=False):
    """Center the entire result in the trim and continue its edge colors into any margin."""
    import numpy as np

    trim_mm = DAHLE_GEOMETRY["trim"]
    pixels_per_mm = min(600 / 25.4, max(artwork.width / trim_mm[0], artwork.height / trim_mm[1]))
    trim = tuple(max(1, round(mm * pixels_per_mm)) for mm in trim_mm)
    artwork.thumbnail(trim, Image.Resampling.LANCZOS)
    target = trim
    if upstream:
        # The upstream recipe crops 1 mm on every edge before scaling to trim.
        # Put expendable pixels there so even the outermost printed text survives.
        target = tuple(math.ceil(px / (1 - 2 / mm)) for px, mm in zip(trim, trim_mm))
    extra_x, extra_y = target[0] - artwork.width, target[1] - artwork.height
    if not (extra_x or extra_y):
        return artwork
    left, top = extra_x // 2, extra_y // 2
    return Image.fromarray(np.pad(np.asarray(artwork), ((top, extra_y - top), (left, extra_x - left), (0, 0)),
                                  mode="edge"))


def color_luminance(color):
    red, green, blue = color
    return (54 * red + 183 * green + 19 * blue) / 256


def repair_scan_fringe(image, opacity):
    """Repair a dark outer pixel only where its color tracks the artwork just inside the edge."""
    width, height = image.size
    sides = (
        (height, (((0, y), (1, y), (2, y)) for y in range(1, height - 1))),
        (height, (((width - 1, y), (width - 2, y), (width - 3, y)) for y in range(1, height - 1))),
        (width, (((x, 0), (x, 1), (x, 2)) for x in range(1, width - 1))),
        (width, (((x, height - 1), (x, height - 2), (x, height - 3)) for x in range(1, width - 1))),
    )
    pixels = image.load()
    alpha = opacity.load() if opacity is not None else None
    corrections = []
    for length, positions in sides:
        candidates = []
        for edge_at, near_at, far_at in positions:
            if alpha is not None and any(alpha[point] != 255 for point in (edge_at, near_at, far_at)):
                continue
            edge, near, far = pixels[edge_at], pixels[near_at], pixels[far_at]
            edge_light, near_light, far_light = map(color_luminance, (edge, near, far))
            if not 0.15 * near_light < edge_light <= 0.8 * near_light or edge_light + 10 > min(near_light, far_light):
                continue
            if max(abs(a - b) for a, b in zip(near, far)) > 45:
                continue
            shade = edge_light / near_light
            if max(abs(a - b * shade) for a, b in zip(edge, near)) <= 16:
                candidates.append((edge_at, near, edge_light))
        if len(candidates) * 5 < length:
            continue
        # A one-pixel genuine frame can be dark too. Require substantial
        # brightness variation along the edge so flat outlines stay intact.
        levels = sorted(light for _, _, light in candidates)
        tenth = len(levels) // 10
        if levels[-1 - tenth] - levels[tenth] >= 12:
            corrections.extend(candidates)
    for point, color, _ in corrections:
        pixels[point] = color


def mirror_artwork_edges(image, pad):
    width, height = image.size
    # Reflect without repeating the outermost source pixels. Some scans have
    # a one-pixel fringe, and duplicating it makes a heavier seam at the trim.
    horizontal = Image.new("RGB", (width + 2 * pad, height))
    horizontal.paste(ImageOps.mirror(image.crop((1, 0, pad + 1, height))), (0, 0))
    horizontal.paste(image, (pad, 0))
    horizontal.paste(ImageOps.mirror(image.crop((width - pad - 1, 0, width - 1, height))), (width + pad, 0))
    padded = Image.new("RGB", (horizontal.width, height + 2 * pad))
    padded.paste(ImageOps.flip(horizontal.crop((0, 1, horizontal.width, pad + 1))), (0, 0))
    padded.paste(horizontal, (0, pad))
    padded.paste(ImageOps.flip(horizontal.crop((0, height - pad - 1, horizontal.width, height - 1))), (0, height + pad))
    return padded


def compensate_foil(artwork, profile):
    """Lift RGB midtones and chroma before the printer's own color transform."""
    import numpy as np

    _, lift, chroma_gain = FOIL_PROFILES[profile]
    weights = np.asarray((54, 183, 19), dtype=np.float32) / 256
    corrected = Image.new("RGB", artwork.size)
    # Process bounded row blocks so a full-sized image does not need multiple
    # whole-image float buffers in addition to the original and output pixels.
    for top in range(0, artwork.height, 256):
        bottom = min(top + 256, artwork.height)
        rgb = np.asarray(artwork.crop((0, top, artwork.width, bottom)), dtype=np.float32)
        luma = rgb @ weights
        level = luma / 255
        lifted = luma + 4 * lift * level * (1 - level)
        color = rgb - luma[..., None]
        # Bound the shared chroma gain using both ends of the RGB range. This
        # keeps neutrals neutral and avoids clipping individual color channels.
        light_room = (255 - lifted) / np.maximum(color.max(axis=2), 1e-6)
        dark_room = lifted / np.maximum(-color.min(axis=2), 1e-6)
        gain = np.minimum(chroma_gain, np.minimum(light_room, dark_room))
        result = np.rint(lifted[..., None] + color * gain[..., None]).clip(0, 255).astype("uint8")
        corrected.paste(Image.fromarray(result), (0, top))
    return corrected


def window_extreme(values, size, pick):
    """Sliding minimum or maximum over a square window, using doubling steps."""
    import numpy as np

    for axis in (0, 1):
        pad = [(0, 0)] * values.ndim
        pad[axis] = (size // 2, size // 2)
        values = np.moveaxis(np.pad(values, pad, "edge"), axis, 0)
        span = 1
        while span < size:
            step = min(span, size - span)
            values = pick(values[:-step], values[step:])
            span += step
        values = np.moveaxis(values, 0, axis)
    return values


def window_sum(values, radius):
    import numpy as np

    for axis in (0, 1):
        pad = [(0, 0)] * values.ndim
        pad[axis] = (radius + 1, radius)
        total = np.moveaxis(np.cumsum(np.pad(values, pad), axis=axis, dtype=np.float64), axis, 0)
        values = np.moveaxis(total[2 * radius + 1:] - total[:-2 * radius - 1], 0, axis)
    return values


def grow(mask):
    import numpy as np

    return window_extreme(mask.astype(np.uint8), 3, np.maximum) > 0


def connected_shapes(mask):
    """Label 8-connected shapes. Returns labels (0 is none), (top, bottom, left, right) boxes and areas."""
    import numpy as np

    edges = np.diff(np.pad(mask, ((0, 0), (1, 1))).astype(np.int8), axis=1)
    rows, starts = np.nonzero(edges == 1)
    ends = np.nonzero(edges == -1)[1]
    parent = list(range(len(rows)))

    def root(run):
        while parent[run] != run:
            parent[run] = parent[parent[run]]
            run = parent[run]
        return run

    first = np.searchsorted(rows, np.arange(mask.shape[0] + 1)).tolist()
    left, right = starts.tolist(), ends.tolist()
    for row in range(1, mask.shape[0]):
        above, below = first[row - 1], first[row]
        while above < first[row] and below < first[row + 1]:
            if left[above] <= right[below] and left[below] <= right[above]:
                a, b = root(above), root(below)
                if a != b:
                    parent[max(a, b)] = min(a, b)
            if right[above] < right[below]:
                above += 1
            else:
                below += 1
    _, ids = np.unique(np.array([root(run) for run in range(len(rows))], dtype=np.int64), return_inverse=True)
    count = int(ids.max()) + 1 if len(ids) else 0
    boxes = np.zeros((count, 4), dtype=np.int64)
    boxes[:, 0], boxes[:, 2] = mask.shape
    np.minimum.at(boxes[:, 0], ids, rows)
    np.maximum.at(boxes[:, 1], ids, rows + 1)
    np.minimum.at(boxes[:, 2], ids, starts)
    np.maximum.at(boxes[:, 3], ids, ends)
    labels = np.zeros(mask.shape, dtype=np.int64)
    labels[mask] = np.repeat(ids + 1, ends - starts)
    return labels, boxes, np.bincount(ids, weights=ends - starts, minlength=count)


def is_round(shape):
    """Whether the outline of a shape is a circle, whatever glyph is cut out of it."""
    import numpy as np

    spans = [np.maximum.accumulate(shape, axis) & np.flip(np.maximum.accumulate(np.flip(shape, axis), axis), axis)
             for axis in (0, 1)]
    filled = spans[0] | spans[1]
    y, x = ((np.arange(size) * 2 + 1) / size - 1 for size in shape.shape)
    circle = y[:, None] ** 2 + x ** 2 <= 1
    return (filled & circle).sum() >= .94 * (filled | circle).sum()


def find_light_text(rgb):
    """Find light letters that stand in a line on a dark area. Returns masks of thin and bold lettering."""
    import numpy as np

    card_height = rgb.shape[0]
    luma = rgb @ np.array([.299, .587, .114], dtype=np.float32)
    white = rgb.min(axis=2)
    nothing = np.zeros(luma.shape, dtype=bool)
    # An opening removes letter strokes and leaves the tone they are printed on.
    ground = window_extreme(window_extreme(luma, 13, np.minimum), 13, np.maximum)
    window = window_sum(np.ones_like(luma), 16)
    ground = window_sum(ground, 1) / window_sum(np.ones_like(luma), 1)
    light = window_sum((luma > 170).astype(np.float32), 16) / window
    dark = window_sum((luma < 60).astype(np.float32), 16) / window
    # The collector and copyright lines in a black border are often gray.
    footer = (dark > .6) & (np.arange(card_height)[:, None] >= .925 * card_height)
    mask = (luma - ground > 50) & (white > np.where(footer, 90, 140))
    labels, boxes, areas = connected_shapes(mask)
    if not len(boxes):
        return nothing, nothing
    height, width = boxes[:, 1] - boxes[:, 0], boxes[:, 3] - boxes[:, 2]
    middle, center = (boxes[:, 0] + boxes[:, 1]) / 2, (boxes[:, 2] + boxes[:, 3]) / 2
    # Judge a shape as a whole so that a letter next to bright artwork is never cut in two.
    # Mostly light surroundings mean these are gaps between dark letters.
    average = [np.bincount(labels[mask], weights=values[mask], minlength=len(boxes) + 1)[1:] / areas for values in (ground, light)]
    letter_size = (height <= 46) & (width <= 70) & (average[0] < 175) & (average[1] < .6)
    level, tone = np.zeros(len(boxes)), np.zeros(len(boxes))
    rounded = np.zeros(len(boxes), dtype=bool)
    for shape in np.nonzero(letter_size)[0]:
        top, bottom, left, right = boxes[shape]
        own = labels[top:bottom, left:right] == shape + 1
        level[shape], tone[shape] = np.percentile(white[top:bottom, left:right][own], (90, 80))
        rounded[shape] = height[shape] >= 18 and abs(height[shape] - width[shape]) <= 4 \
            and is_round(mask[top:bottom, left:right])
    needed = np.where(footer[boxes[:, 0], boxes[:, 2]], 120, 225)
    seeds = np.nonzero(letter_size & (average[1] < .5) & (height >= 4) & (areas >= 5) & (level > needed))[0]
    # A card holds several hundred letters. More shapes than this is artwork or grain.
    if not 0 < len(seeds) <= MAX_LIGHT_LETTERS:
        return nothing, nothing
    # Mana symbols are discs, duller than the letters beside them. A white one is large and, unlike a capital O, reaches
    # below the baseline of the letters beside it. Thickening a symbol would close its dark glyph.
    for shape in np.nonzero(rounded)[0]:
        top, bottom, left, right = boxes[shape]
        # Light details inside the glyph, such as a skull's eyes, belong to the symbol.
        inside = (middle > top) & (middle < bottom) & (center > left) & (center < right)
        beside = seeds[(np.abs(middle[seeds] - middle[shape]) < 12) & (np.abs(boxes[seeds, 2] - left) < 100)
                       & (height[seeds] >= height[shape] / 2) & ~rounded[seeds] & ~inside[seeds]]
        lower = not len(beside) or boxes[inside, 1].max() >= np.percentile(boxes[beside, 1], 25) + 2
        duller = tone[shape] < (np.median(tone[beside]) - 15 if len(beside) >= 3 else 230)
        if duller or (height[shape] >= 24 and lower):
            letter_size &= ~inside
    seeds = seeds[letter_size[seeds]]
    # Count the 4 x 4 pixel squares that fit inside the strokes to tell bold from thin.
    padded = np.pad(mask, ((0, 3), (0, 3)))
    solid = np.logical_and.reduce([padded[y:y + mask.shape[0], x:x + mask.shape[1]] for y in range(4) for x in range(4)])
    heavy = np.bincount(labels[solid], minlength=len(boxes) + 1)[1:]
    # The tone inside a stroke. Thin strokes have no inside and count as white.
    inner = mask & ~grow(~mask)
    core = np.full(len(boxes), 255.)
    for shape in np.nonzero(letter_size & (np.bincount(labels[inner], minlength=len(boxes) + 1)[1:] >= 6))[0]:
        area = np.s_[boxes[shape, 0]:boxes[shape, 1], boxes[shape, 2]:boxes[shape, 3]]
        core[shape] = np.median(white[area][inner[area] & (labels[area] == shape + 1)])

    accepted, short = [], []
    for shape in seeds:
        tall = height[shape]
        near = seeds[(np.abs(middle[seeds] - middle[shape]) < max(tall, 8) * .45)
                     & (boxes[seeds, 2] < boxes[shape, 3] + 60) & (boxes[seeds, 3] > boxes[shape, 2] - 60)
                     & (height[seeds] < tall * 2.2) & (height[seeds] > tall / 2.2)
                     & (np.abs(level[seeds] - level[shape]) <= 25)]
        same_baseline = (np.abs(boxes[near, 1] - boxes[shape, 1]) <= 2).sum()
        if len(near) >= 5 and same_baseline >= 4:
            accepted.append(shape)
        elif len(near) >= 3 and same_baseline >= 2:
            short.append(shape)
    if not accepted:
        return nothing, nothing
    # A short line, such as one last word, counts when it continues a block of accepted lines.
    known = np.array(accepted)
    for shape in short:
        block = ((np.abs(middle[known] - middle[shape]) < 2.6 * np.maximum(height[known], 12))
                 & (np.abs(boxes[known, 2] - boxes[shape, 2]) < 60) & (np.abs(level[known] - level[shape]) <= 25)
                 & (height[known] < height[shape] * 1.8) & (height[known] > height[shape] / 1.8))
        if block.sum() >= 2:
            accepted.append(shape)

    accepted = np.array(accepted)
    line = {}
    for shape in accepted:
        offset = np.abs(boxes[accepted, 1] - boxes[shape, 1])
        beside = accepted[(offset <= 3) & (np.abs(boxes[accepted, 2] - boxes[shape, 2]) < 200)]
        whole = accepted[offset <= 4]
        bold = np.median(height[whole]) >= 14 and heavy[whole].sum() >= .13 * areas[whole].sum()
        line[shape] = (np.percentile(boxes[beside, 0], 10), np.median(boxes[beside, 1]), np.median(level[whole]), bold)
    # Then pick up the capitals, descenders, dashes and punctuation beside those letters.
    waiting = np.nonzero(letter_size & (level > np.minimum(needed, 190)))[0]
    frontier = accepted
    while len(frontier):
        if len(line) > MAX_LIGHT_LETTERS:
            return nothing, nothing
        waiting = waiting[~np.isin(waiting, list(line))]
        top, bottom, tone = np.array([line[shape][:3] for shape in frontier]).T
        tall = bottom - top
        box = boxes[waiting][:, :, None]
        beside = ((box[:, 2] < boxes[frontier, 3] + 16) & (box[:, 3] > boxes[frontier, 2] - 16)
                  # A solid shape that is duller than the letters is a mana symbol or part of the frame.
                  & (core[waiting][:, None] > tone - 35)
                  & (box[:, 0] >= top - .35 * tall - 2) & (box[:, 1] <= bottom + .55 * tall + 2)
                  # The dot of an i can end above the other letters. It stands right over its own stem.
                  & ((box[:, 1] > top + .2 * tall)
                     | ((areas[waiting][:, None] >= 4) & (level[waiting][:, None] > tone - 35)
                        & (box[:, 3] - box[:, 2] <= .3 * tall) & (box[:, 1] - box[:, 0] <= .3 * tall)
                        & (center[waiting][:, None] >= boxes[frontier, 2]) & (center[waiting][:, None] <= boxes[frontier, 3])
                        & (box[:, 1] <= boxes[frontier, 0]) & (box[:, 1] >= boxes[frontier, 0] - .4 * tall))))
        found = beside.any(axis=1)
        line.update((shape, line[frontier[near]]) for shape, near in zip(waiting[found], beside[found].argmax(axis=1)))
        frontier = waiting[found]
    kind = np.zeros(len(boxes) + 1, dtype=np.uint8)
    # Part of a stroke that runs into equally bright artwork is not in the mask. Do not redraw such a letter.
    merged = (white > 200) & ~mask
    grain = []
    for shape, (_, baseline, tone, bold) in line.items():
        kind[shape + 1] = 1
        if bold:
            top, bottom, left, right = boxes[shape]
            around = np.s_[max(0, top - 1):bottom + 1, max(0, left - 1):right + 1]
            own = labels[around] == shape + 1
            # Pixels away from every full-bright one are not strokes: they fade behind artwork or are background grain.
            stray = (own & ~grow(own & (white[around] > level[shape] - 50))).sum()
            touches = (grow(own) & merged[around]).sum()
            # A shape that is duller than the line is artwork or frame showing between the letters.
            duller = level[shape] < tone - 35
            kind[shape + 1] = 0 if touches > 2 or duller or stray > min(12, .1 * areas[shape]) else 2
            grain.append((bold, baseline, stray, areas[shape]))
        else:
            # Beside thin letters, the dots of a coarse print pass for punctuation.
            grain.append((bold, baseline, areas[shape] <= 3, 1))
    # On a textured ground the grain clings to a few letters, so the whole line decides. Descenders end lower.
    weights, baselines, strays, sizes = np.array(grain, dtype=np.float64).T
    for shape, (_, baseline, _, bold) in line.items():
        row = (weights == bold) & (np.abs(baselines - baseline) <= 10)
        if strays[row].sum() > (.01 if bold else .5) * sizes[row].sum():
            kind[shape + 1] = 0
    return kind[labels] == 1, kind[labels] == 2


def soften(values, radius):
    import numpy as np

    image = Image.fromarray(np.rint(values * 255).astype(np.uint8))
    return np.asarray(image.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255


def enlarge(values, resampling):
    import numpy as np

    return np.asarray(Image.fromarray(values).resize((values.shape[1] * 4, values.shape[0] * 4), resampling))


def thicken_letters(fine, thin, diagonal):
    """Spread thin strokes by one pixel of a four-times enlargement, about 0.02 mm on each edge."""
    import numpy as np

    zone = soften(enlarge(grow(thin).astype(np.uint8), Image.Resampling.NEAREST), 1)[..., None]
    padded = np.pad(fine, ((1, 1), (1, 1), (0, 0)), "edge")
    offsets = [(0, 1), (2, 1), (1, 0), (1, 2)]
    if diagonal:
        offsets += [(0, 0), (0, 2), (2, 0), (2, 2)]
    wide = fine.copy()
    for y, x in offsets:
        np.maximum(wide, padded[y:y + fine.shape[0], x:x + fine.shape[1]], out=wide)
    return fine + (wide - fine) * zone


def clean_letters(rgb, thin):
    """Pick the thin letters that are scanned cleanly enough to redraw. One decision per card keeps its text even."""
    import numpy as np

    labels, boxes, areas = connected_shapes(thin)
    opened = window_extreme(window_extreme(rgb, 13, np.minimum), 13, np.maximum)
    lettering = grow(thin)
    # Ground at most two pixels wide with a stroke on both sides, along a row or a column.
    gaps = np.zeros(thin.shape, dtype=bool)
    for strokes, found in ((thin, gaps), (thin.T, gaps.T)):
        side = np.pad(strokes, ((0, 0), (2, 2)))
        before, after = (side[:, 1:-3], side[:, :-4]), (side[:, 3:-1], side[:, 4:])
        found |= ~strokes & ((before[0] & (after[0] | after[1])) | (before[1] & after[0]))
    # Dots and other small marks follow the letters around them.
    quality = np.full((len(boxes), 3), np.nan)
    for shape in np.nonzero(areas >= 12)[0]:
        top, bottom, left, right = boxes[shape]
        around = np.s_[max(0, top - 4):bottom + 4, max(0, left - 4):right + 4]
        own = labels[around] == shape + 1
        level = np.percentile(rgb[around][own], 90, axis=0)
        cover = (rgb[around] - opened[around]).min(axis=2) / np.maximum((level - opened[around]).min(axis=2), 30)
        edge = grow(own)
        ring = grow(grow(edge)) & ~lettering[around]
        quality[shape] = (np.percentile(cover[ring], 90) if ring.any() else 0, (cover[own] < .6).mean(), (gaps[around] & edge).sum())
    texture, faint, narrow = quality.T
    clean = np.zeros(len(boxes) + 1, dtype=bool)
    footer = boxes[:, 0] >= .925 * rgb.shape[0]
    for group in (footer, ~footer):
        measured = group & (areas >= 12)
        # Wider strokes would close the many narrow gaps inside Chinese and Japanese characters.
        if measured.any() and np.median(texture[measured]) <= .25 and np.median(faint[measured]) <= .1 \
                and (narrow[measured] > 40).sum() < 3:
            clean[1:] |= group & ~(texture > .4) & ~(faint > .35)
    return clean[labels]


def redraw_thin_letters(fine, rgb, thin):
    """Give thin strokes a smooth, wider contour.

    Darker ground holds more ink, which closes a white stroke when printed, so strokes there get more width.
    """
    import numpy as np

    labels, boxes, areas = connected_shapes(thin)
    opened = window_extreme(window_extreme(rgb, 13, np.minimum), 13, np.maximum)
    # Letters keep their own tone. Dots and other small marks have too few pixels and take the tone of the line.
    tone = np.empty_like(rgb)
    tone[:] = np.percentile(rgb[thin], 90, axis=0)
    for shape in np.nonzero(areas >= 12)[0]:
        top, bottom, left, right = boxes[shape]
        around = np.s_[max(0, top - 2):bottom + 2, max(0, left - 2):right + 2]
        own = labels[around] == shape + 1
        reach = grow(grow(own)) & ((labels[around] == 0) | own)
        tone[around][reach] = np.percentile(rgb[around][own], 90, axis=0)
    letter = np.stack([enlarge(tone[..., channel], Image.Resampling.BILINEAR) for channel in range(3)], axis=-1)
    ground = np.stack([enlarge(opened[..., channel], Image.Resampling.BICUBIC) for channel in range(3)], axis=-1)
    contrast = letter - ground
    cover = np.clip((fine - ground).min(axis=2) / np.maximum(contrast.min(axis=2), 30), 0, 1)
    near = enlarge(grow(thin).astype(np.uint8), Image.Resampling.NEAREST)
    # This radius evens out the steps of a slanted stroke. The low cut keeps its hairlines.
    stroke = np.pad(soften(cover * near, 2) > .36, 1)
    luma = opened @ np.array([.299, .587, .114], dtype=np.float32)
    even = window_sum(luma, 4) / window_sum(np.ones_like(luma), 4)
    # In quarter scan pixels: 1 on a ground of 60 or lighter, rising to 1.5 on a ground of 15 or darker.
    width = 1 + .5 * np.clip((60 - enlarge(even.astype(np.float32), Image.Resampling.BICUBIC)) / 45, 0, 1)
    rows, columns = near.shape
    straight, corner = (np.logical_or.reduce([stroke[y:y + rows, x:x + columns] for y, x in offsets])
                        for offsets in (((0, 1), (2, 1), (1, 0), (1, 2)), ((0, 0), (0, 2), (2, 0), (2, 2))))
    ink = np.maximum(straight * np.minimum(width - .5, 1), corner * (width - 2 ** .5 + .5))
    ink[stroke[1:-1, 1:-1]] = 1
    zone, edge = soften(near, 1), soften(enlarge(grow(grow(thin)).astype(np.uint8), Image.Resampling.NEAREST), 1)
    change = ink * edge - cover
    # Steps are removed only inside the strokes. Around them the letter may only grow.
    change = change * zone + np.maximum(change, 0) * (1 - zone)
    return fine + change[..., None] * contrast


def smooth_letters(fine, rgb, bold):
    """Give bold strokes a clean contour that covers the same area, leaving everything around them as it was."""
    import numpy as np

    core = bold & ~grow(~bold)
    tone = np.empty_like(rgb)
    tone[:] = np.median(rgb[core if core.any() else bold], axis=0)
    # Each letter keeps its own tone, so shading across a title stays even.
    labels, boxes, _ = connected_shapes(bold)
    letters = []
    for shape, (top, bottom, left, right) in enumerate(boxes, 1):
        around = np.s_[max(0, top - 2):bottom + 2, max(0, left - 2):right + 2]
        own = labels[around] == shape
        reach = grow(grow(own)) & ((labels[around] == 0) | own)
        letters.append((around, reach))
        if (own & core[around]).sum() >= 6:
            tone[around][reach] = np.median(rgb[around][own & core[around]], axis=0)
    letter = np.stack([enlarge(tone[..., channel], Image.Resampling.BILINEAR) for channel in range(3)], axis=-1)
    opened = window_extreme(window_extreme(rgb, 13, np.minimum), 13, np.maximum)
    ground = np.stack([enlarge(opened[..., channel], Image.Resampling.BICUBIC) for channel in range(3)], axis=-1)
    contrast = letter - ground
    # How much of each enlarged pixel the scanned stroke covers. Faint background texture does not count.
    cover = (fine - ground).min(axis=2) / np.maximum(contrast.min(axis=2), 30)
    cover = np.clip((cover - .1) / .9, 0, 1)
    zone = soften(enlarge(grow(bold).astype(np.uint8), Image.Resampling.NEAREST), 1)
    # This radius evens out scan steps and still keeps thin serifs.
    soft = soften(cover * zone, 2.2)
    cut = np.quantile(soft, 1 - min((cover * zone).sum() / soft.size, 1))
    ink = np.clip((soft - cut) / .2 + .5, 0, 1)
    change = (ink - cover) * zone
    # A smoother contour is hardly visible at print size. A shape that would look different there is shaded
    # artwork or background grain, so it stays as scanned.
    visible = change * (contrast @ np.array([.299, .587, .114], dtype=np.float32))
    visible = np.abs(window_sum(window_sum(visible, 4), 4)) / 81 ** 2
    for around, reach in letters:
        area = tuple(slice(side.start * 4, side.stop * 4) for side in around)
        near = enlarge(reach.astype(np.uint8), Image.Resampling.NEAREST)
        seen = visible[area] > 20
        # A spot of artwork joined to a wide shape is a small share of it, so its size counts too: 960 pixels are 0.4 mm2.
        if seen.mean() > .1 or (seen * near).sum() > 960:
            change[area] *= 1 - near
    return fine + change[..., None] * contrast


def boost_light_text(artwork, profile):
    """Return artwork at twice the resolution with stronger light text, or None when it has none."""
    import numpy as np

    rgb = np.asarray(artwork, dtype=np.float32)
    thin, bold = find_light_text(rgb)
    heavier = TEXT_PROFILES[profile][1]
    clean = clean_letters(rgb, thin) if heavier and thin.any() else np.zeros_like(thin)
    chosen = thin | bold
    rows = np.nonzero(chosen.any(axis=1))[0]
    if not len(rows):
        return None
    result = artwork.resize((artwork.width * 2, artwork.height * 2), Image.Resampling.LANCZOS)
    pad = 12
    # Work on one text line at a time so the fourfold enlargement stays small.
    for line in np.split(rows, np.nonzero(np.diff(rows) > 4)[0] + 1):
        columns = np.nonzero(chosen[line[0]:line[-1] + 1].any(axis=0))[0]
        top, bottom = max(0, int(line[0]) - pad), min(artwork.height, int(line[-1]) + 1 + pad)
        left, right = max(0, int(columns[0]) - pad), min(artwork.width, int(columns[-1]) + 1 + pad)
        area = np.s_[top:bottom, left:right]
        own = np.zeros((bottom - top, right - left), dtype=bool)
        own[line[0] - top:line[-1] + 1 - top] = True
        thin_here, bold_here = thin[area] & own, bold[area] & own
        fine = enlarge(rgb[area].astype(np.uint8), Image.Resampling.LANCZOS).astype(np.float32)
        clean_here = clean[area] & own
        if (thin_here & ~clean_here).any():
            fine = thicken_letters(fine, thin_here & ~clean_here, heavier)
        if clean_here.any():
            fine = redraw_thin_letters(fine, rgb[area], clean_here)
        if bold_here.any():
            fine = smooth_letters(fine, rgb[area], bold_here)
        band = Image.fromarray(np.rint(fine).clip(0, 255).astype(np.uint8)).reduce(2)
        zone = Image.fromarray(grow(grow(thin_here | bold_here)).astype(np.uint8) * 255)
        zone = zone.resize(band.size, Image.Resampling.NEAREST).filter(ImageFilter.GaussianBlur(1))
        result.paste(band, (left * 2, top * 2), zone)
    return result


def dahle_face(path, source, output_bleed, *, foil_profile=None, text_profile=None, meld_result=False):
    data = verified_image(path)
    with Image.open(io.BytesIO(data)) as image:
        metadata = image_metadata(image, data)
        source_bleed = 0 if meld_result else dahle_source_bleed(image.size, source)
        artwork, opacity = opaque_artwork(image)
        if meld_result:
            artwork = fit_meld_result(artwork)
    metadata["sourceBleedMm"] = source_bleed
    trim_width, trim_height = DAHLE_GEOMETRY["trim"]
    # A single scale anchors the center and protects proportions when source
    # dimensions are rounded to whole pixels. Output bleed only sets the clip.
    mm_per_pixel = max((trim_width + 2 * source_bleed) / artwork.width,
                       (trim_height + 2 * source_bleed) / artwork.height)
    extra_bleed = output_bleed - source_bleed
    # A provider scan can have a one-pixel fringe. Preserve saved artwork
    # and low-resolution scans, where a single pixel covers more paper.
    if extra_bleed > 0 and source == "scryfall" and not meld_result and source_bleed == 0 and mm_per_pixel <= 0.15:
        repair_scan_fringe(artwork, opacity)
    boosted = None
    if text_profile is not None and source == "scryfall" and not meld_result \
            and TEXT_SCAN_MM_PER_PIXEL[0] <= mm_per_pixel <= TEXT_SCAN_MM_PER_PIXEL[1]:
        boosted = boost_light_text(artwork, text_profile)
    if boosted is not None:
        artwork = boosted
        mm_per_pixel /= 2
    if foil_profile is not None:
        artwork = compensate_foil(artwork, foil_profile)
    if extra_bleed > 0:
        artwork = mirror_artwork_edges(artwork, math.ceil(extra_bleed / mm_per_pixel))
    width_mm, height_mm = artwork.width * mm_per_pixel, artwork.height * mm_per_pixel
    # Doubling a Scryfall scan lands just over 600 PPI. Do not resample its letters again for that.
    pixels_per_inch = 660 if boosted is not None else 600
    artwork.thumbnail((math.ceil(width_mm * pixels_per_inch / 25.4), math.ceil(height_mm * pixels_per_inch / 25.4)),
                      Image.Resampling.LANCZOS)
    encoded = io.BytesIO()
    if boosted is not None:
        # Full color detail keeps the letter edges closer to the original than
        # quality 100 with halved color detail, in a smaller file.
        artwork.save(encoded, "JPEG", quality=95, subsampling=0)
    else:
        artwork.save(encoded, "JPEG", quality=100)
    xobject = EncodedStreamObject()
    xobject._data = encoded.getvalue()
    xobject.update({NameObject("/Type"): NameObject("/XObject"), NameObject("/Subtype"): NameObject("/Image"),
                    NameObject("/Width"): NumberObject(artwork.width), NameObject("/Height"): NumberObject(artwork.height),
                    NameObject("/ColorSpace"): NameObject("/DeviceRGB"), NameObject("/BitsPerComponent"): NumberObject(8),
                    NameObject("/Filter"): NameObject("/DCTDecode")})
    return xobject, metadata, (width_mm, height_mm)


def pdf_coordinates(*values):
    return " ".join(f"{value * POINTS_PER_MM:.6f}" for value in values)


def stroke_dahle_guides(commands, paths, geometry, *, stroke_rgb=None):
    outline, center = "1 G", "0 G"
    if stroke_rgb is not None:
        outline = "0 G"
        center = " ".join(str(channel) for channel in stroke_rgb) + " RG"
    commands.append("q 0 J")
    for color, width in ((outline, geometry["outlineWidth"]), (center, geometry["strokeWidth"])):
        commands.extend((f"{color} {pdf_coordinates(width)} w", *paths, "S"))
    commands.append("Q")


def dahle_strip_guides(commands, row_cuts, page_width, *, letter):
    # Every cut has the same position on both faces and on partial sheets.
    line = DAHLE_GEOMETRY["stripGuideStroke"]
    lime = DAHLE_GEOMETRY["cutGuideRgb"]
    left = DAHLE_GEOMETRY["stripGuideInset"]
    right = page_width - left
    if letter:
        # The outside edge of the dark outline locates these two cuts. All
        # ink stays inside the 3.2 mm cut so the edge survives bordered printing.
        half_width = line["outlineWidth"] / 2
        row_cuts = [row_cuts[0] - half_width, *row_cuts[1:-1], row_cuts[-1] + half_width]
    paths = [f"{pdf_coordinates(left, y)} m {pdf_coordinates(right, y)} l" for y in row_cuts]
    stroke_dahle_guides(commands, paths, line, stroke_rgb=lime)


def dahle_corner_paths(cells, cell_width, cell_height, bleed, geometry):
    inset = bleed + geometry["trimRadius"]
    radius = geometry["trimRadius"] + geometry["offset"]
    start, end = (math.radians(angle) for angle in geometry["angles"])
    tangent = 4 / 3 * radius * math.tan((end - start) / 4)
    x0, y0 = radius * math.cos(start), radius * math.sin(start)
    x3, y3 = radius * math.cos(end), radius * math.sin(end)
    # Fit the arc just beyond the R3 opening so a centered die hides the ink.
    curve = ((x0, y0), (x0 - tangent * math.sin(start), y0 + tangent * math.cos(start)),
             (x3 + tangent * math.sin(end), y3 - tangent * math.cos(end)), (x3, y3))
    paths = []
    for left, bottom in cells:
        for x, sign_x in ((left + inset, -1), (left + cell_width - inset, 1)):
            for y, sign_y in ((bottom + inset, -1), (bottom + cell_height - inset, 1)):
                p0, p1, p2, p3 = [(x + sign_x * dx, y + sign_y * dy) for dx, dy in curve]
                paths.append(f"{pdf_coordinates(*p0)} m {pdf_coordinates(*p1, *p2, *p3)} c")
    return paths


def generate_dahle_sheet(cards, output, recipe, double_faced, alignment_marks=False, cut_guides=False, *, foil_profile=None,
                         text_profile=None):
    page_width, page_height = DAHLE_PAPER[recipe][1]
    trim_width, trim_height = DAHLE_GEOMETRY["trim"]
    columns, rows, bleed = (DAHLE_GEOMETRY[key] for key in ("columns", "rows", "bleed"))
    cell_width, cell_height = trim_width + 2 * bleed, trim_height + 2 * bleed
    side, top = (page_width - columns * cell_width) / 2, (page_height - rows * cell_height) / 2
    tick_start, tick_end = DAHLE_GEOMETRY["tick"]
    letter = recipe == DAHLE_LETTER_PUNCH
    if letter:
        # Plain row ticks start at the grid, clear of the two side-margin labels.
        tick_start, tick_end = side, side + tick_end - tick_start
    row_cuts = [page_height - top - boundary * cell_height for boundary in range(rows + 1)]
    metadata = [{"id": card["id"]} for card in cards]
    writer = PdfWriter()
    for face in ("front", "back") if double_faced else ("front",):
        face_profile = foil_profile if face == "front" else None
        page = writer.add_blank_page(width=page_width * POINTS_PER_MM, height=page_height * POINTS_PER_MM)
        objects = DictionaryObject()
        commands = []
        alignment_boundaries = set()
        corner_cells = []
        for slot, card in enumerate(cards):
            path = card.get(f"{face}Path")
            if path is None:
                continue
            try:
                artwork, metadata[slot][face], (image_width, image_height) = dahle_face(
                    path, card.get(f"{face}Source"), bleed, foil_profile=face_profile,
                    text_profile=card.get(f"{face}TextProfile", text_profile),
                    meld_result=face == "back" and card.get("backSourceFace") == "meld_result")
            except ValueError as error:
                raise ValueError(f"Dahle artwork for {card.get('displayName') or card['id']} ({face}): {error}") from None
            row, column = divmod(slot, columns)
            if face == "back":
                column = columns - 1 - column  # Portrait, long-edge flip.
            if alignment_marks:
                alignment_boundaries.update(((row, column), (row, column + 1)))
            x = side + column * cell_width
            y = page_height - top - (row + 1) * cell_height
            if cut_guides and face == "front":
                corner_cells.append((x, y))
            image_x, image_y = x + (cell_width - image_width) / 2, y + (cell_height - image_height) / 2
            name = f"/Card{slot + 1}"
            objects[NameObject(name)] = writer._add_object(artwork)
            commands.extend(("q", f"{pdf_coordinates(x, y, cell_width, cell_height)} re W n",
                             f"{pdf_coordinates(image_width)} 0 0 {pdf_coordinates(image_height, image_x, image_y)} cm",
                             f"{name} Do", "Q"))
        if cut_guides:
            dahle_strip_guides(commands, row_cuts, page_width, letter=letter)
            # The punch is aligned from the front. Near-cut ink on the back
            # could enter the finished card if the two passes are offset.
            if corner_cells:
                corners = DAHLE_GEOMETRY["cornerGuides"]
                corner_paths = dahle_corner_paths(corner_cells, cell_width, cell_height, bleed, corners)
                stroke_dahle_guides(commands, corner_paths, corners, stroke_rgb=DAHLE_GEOMETRY["cutGuideRgb"])
        else:
            tick_spans = ((tick_start, tick_end), (page_width - tick_end, page_width - tick_start))
            paths = [f"{pdf_coordinates(start, y)} m {pdf_coordinates(end, y)} l" for y in row_cuts for start, end in tick_spans]
            if letter:
                # These ticks touch the artwork bleed. The white halo keeps the
                # black center legible on dark cards without crossing 3 mm.
                stroke_dahle_guides(commands, paths, DAHLE_GEOMETRY["letterRowTick"])
            else:
                commands.extend(("q", "0 G", "0.5 w", *(f"{path} S" for path in paths), "Q"))
        if alignment_boundaries:
            geometry = DAHLE_GEOMETRY["alignmentMarks"]
            near, far = geometry["stripEdgeOffsets"]
            paths = []
            # These boundaries are midway between the finished card edges. The
            # paired strokes keep the center legible across the feed direction.
            for row, boundary in sorted(alignment_boundaries):
                x = side + boundary * cell_width
                y = page_height - top - (row + 1) * cell_height
                for start, end in ((near, far), (cell_height - far, cell_height - near)):
                    paths.append(f"{pdf_coordinates(x, y + start)} m {pdf_coordinates(x, y + end)} l")
            stroke_dahle_guides(commands, paths, geometry)
        content = DecodedStreamObject()
        content.set_data(("\n".join(commands) + "\n").encode("ascii"))
        page[NameObject("/Resources")] = DictionaryObject({NameObject("/XObject"): objects})
        page[NameObject("/Contents")] = writer._add_object(content)
    with open(output, "wb") as stream:
        writer.write(stream)
    return metadata


def generate_without_footer(source, args, *, registration_marks=True):
    # Silhouette Card Maker always draws its footer, even when --label is omitted.
    # In this isolated process, replace only the final page assembly step. Keep
    # its lossless portrait rotation and front/back order before PDF encoding.
    sys.path.insert(0, str(source))
    from create_pdf import cli
    from enums import Orientation
    import utilities
    import page_manager

    def append_pages(front_page, back_page, pages, _width, _height, _ppi_ratio,
                     _template, only_fronts, _label, orientation, _margin, _borderless):
        if orientation == Orientation.PORTRAIT:
            front_page = front_page.rotate(90, expand=True)
            back_page = back_page.rotate(90, expand=True)
        pages.append(front_page)
        if not only_fronts:
            pages.append(back_page)

    utilities.add_front_back_pages = append_pages
    if not registration_marks:
        generate_reg_mark = page_manager.generate_reg_mark

        def blank_registration(*args, **kwargs):
            # Preserve the size of the upstream canvas and its existing layout.
            with generate_reg_mark(*args, **kwargs) as marks:
                return Image.new(marks.mode, marks.size, "white")

        page_manager.generate_reg_mark = blank_registration
    cli.main(args=args, prog_name="create_pdf.py")


def generate_upstream_sheet(request, recipe, output, registration_marks):
    source, directory = Path(request["source"]), output.parent
    approved_geometry(source, recipe)
    cards = request["cards"]
    double_faced = request["doubleFaced"]
    for folder in ("front", "back", "double_sided"):
        (directory / folder).mkdir()
    metadata = []
    for index, card in enumerate(cards):
        item = {"id": card["id"], "front": image_copy(card["frontPath"], directory / "front" / f"{index:04d}")}
        if card.get("backPath"):
            item["back"] = image_copy(card["backPath"], directory / "double_sided" / f"{index:04d}",
                                      meld_result=card.get("backSourceFace") == "meld_result")
        metadata.append(item)
    command = [sys.executable, "-B", str(Path(__file__).resolve()), "upstream", str(source)]
    if not registration_marks:
        command.append("--omit-registration-marks")
    args = ["--front_dir_path", str(directory / "front"),
            "--back_dir_path", str(directory / "back"), "--double_sided_dir_path", str(directory / "double_sided"),
            "--output_path", str(output), "--card_size", "standard", "--paper_size", request.get("paperSize", "letter"), "--registration", "3",
            "--ppi", "600", "--quality", "100", "--crop", "1mm", "--fit", "stretch"]
    if recipe in PORTRAIT_PRESETS:
        args.append("--borderless")
    for slot in SKIPPED_SLOTS.get(recipe, ()):
        args.extend(["--skip", str(slot)])
    if not double_faced:
        args.append("--only_fronts")
    subprocess.run([*command, *args], cwd=directory, stdin=subprocess.DEVNULL, check=True, timeout=90)
    validate_pdf(output, 2 if double_faced else 1, recipe, upstream=True)
    # The validated PDF and metadata are self-contained. Source artwork remains
    # in the job staging area, so do not retain another copy for every sheet.
    for folder in ("front", "back", "double_sided"):
        shutil.rmtree(directory / folder)
    return metadata


def dahle_guide_settings(request, recipe):
    alignment_marks = request.get("dahleAlignmentMarks", False)
    cut_guides = request.get("dahleCutGuides", False)
    if not isinstance(alignment_marks, bool) or (alignment_marks and recipe not in DAHLE_PAPER):
        raise ValueError("Die-cutter alignment marks are a Dahle-only option")
    if not isinstance(cut_guides, bool) or (cut_guides and recipe not in DAHLE_PAPER):
        raise ValueError("Strip cut lines and R3 corner guides are a Dahle-only option")
    if alignment_marks and cut_guides:
        raise ValueError("Choose either Dahle alignment marks or Dahle cut guides")
    return alignment_marks, cut_guides


def chunk(request):
    directory = Path(request["directory"])
    recipe = paper_key(request)
    dahle = recipe in DAHLE_PAPER
    foil_profile = request.get("foilProfile")
    if "foilProfile" in request and (not dahle or not isinstance(foil_profile, str) or foil_profile not in FOIL_PROFILES):
        raise ValueError("Choose a supported Dahle foil profile")
    text_profile = request.get("textProfile")
    if "textProfile" in request and (not dahle or not isinstance(text_profile, str) or text_profile not in TEXT_PROFILES):
        raise ValueError("Choose a supported Dahle small text profile")
    requested_marks = request.get("registrationMarks", True)
    if not isinstance(requested_marks, bool):
        raise ValueError("Registration marks must be enabled or disabled")
    registration_marks = not dahle and requested_marks
    alignment_marks, cut_guides = dahle_guide_settings(request, recipe)
    cards = request["cards"]
    if not 1 <= len(cards) <= len(usable_slots(recipe)):
        raise ValueError("Each generator invocation must contain one sheet at most")
    card_text_profiles = {}
    for card in cards:
        for face in ("front", "back"):
            if f"{face}TextProfile" not in card:
                continue
            profile = card[f"{face}TextProfile"]
            if (not dahle or text_profile is not None or not card.get(f"{face}Path")
                    or not isinstance(profile, str) or profile not in TEXT_PROFILES):
                raise ValueError("Choose a supported Dahle small text profile for each card")
            card_text_profiles.setdefault(card["id"], {})[face] = profile
    sides = [bool(card.get("backPath")) for card in cards]
    double_faced = request["doubleFaced"]
    mixed = request.get("sheetPacking") == "double-faced-first"
    if double_faced != any(sides) or (mixed and sides != sorted(sides)) or (not mixed and double_faced != all(sides)):
        raise ValueError("Sheet faces must match the requested pass and slot order")
    output = directory / "sheet.pdf"
    if dahle:
        metadata = generate_dahle_sheet(cards, output, recipe, double_faced, alignment_marks, cut_guides,
                                        foil_profile=foil_profile, text_profile=text_profile)
    else:
        metadata = generate_upstream_sheet(request, recipe, output, registration_marks)
    identify_pages(output, request["printedIdentification"], request["pageLabels"], recipe,
                   refeed_front=double_faced and not dahle, proof_scale=request.get("proofScale", False),
                   cut_guides=cut_guides, foil_profile=foil_profile, text_profile=text_profile,
                   text_cards=len(card_text_profiles))
    validate_pdf(output, 2 if double_faced else 1, recipe)
    result = {"images": metadata, "registrationMarks": registration_marks}
    if alignment_marks:
        result["dahleAlignmentMarks"] = True
    if cut_guides:
        result["dahleCutGuides"] = True
    if foil_profile is not None:
        result["foilProfile"] = foil_profile
    if text_profile is not None:
        result["textProfile"] = text_profile
    if card_text_profiles:
        result["cardTextProfiles"] = card_text_profiles
    (directory / "result.json").write_text(json.dumps(result))


def merge_pages(output, recipe, inputs, page_count):
    if recipe in DAHLE_PAPER:
        size = "A4" if recipe == DAHLE_A4_PUNCH else "US Letter"
        title, creator = f"CLC {size} 3x3 - Dahle 550 + 63x88 R3 Punch", "CLC"
    else:
        title = f"CLC household-{recipe}-v{APPROVED_PAPER[recipe]['version']}"
        creator = "CLC / Silhouette Card Maker"
    with tempfile.TemporaryDirectory(prefix=".merge-", dir=output.parent) as temporary:
        metadata = Path(temporary) / "metadata.pdf"
        merged = Path(temporary) / "merged.pdf"
        writer = PdfWriter()
        writer.add_metadata({"/Title": title, "/Creator": creator})
        writer.write(metadata)
        # qpdf copies streams from the sheet files on disk as it writes the
        # output. Preserve the artwork bytes, resource dictionaries, and page order.
        subprocess.run(["qpdf", "--suppress-recovery", "--stream-data=preserve", "--keep-files-open=n",
                        "--remove-unreferenced-resources=no", "--deterministic-id", str(metadata),
                        "--pages", *inputs, "--", str(merged)], stdin=subprocess.DEVNULL, check=True, timeout=105)
        validate_pdf(merged, page_count, recipe)
        merged.replace(output)


def merge(request):
    merge_pages(Path(request["output"]), paper_key(request),
                [f"--file={filename}" for filename in request["inputs"]], request["pageCount"])


def stack_packet_page(filename, output, recipe, front, number, count):
    # Clone only one finished packet page at a time. Image streams, slot transforms,
    # cut guides and the original batch identification pass through unchanged.
    with open(filename, "rb") as source:
        reader = PdfReader(source, strict=True)
        if len(reader.pages) != 2:
            raise ValueError("A numbered stack sheet needs an exact front and back packet")
        writer = PdfWriter()
        page = writer.add_page(reader.pages[0 if front else 1])
        resources = page["/Resources"]
        fonts = resources["/Font"]
        fonts[NameObject("/CLCStackLabel")] = writer._add_object(DictionaryObject({
            NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Courier-Bold"),
        }))
        label = f"{'SAVE FOR BACK' if front else 'BACK'} {number}/{count}"
        width, height = float(page.mediabox.width), float(page.mediabox.height)
        size = 10
        advance = 0.6 * size * len(label)
        if recipe == DAHLE_LETTER_PUNCH:
            # The Letter grid leaves only 3.2 mm above the first strip. Center
            # the tag within the right margin of strip 2, clear of the cut lines.
            matrix = f"0 1 -1 0 {width - 4.5 * POINTS_PER_MM:.5f} {(height - advance) / 2:.5f}"
        else:
            # Opposite the packet ID, below the batch name and above the grid.
            baseline = {DAHLE_A4_PUNCH: 31, "letter": 42}.get(recipe, 36)
            matrix = f"1 0 0 1 {width - 66 - advance:.5f} {height - baseline:.5f}"
        append_page_commands(page, writer, ["q 0 g BT", f"/CLCStackLabel {size} Tf 100 Tz {matrix} Tm",
                                             f"({label}) Tj ET Q"])
        writer.write(output)
        writer.close()
        reader.close()


def stack(request):
    recipe = paper_key(request)
    packets = request["inputs"]
    side = request["side"]
    if recipe not in ("letter", *PORTRAIT_PRESETS, *DAHLE_PAPER) or side not in ("fronts", "backs") or not packets:
        raise ValueError("Numbered stacks require an active layout with front and back packets")
    front = side == "fronts"
    output = Path(request["output"])
    ordinary = request.get("ordinary")
    if ordinary and not front:
        raise ValueError("A backs stack cannot include single-sided sheets")
    staged_bytes = Path(ordinary).stat().st_size if ordinary else 0
    with tempfile.TemporaryDirectory(prefix=".stack-", dir=output.parent) as temporary:
        # Reverse Order in the driver prints the PDF's last page first.
        # After all numbered sheets, ordinary sheets should print in deck order.
        pages = [f"--file={ordinary}", "--range=z-1"] if ordinary else []
        for number in range(len(packets), 0, -1):
            selected = Path(temporary) / f"{number}.pdf"
            stack_packet_page(packets[number - 1], selected, recipe, front, number, len(packets))
            staged_bytes += selected.stat().st_size
            if staged_bytes > request["byteLimit"]:
                raise ValueError("Stack PDF exceeds the remaining job storage budget")
            pages.append(f"--file={selected}")
        merge_pages(output, recipe, pages, request["pageCount"])


def proof(request):
    recipe = paper_key(request)
    alignment_marks, cut_guides = dahle_guide_settings(request, recipe)
    directory = Path(request["directory"])
    cards = []
    width, height = PORTRAIT_CARD["width"], PORTRAIT_CARD["height"]
    number = ImageFont.load_default(78)
    body = ImageFont.load_default(31)
    for slot in usable_slots(recipe):
        file = directory / f"proof-{slot}.png"
        with Image.new("RGB", (width, height), "#aa492c") as artwork:
            marks = ImageDraw.Draw(artwork)
            marks.rectangle((22, 22, width - 23, height - 23), fill="#fbf7ee")
            marks.rectangle((60, 60, width - 61, height - 61), outline="#12384a", width=4)
            marks.line((width / 2, 112, width / 2, 197), fill="#12384a", width=5)
            marks.polygon(((width / 2, 104), (width / 2 - 14, 128), (width / 2 + 14, 128)), fill="#12384a")
            for y, text, font in [(365, f"Slot {slot + 1}", number), (478, "63 x 88 mm after cutting", body),
                                  (627, "Keep the dark frame intact.", body), (689, "Check cut edges for white slivers.", body)]:
                marks.text((width / 2, y), text, font=font, fill="#12384a", anchor="mm")
            artwork.save(file)
        cards.append({"id": f"proof-{slot}", "frontPath": str(file), "frontSource": "scryfall"})
    mark_label = "Dahle row ticks" if recipe in DAHLE_PAPER else (
        "Cameo registration marks" if request["registrationMarks"] else "No registration marks")
    if alignment_marks:
        mark_label += " + die-cutter alignment marks"
    if cut_guides:
        mark_label = "Dahle strip cut lines + R3 corner guides"
    identification = {"version": 1, "requesterName": "Paper proof",
                      "batchName": f"{request['proofRecipe']} | {request['proofRevision']}"}
    chunk({**request, "cards": cards, "doubleFaced": False, "proofScale": True, "printedIdentification": identification,
           "pageLabels": [{"page": 1, "phase": "fronts", "label": mark_label}]})


def smoke(source, directory):
    directory.mkdir()
    cards = []
    for index in range(9):
        paths = []
        for face, color in (("front", (30 + index * 20, 90, 180)), ("back", (180, 30 + index * 20, 60))):
            filename = directory / f"{index}-{face}.png"
            artwork = Image.new("RGB", (744, 1039), color)
            ImageDraw.Draw(artwork).rectangle((0, 160, 743, 280), fill="white")
            artwork.save(filename)
            paths.append(str(filename))
        cards.append({"id": str(index), "frontPath": paths[0], "backPath": paths[1]})
    for recipe in APPROVED_PAPER:
        smoke_paper(source, directory, cards[:len(usable_slots(recipe))], recipe)
    for recipe in DAHLE_PAPER:
        smoke_dahle(directory, cards[:len(usable_slots(recipe))], recipe)


def smoke_dahle(directory, cards, recipe):
    working = directory / recipe
    working.mkdir()
    paper = {"paperSize": DAHLE_PAPER[recipe][0], "printPreset": recipe}
    foil_profile = "rainbow-v1" if recipe == DAHLE_A4_PUNCH else "surge-v1"
    foil_label = FOIL_PROFILES[foil_profile][0]
    text_profile = "light-v1" if recipe == DAHLE_A4_PUNCH else "medium-v1"
    text_label = TEXT_PROFILES[text_profile][0]
    chunk({"directory": str(working), **paper, "cards": cards, "doubleFaced": True, "dahleCutGuides": True,
           "foilProfile": foil_profile, "textProfile": text_profile,
           "printedIdentification": {"version": 1, "requesterName": "CLC runtime check", "batchName": "Dahle punch layout"},
           "pageLabels": [{"page": 1, "phase": "fronts", "label": "CLC runtime check"},
                          {"page": 2, "phase": "backs", "label": "CLC runtime check"}]})
    result = json.loads((working / "result.json").read_text())
    if result.get("dahleCutGuides") is not True:
        raise ValueError("Dahle punch layout did not confirm cut guides")
    if result.get("foilProfile") != foil_profile:
        raise ValueError(f"Dahle punch layout did not confirm {foil_label}")
    if result.get("textProfile") != text_profile:
        raise ValueError(f"Dahle punch layout did not confirm {text_label}")
    reader = PdfReader(working / "sheet.pdf", strict=True)
    for page, face in zip(reader.pages, ("FRONT", "BACK")):
        label = page.extract_text()
        if len(page.images) != len(cards) or f"| {face}" not in label:
            raise ValueError(f"Dahle punch layout did not generate all {face} card images")
        if foil_label not in label:
            raise ValueError(f"Dahle punch layout did not label {foil_label} on {face}")
        if text_label not in label:
            raise ValueError(f"Dahle punch layout did not label {text_label} on {face}")
    reader.close()
    merge({"inputs": [str(working / "sheet.pdf")], "output": str(working / "merged.pdf"), **paper, "pageCount": 2})


def smoke_paper(source, directory, cards, recipe):
    paper = APPROVED_PAPER[recipe]
    portrait = recipe in PORTRAIT_PRESETS
    centered = recipe == CROWNED_LANDSCAPE
    slots = usable_slots(recipe)
    columns = len(paper["x"])
    request_paper = {"paperSize": "a4", "printPreset": recipe} if portrait or centered else {"paperSize": recipe}

    def pixel(raster, slot, local_y, expected):
        point = ((paper["x"][slot % columns] + 372) * 2, (paper["y"][slot // columns] + local_y) * 2)
        if any(abs(a - b) > 3 for a, b in zip(raster.getpixel(point), expected)):
            raise ValueError(f"Upstream changed card ordering, face pairing, orientation or skipped slots for {paper['name']}")

    def read_raster(page, registration_marks):
        image = page.images[0].image
        if portrait:
            image = image.transpose(Image.Transpose.ROTATE_270)
            footer = (image.width // 4, image.height - 120, image.width * 3 // 4, image.height)
        else:
            footer = (image.width - 250, image.height // 4, image.width, image.height * 3 // 4)
        if any(low < 245 for low, _ in image.crop(footer).getextrema()):
            raise ValueError(f"Unexpected artwork in the former footer area for {paper['name']}")
        pixels_per_mm = 600 / 25.4
        inset = round((PORTRAIT_MARKS["inset"] if portrait else 10) * pixels_per_mm)
        square_center = inset + round(2.5 * pixels_per_mm)
        arm = inset + round(4 * pixels_per_mm)
        mark_points = ((square_center, square_center), (image.width - inset, arm), (arm, image.height - inset))
        for point in mark_points:
            color = image.getpixel(point)
            if (registration_marks and max(color) > 48) or (not registration_marks and min(color) < 245):
                raise ValueError(f"Unexpected registration mark output for {paper['name']}")
        if recipe == CROWNED_PORTRAIT_SIX:
            # The previous row's bleed may extend into the gutter. Inspect the
            # empty card row itself, above the bottom marks.
            start = paper["y"][-1] * 2
            end = (paper["y"][-1] + PORTRAIT_CARD["height"]) * 2
            if any(low < 252 for low, _ in image.crop((0, start, image.width, end)).getextrema()):
                raise ValueError("The bottom Crowned A4 Portrait 3×2 card row must stay blank on both faces")
        return image

    mixed_backs = 1 if portrait else 2
    for side_mode, first_back in (("ordinary", len(cards)), ("dfc", 0), ("mixed", len(cards) - mixed_backs)):
        double_faced = first_back < len(cards)
        registration_marks = side_mode != "mixed"
        working = directory / f"{recipe}-{side_mode}"
        working.mkdir()
        sheet_cards = [card if index >= first_back else {"id": card["id"], "frontPath": card["frontPath"]}
                       for index, card in enumerate(cards)]
        packing = {"sheetPacking": "double-faced-first"} if side_mode == "mixed" else {}
        chunk({"source": str(source), "directory": str(working),
               "printedIdentification": {"version": 1, "requesterName": "CLC runtime check", "batchName": "Approved geometry test"},
               "pageLabels": [{"page": 1, "phase": "fronts", "label": "CLC runtime check"}] + (
                   [{"page": 2, "phase": "backs", "label": "CLC runtime check"}] if double_faced else []),
               **request_paper, **packing, "doubleFaced": double_faced, "cards": sheet_cards,
               "registrationMarks": registration_marks})
        reader = PdfReader(working / "sheet.pdf", strict=True)
        if ("REFEED FOR BACK" in reader.pages[0].extract_text()) != double_faced:
            raise ValueError("Generated front page does not identify which sheets need refeeding")
        raster = read_raster(reader.pages[0], registration_marks)
        if not portrait and not centered:
            pixel(raster, 4, 519, (255, 255, 255))
        for index, slot in enumerate(slots):
            pixel(raster, slot, 519, (30 + index * 20, 90, 180))
            pixel(raster, slot, 230, (255, 255, 255))
        if double_faced:
            if "REFEED FOR BACK" in reader.pages[1].extract_text():
                raise ValueError("Generated back page has a front-only refeed instruction")
            raster = read_raster(reader.pages[1], registration_marks)
            if not portrait and not centered:
                pixel(raster, 0, 519, (255, 255, 255))
            for index, slot in enumerate(slots):
                row, column = divmod(slot, columns)
                back_slot = row * columns + (columns - 1 - column) if portrait else (1 - row) * columns + column
                color = (180, 30 + index * 20, 60) if index >= first_back else (255, 255, 255)
                pixel(raster, back_slot, 519, color)
                pixel(raster, back_slot, 230 if portrait else 800, (255, 255, 255))
        # Exercise the merger as part of activation, too.
        merge({"inputs": [str(working / "sheet.pdf")], "output": str(working / "merged.pdf"),
               **request_paper, "pageCount": 2 if double_faced else 1})
    if recipe == "letter":
        # Exercise both numbered downloads before activating a new worker and
        # qpdf combination, using the sheets whose geometry was checked above.
        for side in ("fronts", "backs"):
            fronts = side == "fronts"
            output = directory / f"stack-{side}.pdf"
            stack({**request_paper, "side": side, "inputs": [directory / f"letter-{mode}" / "merged.pdf" for mode in ("dfc", "mixed")],
                   **({"ordinary": directory / "letter-ordinary" / "merged.pdf"} if fronts else {}),
                   "output": output, "pageCount": 3 if fronts else 2, "byteLimit": 128 * 1024 * 1024})
            with PdfReader(output) as reader:
                ordered = list(reversed(reader.pages))
                for number in (1, 2):
                    if f"{'SAVE FOR BACK' if fronts else 'BACK'} {number}/2" not in ordered[number - 1].extract_text():
                        raise ValueError("Numbered stack downloads must print matching sides in pickup order")


if __name__ == "__main__":
    if sys.argv[1] == "smoke":
        smoke(Path(sys.argv[2]), Path(sys.argv[3]))
    elif sys.argv[1] == "chunk":
        chunk(json.loads(Path(sys.argv[2]).read_text()))
    elif sys.argv[1] == "merge":
        merge(json.loads(Path(sys.argv[2]).read_text()))
    elif sys.argv[1] == "stack":
        stack(json.loads(Path(sys.argv[2]).read_text()))
    elif sys.argv[1] == "proof":
        proof(json.loads(Path(sys.argv[2]).read_text()))
    elif sys.argv[1] == "upstream":
        args = sys.argv[3:]
        omit_marks = args[0] == "--omit-registration-marks"
        generate_without_footer(Path(sys.argv[2]), args[1:] if omit_marks else args, registration_marks=not omit_marks)
    else:
        raise ValueError("Unknown CLC print helper operation")
