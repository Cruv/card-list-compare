"""Margin-label regressions; run with the same pypdf/Pillow runtime as the worker."""
import hashlib
from io import BytesIO
import json
import math
from pathlib import Path
import tempfile
import unittest

import numpy as np
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject, NumberObject, RectangleObject
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

from printGeneratorWorker import (CROWNED_LANDSCAPE, DAHLE_A4_PUNCH, DAHLE_LETTER_PUNCH, POINTS_PER_MM,
                                  boost_light_text, chunk, clean_letters, compensate_foil, connected_shapes, dahle_face,
                                  find_light_text, identify_pages, image_copy, merge, mirror_artwork_edges, proof,
                                  repair_scan_fringe, stack, validate_pdf)


class DahlePunchTests(unittest.TestCase):
    bleed = 1.5
    cell_width, cell_height = 66, 91
    cell_lefts = (6, 72, 138)
    cell_bottoms = (194, 103, 12)
    row_cuts = (285, 194, 103, 12)
    letter_paper = {"paperSize": "letter", "printPreset": DAHLE_LETTER_PUNCH}
    letter_row_cuts = (276.2, 185.2, 94.2, 3.2)
    letter_cells = [(x, y) for y in (185.2, 94.2, 3.2) for x in (8.95, 74.95, 140.95)]

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.paper = {"paperSize": "a4", "printPreset": DAHLE_A4_PUNCH}
        self.front_colors = [(20 + index * 21, 45, 90) for index in range(9)]
        self.back_colors = [(40, 60, 20 + index * 21) for index in range(9)]
        self.cards = []
        for index, (front_color, back_color) in enumerate(zip(self.front_colors, self.back_colors)):
            card = {"id": str(index)}
            for face, color in (("front", front_color), ("back", back_color)):
                path = self.directory / f"{face}-{index}.png"
                image = Image.new("RGB", (315, 440), color)
                ImageDraw.Draw(image).rectangle((15, 28, 300, 48), fill="white")
                image.save(path)
                card[f"{face}Path"] = str(path)
                card[f"{face}Source"] = "scryfall"
            self.cards.append(card)

    def render(self, name, cards, *, double_faced=False, mixed=False, alignment_marks=None, cut_guides=None, paper=None,
               requester="Fixture", batch="Dahle test", page_label="CLC full or partial", generated_date=None,
               foil_profile=None, text_profile=None):
        directory = self.directory / name
        directory.mkdir()
        packing = {"sheetPacking": "double-faced-first"} if mixed else {}
        alignment = {} if alignment_marks is None else {"dahleAlignmentMarks": alignment_marks}
        guides = {} if cut_guides is None else {"dahleCutGuides": cut_guides}
        identification = {"version": 1, "requesterName": requester, "batchName": batch}
        finish = {"foilProfile": foil_profile} if foil_profile is not None else {}
        if text_profile is not None:
            finish["textProfile"] = text_profile
        if generated_date is not None:
            identification["generatedDate"] = generated_date
        chunk({"directory": str(directory), **(paper or self.paper), **packing, **alignment, **guides, **finish,
               "cards": cards, "doubleFaced": double_faced,
               "registrationMarks": True,
               "printedIdentification": identification,
               "pageLabels": [{"page": 1, "phase": "fronts", "label": page_label}] +
               ([{"page": 2, "phase": "backs", "label": page_label}] if double_faced else [])})
        result = json.loads((directory / "result.json").read_text())
        self.assertFalse(result["registrationMarks"])
        if alignment_marks:
            self.assertIs(result["dahleAlignmentMarks"], True)
        else:
            self.assertNotIn("dahleAlignmentMarks", result)
        if cut_guides:
            self.assertIs(result["dahleCutGuides"], True)
        else:
            self.assertNotIn("dahleCutGuides", result)
        if foil_profile is not None:
            self.assertEqual(result["foilProfile"], foil_profile)
        else:
            self.assertNotIn("foilProfile", result)
        if text_profile is not None:
            self.assertEqual(result["textProfile"], text_profile)
        else:
            self.assertNotIn("textProfile", result)
        return directory / "sheet.pdf"

    def test_foil_compensation_keeps_neutrals_and_bounds_gamut_with_distinct_midtone_and_chroma_lifts(self):
        samples = [(0, 0, 0), (255, 255, 255), (128, 128, 128), (100, 75, 50), (255, 145, 0)]
        with Image.new("RGB", (len(samples), 1)) as artwork:
            artwork.putdata(samples)
            with compensate_foil(artwork, "rainbow-v1") as rainbow, compensate_foil(artwork, "surge-v1") as surge:
                for corrected, gray, warm in ((rainbow, 144, (117, 88, 59)), (surge, 138, (111, 83, 55))):
                    self.assertEqual(corrected.size, artwork.size)
                    self.assertEqual(corrected.getpixel((0, 0)), samples[0])
                    self.assertEqual(corrected.getpixel((1, 0)), samples[1])
                    self.assertEqual(corrected.getpixel((2, 0)), (gray, gray, gray))
                    self.assertEqual(corrected.getpixel((3, 0)), warm)
                    self.assertGreater(max(warm) - min(warm), 50)
                    red, green, blue = corrected.getpixel((4, 0))
                    self.assertEqual(red, 255)
                    self.assertGreater(blue, 0)
                    self.assertAlmostEqual((green - blue) / (red - blue), 145 / 255, delta=0.005)
            self.assertEqual([artwork.getpixel((x, 0)) for x in range(len(samples))], samples)

    def test_foil_profiles_change_only_dahle_front_art_and_identify_both_faces(self):
        geometry = {b"cm", b"re", b"m", b"l", b"c", b"w", b"RG"}
        for paper in (self.paper, self.letter_paper):
            name = paper["paperSize"]
            baseline = self.render(f"{name}-standard", self.cards[:2], paper=paper, double_faced=True, cut_guides=True)
            with PdfReader(baseline) as original:
                source_details = json.loads((baseline.parent / "result.json").read_text())["images"]
                for profile, label in (("rainbow-v1", "Rainbow foil"), ("surge-v1", "Surge foil")):
                    with self.subTest(paper=name, profile=profile):
                        sheet = self.render(f"{name}-{profile}", self.cards[:2], paper=paper, double_faced=True,
                                            cut_guides=True, foil_profile=profile, generated_date="2026-11-20")
                        actual_details = json.loads((sheet.parent / "result.json").read_text())["images"]
                        self.assertEqual(actual_details, source_details)
                        with PdfReader(sheet) as adjusted:
                            for face, (before, after) in enumerate(zip(original.pages, adjusted.pages)):
                                self.assertEqual(before.mediabox, after.mediabox)
                                self.assertEqual([op for op in before.get_contents().operations if op[1] in geometry],
                                                 [op for op in after.get_contents().operations if op[1] in geometry])
                                self.assertIn(label, after.extract_text())
                                self.assertIn("Generated 2026-11-20", after.extract_text())
                                for old_image, new_image in zip(before.images, after.images):
                                    self.assertEqual(old_image.image.size, new_image.image.size)
                                    if face == 0:
                                        old_color = old_image.image.getpixel((160, 220))
                                        new_color = new_image.image.getpixel((160, 220))
                                        self.assertGreater(sum(new_color), sum(old_color))
                                        self.assertGreater(max(new_color) - min(new_color), max(old_color) - min(old_color))
                                    else:
                                        self.assertEqual(old_image.data, new_image.data)

    def test_foil_profiles_require_dahle_and_reject_unknown_profiles(self):
        for paper, profile in (({"paperSize": "letter"}, "rainbow-v1"), (self.paper, "rainbow"), (self.paper, None),
                               (self.letter_paper, []), (self.letter_paper, True)):
            with self.subTest(paper=paper, profile=profile):
                with self.assertRaisesRegex(ValueError, "supported Dahle foil profile"):
                    chunk({"directory": str(self.directory), **paper, "foilProfile": profile})

    @staticmethod
    def text_card(*, paper="black", ink="white", size=(745, 1040)):
        """A Scryfall-sized scan with rules text, a bold title, a mana symbol and plain artwork."""
        card = Image.new("RGB", size, "#5a3020")
        draw = ImageDraw.Draw(card)
        draw.rectangle((40, 60, 700, 120), fill=paper)
        draw.text((60, 72), "Heavy Title Line", font=ImageFont.load_default(30), fill=ink, stroke_width=1, stroke_fill=ink)
        draw.rectangle((40, 640, 700, 900), fill=paper)
        for row, text in enumerate(("When this creature enters, draw a card.", "Until end of turn, it gains flying.")):
            draw.text((60, 660 + 26 * row), text, font=ImageFont.load_default(18), fill=ink)
        draw.ellipse((60, 760, 88, 788), fill=ink)
        draw.rectangle((72, 764, 76, 784), fill=paper)
        draw.text((94, 763), ": Add one mana of any color.", font=ImageFont.load_default(18), fill=ink)
        draw.rectangle((300, 300, 420, 420), fill="white")
        return card

    def test_text_boost_thickens_only_small_light_letters_and_keeps_bold_weight(self):
        def box_at_double_size(box):
            return [value * 2 for value in box]

        def lit(image, box):
            histogram = image.convert("L").crop(box_at_double_size(box)).histogram()
            return sum(level * count for level, count in enumerate(histogram))

        with self.text_card() as card:
            plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
            light, medium = (boost_light_text(card, profile) for profile in ("light-v1", "medium-v1"))
        rules, title, symbol = (50, 650, 690, 720), (50, 65, 690, 115), (58, 758, 90, 790)
        for boosted in (light, medium):
            self.assertEqual(boosted.size, plain.size)
            self.assertAlmostEqual(lit(boosted, title) / lit(plain, title), 1, delta=0.06)
            for unchanged in ((0, 130, 745, 630), (0, 910, 745, 1040), symbol):
                box = box_at_double_size(unchanged)
                self.assertEqual(boosted.crop(box).tobytes(), plain.crop(box).tobytes())
        self.assertGreater(lit(light, rules), 1.08 * lit(plain, rules))
        self.assertGreater(lit(medium, rules), 1.02 * lit(light, rules))
        # Letters grow by a fraction of a source pixel, so the gaps between them stay open.
        self.assertLess(lit(medium, rules), 1.6 * lit(plain, rules))

    @staticmethod
    def difference(first, second, box=None):
        first, second = (np.asarray(image.convert("RGB").crop(box), dtype=np.int16) for image in (first, second))
        return np.abs(first - second)

    def test_text_boost_keeps_text_and_artwork_in_place(self):
        with self.text_card() as card:
            for name, box in (("rules", (100, 1300, 1400, 1430)), ("title", (100, 130, 1400, 230))):
                plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
                for profile in ("light-v1", "medium-v1"):
                    boosted = boost_light_text(card, profile)
                    offsets = {(x, y): self.difference(boosted, ImageChops.offset(plain, x, y), box).mean()
                               for x in (-1, 0, 1) for y in (-1, 0, 1)}
                    with self.subTest(line=name, profile=profile):
                        self.assertEqual(min(offsets, key=offsets.get), (0, 0))

    def test_text_boost_grows_letters_evenly_in_every_direction(self):
        with self.text_card() as card:
            for profile in ("light-v1", "medium-v1"):
                boosted = boost_light_text(card, profile)
                for turn in (ImageOps.mirror, ImageOps.flip):
                    with self.subTest(profile=profile, turn=turn.__name__):
                        self.assertLess(self.difference(turn(boost_light_text(turn(card), profile)), boosted, (100, 1300, 1400, 1430)).mean(), .5)

    def test_text_boost_smooths_bold_letters_without_changing_their_shape_or_surroundings(self):
        card = Image.new("RGB", (745, 1040), "#7a6a8c")
        # A soft light as bright as the letters reaches the last descender.
        ImageDraw.Draw(card).rectangle((380, 100, 500, 180), fill="white")
        card = card.filter(ImageFilter.GaussianBlur(4))
        ImageDraw.Draw(card).text((60, 72), "Geiger, Bold Sage of Loops", font=ImageFont.load_default(30), fill="white",
                                  stroke_width=1, stroke_fill="white")
        plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
        boosted = boost_light_text(card, "light-v1")
        title = (100, 130, 760, 230)
        self.assertGreater((self.difference(boosted, plain, title) > 20).mean(), .002)
        before, after = (np.asarray(image.convert("L").crop(title)) for image in (plain, boosted))
        self.assertGreater(((before > 180) & (after > 180)).sum() / ((before > 180) | (after > 180)).sum(), .93)
        # Same number of letters and dots, and of counters such as the holes in g, e and o.
        for shapes in ((before > 180, after > 180), (before <= 180, after <= 180)):
            self.assertEqual(*(len(connected_shapes(shape)[1]) for shape in shapes))
        # No dark or light rim around the letters.
        self.assertGreaterEqual(int(after.min()), int(before.min()) - 8)
        near = np.asarray(Image.fromarray((before > 140) | (after > 140)).filter(ImageFilter.MaxFilter(13)))
        self.assertLessEqual(self.difference(boosted, plain, title)[~near].max(), 1)
        touched = [np.asarray(image.convert("L").crop((780, 150, 840, 230))) for image in (plain, boosted)]
        self.assertGreater(touched[1][touched[0] > 250].min(), 245)

    def test_text_boost_leaves_mana_symbols_alone_but_not_a_capital_o(self):
        for name, size, weight, disc, color, ink in (
                ("thin line", 18, 0, 22, "#cbc2bf", "white"), ("bold line", 28, 1, 29, "#cbc2bf", "white"),
                ("white symbol", 22, 0, 25, "white", "white"), ("dim line", 18, 0, 22, "#cec8c6", "#e8e8e8")):
            card = Image.new("RGB", (745, 1040), "black")
            draw = ImageDraw.Draw(card)
            style = {"font": ImageFont.load_default(size), "stroke_width": weight}
            left = draw.textbbox((60, 660), "Pay again", **style)[2] + 8
            bottom = draw.textbbox((60, 660), "Pa", font=style["font"])[3] + 4
            draw.text((60, 660), "Pay again", fill=ink, stroke_fill=ink, **style)
            draw.text((left + disc + 8, 660), "lands you own", fill=ink, stroke_fill=ink, **style)
            draw.ellipse((left, bottom - disc + 1, left + disc - 1, bottom), fill=color)
            draw.rectangle((left + disc // 2 - 2, bottom - disc + 6, left + disc // 2 + 1, bottom - 5), fill="black")
            plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
            symbol = (2 * left, 2 * (bottom - disc), 2 * (left + disc), 2 * bottom + 2)
            for profile in ("light-v1", "medium-v1"):
                boosted = boost_light_text(card, profile)
                with self.subTest(symbol=name, profile=profile):
                    self.assertGreater(self.difference(boosted, plain, (120, 1300, symbol[0] - 16, 1400)).max(), 40)
                    self.assertEqual(self.difference(boosted, plain, symbol).max(), 0)
        card = Image.new("RGB", (745, 1040), "black")
        draw = ImageDraw.Draw(card)
        font = ImageFont.load_default(27)
        draw.text((60, 660), "Only one O in a line", font=font, fill="white")
        left = draw.textbbox((60, 660), "Only one ", font=font)[2]
        self.assertGreater(self.difference(boost_light_text(card, "light-v1"), card.resize((1490, 2080), Image.Resampling.LANCZOS),
                                           (2 * left, 1300, 2 * left + 12, 1400)).max(), 40)

    def test_text_boost_does_not_redraw_background_grain_or_faded_letters(self):
        style = {"font": ImageFont.load_default(30), "stroke_width": 1}
        grain = np.random.default_rng(7).integers(-45, 46, (1040, 745, 1), dtype=np.int16)
        textured = Image.fromarray((118 + grain).repeat(3, axis=2).clip(0, 255).astype(np.uint8))
        faded = Image.new("RGB", (745, 1040), "black")
        for name, card, text in (("grain", textured, "Land of Power and Plants"), ("faded", faded, "TRIP MINING TOWN")):
            draw = ImageDraw.Draw(card)
            if name == "grain":
                draw.text((63, 75), text, fill="black", stroke_fill="black", **style)
            draw.text((60, 72), text, fill="white", stroke_fill="white", **style)
            box = draw.textbbox((60, 72), text[0], **style)
            if name == "faded":
                # Artwork dims the left arm of the first letter, as on a name that runs behind the picture.
                shade = np.asarray(card).astype(np.float32)
                shade[:, :int(box[0] + .4 * (box[2] - box[0]))] *= .65
                card = Image.fromarray(shade.astype(np.uint8))
                area = (2 * box[0] - 8, 150, 2 * box[2] - 4, 220)
            else:
                area = (100, 130, 1100, 230)
            # A second line proves that the card itself is boosted.
            ImageDraw.Draw(card).rectangle((40, 640, 700, 720), fill="black")
            ImageDraw.Draw(card).text((60, 660), "Until end of turn, it gains flying.", font=ImageFont.load_default(18), fill="white")
            plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
            boosted = boost_light_text(card, "light-v1")
            with self.subTest(name=name):
                self.assertGreater(self.difference(boosted, plain, (100, 1300, 1400, 1430)).max(), 40)
                self.assertLessEqual(self.difference(boosted, plain, area).max(), 10)

    def test_text_boost_leaves_a_line_alone_when_frame_texture_joins_its_letters(self):
        style = {"font": ImageFont.load_default(30), "stroke_width": 1}
        for name, veins in (("textured", True), ("clean", False)):
            card = Image.new("RGB", (745, 1040), "#503038")
            draw = ImageDraw.Draw(card)
            text = "Phil Foglio Illus"
            if veins:
                # Pale veins of the frame run into a few letters. No single letter has much of them.
                for index in (1, 3, 5, 8, 12, 14):
                    _, top, right, _ = draw.textbbox((60 + draw.textlength(text[:index], font=style["font"]), 72), text[index], **style)
                    draw.line((right - 3, top + 2, right + 2, top - 3), fill="#afafaf", width=2)
            draw.text((60, 72), text, fill="white", stroke_fill="white", **style)
            plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
            boosted = boost_light_text(card, "light-v1")
            change = 0 if boosted is None else self.difference(boosted, plain, (100, 120, 700, 240)).max()
            with self.subTest(name=name):
                if veins:
                    self.assertLessEqual(change, 4)
                else:
                    self.assertGreater(change, 40)

    def test_text_boost_judges_a_line_with_descenders_as_one_line(self):
        style = {"font": ImageFont.load_default(30), "stroke_width": 1}
        card = Image.new("RGB", (745, 1040), "#503038")
        draw = ImageDraw.Draw(card)
        text = "Baggy Piggy Hall Illus"
        # Pale veins run into letters of the first words, which end lower because of g and y.
        for index in (0, 1, 6, 7, 12, 13):
            _, top, right, _ = draw.textbbox((60 + draw.textlength(text[:index], font=style["font"]), 72), text[index], **style)
            draw.line((right - 3, top + 2, right + 4, top - 5), fill="#afafaf", width=2)
        draw.text((60, 72), text, fill="white", stroke_fill="white", **style)
        boosted = boost_light_text(card, "light-v1")
        if boosted is not None:
            self.assertLessEqual(self.difference(boosted, card.resize(boosted.size, Image.Resampling.LANCZOS)).max(), 4)

    def test_text_boost_leaves_a_letter_alone_when_one_patch_of_artwork_joins_it(self):
        style = {"font": ImageFont.load_default(30), "stroke_width": 1}
        card = Image.new("RGB", (745, 1040), "#503038")
        draw = ImageDraw.Draw(card)
        before, after = "Echoes of the Enchantm", "ent Realm"
        left, _, right, _ = draw.textbbox((60 + draw.textlength(before[:-1], font=style["font"]), 72), "m", **style)
        # In a long line, one pink petal behind the "m" is a tiny share of all letters.
        draw.rectangle((right - 2, 90, right + 3, 95), fill="#f0c8f0")
        for x, text in ((60, before), (right + 12, after)):
            draw.text((x, 72), text, fill="white", stroke_fill="white", **style)
        plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
        boosted = boost_light_text(card, "light-v1")
        self.assertGreater(self.difference(boosted, plain, (100, 130, 2 * left - 40, 230)).max(), 40)
        self.assertLessEqual(self.difference(boosted, plain, (2 * right, 176, 2 * right + 10, 196)).max(), 4)

    def test_text_boost_leaves_a_thin_line_alone_among_the_dots_of_a_coarse_print(self):
        for name, dotted in (("dotted", True), ("clean", False)):
            card = Image.new("RGB", (745, 1040), "#6a5040")
            ImageDraw.Draw(card).text((60, 660), "Mono Artifact", font=ImageFont.load_default(20), fill="white")
            if dotted:
                pixels = np.array(card)
                pixels[650:692:6, 40:240:6] = 235
                card = Image.fromarray(pixels)
            with self.subTest(name=name):
                self.assertEqual(boost_light_text(card, "medium-v1") is None, dotted)

    def test_text_boost_keeps_shaded_artwork_beside_a_bold_line(self):
        card = Image.new("RGB", (745, 1040), "black")
        draw = ImageDraw.Draw(card)
        style = {"font": ImageFont.load_default(30), "stroke_width": 1}
        draw.text((60, 72), "Creature of Loops", fill="white", stroke_fill="white", **style)
        left = draw.textbbox((60, 72), "Creature of Loops", **style)[2] + 8
        # White hatching on gray, as in a pen drawing.
        draw.rectangle((left, 88, left + 47, 98), fill="#787878")
        draw.rectangle((left, 88, left + 47, 89), fill="white")
        for x in range(left, left + 48, 4):
            draw.rectangle((x, 88, x + 2, 98), fill="white")
        plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
        boosted = boost_light_text(card, "light-v1")
        self.assertGreater(self.difference(boosted, plain, (100, 130, 2 * left - 20, 230)).max(), 40)
        self.assertLessEqual(self.difference(boosted, plain, (2 * left - 4, 130, 2 * left + 110, 230)).max(), 15)

    def test_text_boost_keeps_the_tone_of_each_bold_letter_and_skips_duller_frame_parts(self):
        card = Image.new("RGB", (745, 1040), "#302040")
        draw = ImageDraw.Draw(card)
        style = {"font": ImageFont.load_default(30), "stroke_width": 1}
        draw.text((60, 72), "Creature of", fill="white", stroke_fill="white", **style)
        gray, plate = draw.textbbox((60, 72), "Creature of ", **style)[2], (40, 78, 49, 106)
        draw.text((gray, 72), "Loops", fill="#e4e4e4", stroke_fill="#e4e4e4", **style)
        draw.rectangle(plate, fill="#c8c8c8")
        plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
        boosted = boost_light_text(card, "light-v1")
        self.assertEqual(self.difference(boosted, plain, (74, 150, 104, 216)).max(), 0)
        word = (2 * gray, 140, 2 * gray + 200, 230)
        self.assertGreater(self.difference(boosted, plain, word).max(), 20)
        inside = [np.asarray(image.convert("L").crop(word)) for image in (plain, boosted)]
        inside = [np.median(image[inside[0] > 215]) for image in inside]
        self.assertAlmostEqual(inside[1], inside[0], delta=6)

    def test_text_boost_does_not_weld_letters_to_a_bright_highlight_behind_them(self):
        style = {"font": ImageFont.load_default(30), "stroke_width": 1}
        for name, highlight in (("highlight", True), ("clean", False)):
            card = Image.new("RGB", (745, 1040), "#8c7a68")
            draw = ImageDraw.Draw(card)
            left, right = (60 + draw.textlength(text, font=style["font"]) for text in ("Wrath of ", "Wrath of th"))
            if highlight:
                # A pale streak of the artwork, almost as bright as the letters, runs behind "th".
                draw.polygon(((left - 6, 88), (right, 80), (right, 92), (left - 6, 98)), fill="#dcecee")
            draw.text((60, 72), "Wrath of the Skies", fill="white", stroke_fill="white", **style)
            plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
            boosted = boost_light_text(card, "light-v1")
            # Between the "t" and the "h", where the streak shows through.
            gap = int(2 * (60 + draw.textlength("Wrath of t", font=style["font"])))
            with self.subTest(name=name):
                # The rest of the title is smoothed either way.
                self.assertGreater(self.difference(boosted, plain, (100, 130, 2 * int(left) - 44, 230)).max(), 40)
                self.assertLessEqual(self.difference(boosted, plain, (gap - 8, 150, gap + 8, 200)).max(), 15 if highlight else 255)

    def test_text_boost_does_not_paint_a_chip_of_artwork_in_the_white_of_the_title(self):
        card = Image.new("RGB", (745, 1040), "black")
        draw = ImageDraw.Draw(card)
        style = {"font": ImageFont.load_default(30), "stroke_width": 1}
        draw.text((60, 72), "Creature of Loops", fill="white", stroke_fill="white", **style)
        left = draw.textbbox((60, 72), "Creature of Loops", **style)[2] + 6
        # Cream artwork shows through a gap in the outline. It is too small to have an inside.
        draw.polygon(((left, 92), (left + 9, 86), (left + 9, 88), (left + 2, 95)), fill="#e7dcca")
        plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
        boosted = boost_light_text(card, "light-v1")
        self.assertGreater(self.difference(boosted, plain, (100, 130, 2 * left - 20, 230)).max(), 40)
        self.assertLessEqual(self.difference(boosted, plain, (2 * left - 2, 160, 2 * left + 30, 200)).max(), 4)

    def test_text_boost_includes_descenders_dashes_and_short_last_words(self):
        card = Image.new("RGB", (745, 1040), "black")
        draw = ImageDraw.Draw(card)
        font = ImageFont.load_default(18)
        rows = ("Whenever you gain life, each other player", "discards a card and you draw cards equal to", "four.")
        for row, text in enumerate(rows):
            draw.text((60, 660 + 26 * row), text, font=font, fill="white")
        end = draw.textbbox((60, 660), rows[0], font=font)[2]
        draw.rectangle((end + 6, 670, end + 18, 671), fill="white")
        plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
        boosted = boost_light_text(card, "light-v1")
        y = draw.textbbox((60, 660), "Whenever ", font=font)[2]
        base = draw.textbbox((60, 660), "W", font=font)[3]
        for name, box in (("descender", (2 * y, 2 * base + 3, 2 * y + 20, 2 * base + 9)), ("dash", (2 * end + 10, 1330, 2 * end + 40, 1352)),
                          ("last word", (118, 1424, 160, 1460))):
            with self.subTest(name=name):
                self.assertGreater(self.difference(boosted, plain, box).max(), 40)

    def test_text_boost_includes_the_dot_of_an_i_among_tall_letters(self):
        card = Image.new("RGB", (745, 1040), "black")
        draw = ImageDraw.Draw(card)
        for column in range(24):
            x = 60 + 12 * column
            # Every fourth letter is an i whose dot is level with the top of the tall letters.
            draw.rectangle((x, 667 if column % 4 == 3 else 660, x + 1, 679), fill="white")
            if column % 4 == 3:
                draw.rectangle((x, 660, x + 2, 662), fill="white")
        plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
        for profile in ("light-v1", "medium-v1"):
            boosted = boost_light_text(card, profile)
            for column in range(3, 24, 4):
                x = 2 * (60 + 12 * column)
                with self.subTest(profile=profile, column=column):
                    self.assertGreater(self.difference(boosted, plain, (x - 3, 1317, x + 9, 1329)).max(), 40)

    def test_medium_text_boost_smooths_the_steps_of_slanted_strokes(self):
        card = Image.new("RGB", (745, 1040), "black")
        draw = ImageDraw.Draw(card)
        for column in range(24):
            for row in range(18):
                x = 80 + 14 * column - row // 3
                draw.rectangle((x, 660 + row, x + 1, 660 + row), fill="white")

        def roughness(image):
            """How far the left edge of each stroke strays from a straight line, in pixels."""
            lines = np.asarray(image.convert("L"), dtype=np.float32)[1326:1350]
            rows, strays = np.arange(len(lines)), []
            for column in range(3, 20):
                left = 2 * (80 + 14 * column) - 24
                stroke = lines[:, left:left + 30]
                edge = (stroke * np.arange(30)).sum(axis=1) / stroke.sum(axis=1) - stroke.sum(axis=1) / 510
                strays.append(np.abs(edge - np.polyval(np.polyfit(rows, edge, 1), rows)).mean())
            return np.mean(strays)

        plain = card.resize((1490, 2080), Image.Resampling.LANCZOS)
        self.assertLess(roughness(boost_light_text(card, "medium-v1")), .8 * roughness(plain))

    def test_medium_text_boost_gives_letters_more_width_on_darker_ground(self):
        def ink(paper, profile):
            level = 255 - paper
            card = self.text_card(paper=(paper,) * 3)
            boosted, plain = boost_light_text(card, profile), card.resize((1490, 2080), Image.Resampling.LANCZOS)
            cover = [np.clip((np.asarray(image.convert("L").crop((100, 1300, 1400, 1430)), dtype=float) - paper) / level, 0, 1).sum()
                     for image in (boosted, plain)]
            return cover[0] / cover[1]

        self.assertGreater(ink(10, "medium-v1"), 1.05 * ink(70, "medium-v1"))
        self.assertAlmostEqual(ink(10, "light-v1"), ink(70, "light-v1"), delta=.04)

    def test_medium_text_boost_redraws_only_cleanly_scanned_letters(self):
        font = ImageFont.load_default(18)

        def card(paper="black", ink="white"):
            image = Image.new("RGB", (745, 1040), paper)
            for row, text in enumerate(("When this creature enters, draw a card.", "Until end of turn, it gains flying.")):
                ImageDraw.Draw(image).text((60, 660 + 26 * row), text, font=font, fill=ink)
            return image

        clean = card()
        printed = card("#202020")
        # The dots of a coarse print around the letters.
        dots = np.asarray(printed).copy()
        dots[::3, ::3] = np.maximum(dots[::3, ::3], 110)
        # A blurred scan leaves the hairlines faint.
        faint = clean.filter(ImageFilter.GaussianBlur(1.5)).point(lambda value: min(255, value * 2.4))
        # Characters built from many parallel strokes with two pixels between them.
        dense = card()
        for column in range(12):
            x = 60 + 24 * column
            for bar in range(5):
                ImageDraw.Draw(dense).rectangle((x, 720 + 4 * bar, x + 16, 721 + 4 * bar), fill="white")
            ImageDraw.Draw(dense).rectangle((x, 720, x + 1, 737), fill="white")
        for name, image, redrawn in (("clean", clean, True), ("coarse print", Image.fromarray(dots), False),
                                     ("faint", faint, False), ("dense", dense, False)):
            rgb = np.asarray(image, dtype=np.float32)
            thin, _ = find_light_text(rgb)
            chosen = clean_letters(rgb, thin)
            with self.subTest(name=name):
                self.assertGreater(thin.sum(), 1500)
                self.assertFalse((chosen & ~thin).any())
                self.assertEqual(chosen.sum(), thin.sum() if redrawn else 0)

    def test_medium_text_boost_keeps_the_tone_of_gray_and_colored_letters(self):
        for name, ink, y in (("rules", (255, 240, 226), 660), ("collector line", (128, 128, 128), 985)):
            card = Image.new("RGB", (745, 1040), "black")
            ImageDraw.Draw(card).text((60, y), "Whenever a creature enters, draw a card", font=ImageFont.load_default(18), fill=ink)
            boosted = np.asarray(boost_light_text(card, "medium-v1"))[2 * y:2 * y + 48, 120:700]
            plain = np.asarray(card.resize((1490, 2080), Image.Resampling.LANCZOS))
            with self.subTest(name=name):
                brightest = boosted[boosted.min(axis=2) > ink[2] - 25]
                self.assertGreater(len(brightest), 200)
                self.assertLessEqual(np.abs(np.median(brightest, axis=0) - ink).max(), 6)
                self.assertLessEqual(boosted.max(), plain.max())

    def test_text_boost_strengthens_gray_collector_lines_only_in_a_black_border(self):
        for paper, ink, changes in (("black", "#808080", True), ("#4a3a5c", "#a0a0a0", False)):
            card = Image.new("RGB", (745, 1040), paper)
            ImageDraw.Draw(card).text((60, 985), "R 0123 SET EN Artist Name Here", font=ImageFont.load_default(14), fill=ink)
            boosted = boost_light_text(card, "light-v1")
            with self.subTest(paper=paper):
                self.assertEqual(boosted is not None, changes)

    def test_text_boost_leaves_artwork_without_light_text_alone(self):
        blank = Image.new("RGB", (745, 1040), "black")
        dots = blank.copy()
        for y in range(4, 1040, 8):
            for x in range(4, 745, 8):
                dots.paste("white", (x, y, x + 4, y + 4))
        for name, card in (("blank", blank), ("dark text", self.text_card(paper="white", ink="black")),
                           ("light ground", self.text_card(paper="#b8b8b8")),
                           ("dense pattern", dots), ("tiny", Image.new("RGB", (8, 8), "white"))):
            with self.subTest(name=name):
                self.assertIsNone(boost_light_text(card, "medium-v1"))

    def test_text_boost_applies_only_to_standard_scryfall_scans(self):
        path = self.directory / "text.png"
        self.text_card().save(path)
        for source, options in (("scryfall", {}), ("saved-mpc", {}), (None, {}), ("scryfall", {"meld_result": True})):
            with self.subTest(source=source, options=options):
                plain, details, size = dahle_face(path, source, self.bleed, **options)
                boosted, boosted_details, boosted_size = dahle_face(path, source, self.bleed, text_profile="light-v1", **options)
                self.assertEqual(boosted_details, details)
                if source == "scryfall" and not options:
                    self.assertEqual((plain["/Width"], boosted["/Width"]), (745 + 2 * 18, 2 * 745 + 2 * 36))
                    # The trim keeps its scale and center; only the clipped bleed may round differently.
                    for actual, expected in zip(boosted_size, size):
                        self.assertAlmostEqual(actual, expected, delta=0.1)
                    # Same place on the card at half scale, and no visible compression around the letters.
                    images = [Image.open(BytesIO(image._data)).convert("RGB") for image in (plain, boosted)]
                    self.assertLess(self.difference(images[1].reduce(2), images[0], (300, 280, 460, 460)).max(), 60)
                    expected = boost_light_text(self.text_card(), "light-v1")
                    actual = images[1].crop((36, 36, 36 + expected.width, 36 + expected.height))
                    self.assertLess(self.difference(actual, expected, (100, 1300, 1400, 1430)).mean(), .8)
                else:
                    self.assertEqual(boosted_size, size)
                    self.assertEqual(boosted._data, plain._data)
        for size in ((488, 680), (1490, 2080)):
            with self.subTest(size=size):
                scan = self.directory / f"{size[0]}.png"
                self.text_card().resize(size).save(scan)
                self.assertEqual(dahle_face(scan, "scryfall", self.bleed, text_profile="light-v1")[0]._data,
                                 dahle_face(scan, "scryfall", self.bleed)[0]._data)

    def test_text_profiles_cover_both_faces_combine_with_foil_and_name_the_setting(self):
        path = self.directory / "text.png"
        self.text_card().save(path)
        cards = [{"id": str(index), "frontPath": str(path), "backPath": str(path),
                  "frontSource": "scryfall", "backSource": "scryfall"} for index in range(2)]
        for paper in (self.paper, self.letter_paper):
            name = paper["paperSize"]
            baseline = self.render(f"{name}-text-standard", cards, paper=paper, double_faced=True, cut_guides=True)
            for profile, label, foil in (("light-v1", "Light text boost", None), ("medium-v1", "Medium text boost", "rainbow-v1")):
                with self.subTest(paper=name, profile=profile):
                    sheet = self.render(f"{name}-text-{profile}", cards, paper=paper, double_faced=True, cut_guides=True,
                                        foil_profile=foil, text_profile=profile, generated_date="2026-11-20")
                    self.assertEqual(json.loads((sheet.parent / "result.json").read_text())["images"],
                                     json.loads((baseline.parent / "result.json").read_text())["images"])
                    with PdfReader(baseline) as original, PdfReader(sheet) as adjusted:
                        for before, after in zip(original.pages, adjusted.pages):
                            self.assertIn(label, after.extract_text())
                            self.assertEqual("Rainbow foil" in after.extract_text(), foil is not None)
                            self.assertEqual([op for op in before.get_contents().operations if op[1] == b"re"],
                                             [op for op in after.get_contents().operations if op[1] == b"re"])
                            for old_image, new_image in zip(before.images, after.images):
                                self.assertEqual(new_image.image.size, tuple(2 * side for side in old_image.image.size))

    def test_individual_cards_are_thickened_on_both_faces_without_touching_the_rest_of_the_sheet(self):
        path = self.directory / "text.png"
        self.text_card().save(path)
        cards = [{"id": str(index), "frontPath": str(path), "backPath": str(path),
                  "frontSource": "scryfall", "backSource": "scryfall"} for index in range(3)]
        for paper in (self.paper, self.letter_paper):
            with self.subTest(paper=paper["paperSize"]):
                name = paper["paperSize"]
                plain, light, medium = (self.render(f"{name}-cards-{profile}", cards, paper=paper, double_faced=True, text_profile=profile)
                                        for profile in (None, "light-v1", "medium-v1"))
                both = lambda profile: {"frontTextProfile": profile, "backTextProfile": profile}
                mixed = self.render(f"{name}-cards-mixed", [cards[0], {**cards[1], **both("light-v1")},
                                                            {**cards[2], **both("medium-v1")}], paper=paper, double_faced=True)
                result = json.loads((mixed.parent / "result.json").read_text())
                self.assertEqual(result["cardTextProfiles"], {"1": {"front": "light-v1", "back": "light-v1"},
                                                              "2": {"front": "medium-v1", "back": "medium-v1"}})
                self.assertNotIn("cardTextProfiles", json.loads((plain.parent / "result.json").read_text()))
                pages = {}
                for key, sheet in (("plain", plain), ("light", light), ("medium", medium), ("mixed", mixed)):
                    with PdfReader(sheet) as reader:
                        pages[key] = [({image.data for image in page.images}, page.extract_text()) for page in reader.pages]
                # The two faces of a paired token can have different settings.
                paired = self.render(f"{name}-cards-paired", [{**cards[0], "backTextProfile": "medium-v1"}], paper=paper, double_faced=True)
                with PdfReader(paired) as reader:
                    faces = [{image.data for image in page.images} for page in reader.pages]
                self.assertEqual(faces, [pages["plain"][0][0], pages["medium"][1][0]])
                for face in range(2):
                    # The sheet holds one image of each kind and every one matches its whole-sheet counterpart.
                    self.assertEqual(pages["mixed"][face][0], pages["plain"][face][0] | pages["light"][face][0] | pages["medium"][face][0])
                    self.assertIn("Text boost: 2 cards", pages["mixed"][face][1])
                    self.assertNotIn("oost", pages["plain"][face][1])

    def test_individual_card_settings_reject_other_layouts_and_a_sheet_setting(self):
        for request, profile in ((self.paper, "standard"), (self.paper, None), (self.paper, ["light-v1"]), ({"paperSize": "letter"}, "light-v1"),
                                 ({**self.paper, "textProfile": "light-v1"}, "light-v1")):
            with self.subTest(request=request, profile=profile):
                with self.assertRaisesRegex(ValueError, "supported Dahle small text profile for each card"):
                    chunk({"directory": str(self.directory), "doubleFaced": True, **request,
                           "cards": [{**self.cards[0], "frontTextProfile": profile}]})
        with self.assertRaisesRegex(ValueError, "supported Dahle small text profile for each card"):
            chunk({"directory": str(self.directory), "doubleFaced": False, **self.paper,
                   "cards": [{"id": "0", "frontPath": self.cards[0]["frontPath"], "backTextProfile": "light-v1"}]})

    def test_text_profiles_require_dahle_and_reject_unknown_profiles(self):
        for paper, profile in (({"paperSize": "letter"}, "light-v1"), (self.paper, "light"), (self.paper, None),
                               (self.letter_paper, []), (self.letter_paper, True)):
            with self.subTest(paper=paper, profile=profile):
                with self.assertRaisesRegex(ValueError, "supported Dahle small text profile"):
                    chunk({"directory": str(self.directory), **paper, "textProfile": profile})

    @staticmethod
    def mm_operators(page, operator):
        return [tuple(round(float(value) / POINTS_PER_MM, 4) for value in operands)
                for operands, name in page.get_contents().operations if name == operator]

    def check_media_and_labels(self, page, *, proof_sheet=False):
        self.assertEqual(page.rotation, 0)
        self.assertAlmostEqual(float(page.mediabox.width) / POINTS_PER_MM, 210, places=5)
        self.assertAlmostEqual(float(page.mediabox.height) / POINTS_PER_MM, 297, places=5)
        label_positions = []
        page.extract_text(visitor_text=lambda text, cm, tm, font, size:
                          label_positions.append((tm, size)) if text.strip() else None)
        self.assertEqual(len(label_positions), 4 if proof_sheet else 3)
        for position, size in label_positions[:3]:
            self.assertGreater((position[5] - size * 0.3) / POINTS_PER_MM, self.row_cuts[0] + 0.22)
        if proof_sheet:
            position, size = label_positions[-1]
            self.assertLess((position[5] + size * 0.8) / POINTS_PER_MM, self.row_cuts[-1] - 0.22)

    def check_media_and_ticks(self, page, *, alignment_marks=False):
        self.check_media_and_labels(page)
        ticks = slice(0, 8) if alignment_marks else slice(None)
        self.assertEqual(self.mm_operators(page, b"m")[ticks], [(x, y) for y in self.row_cuts for x in (4.5, 204.2)])
        self.assertEqual(self.mm_operators(page, b"l")[ticks], [(x, y) for y in self.row_cuts for x in (5.8, 205.5)])
        self.assertEqual(sum(operator == b"S" for _, operator in page.get_contents().operations), 10 if alignment_marks else 8)

    def check_alignment_guides(self, page, occupied_boundaries, *, proof_sheet=False):
        guide_starts, guide_ends = [], []
        for bottom, boundaries in zip(self.cell_bottoms, occupied_boundaries):
            for x in boundaries:
                guide_starts.extend(((x, bottom + 6), (x, bottom + 82)))
                guide_ends.extend(((x, bottom + 9), (x, bottom + 85)))
        guides = slice(8, -3) if proof_sheet else slice(8, None)
        self.assertEqual(self.mm_operators(page, b"m")[guides], guide_starts * 2)
        self.assertEqual(self.mm_operators(page, b"l")[guides], guide_ends * 2)
        self.assertEqual(self.mm_operators(page, b"w")[1:3], [(0.4,), (0.18,)])
        self.assertEqual([tuple(values) for values, operator in page.get_contents().operations if operator == b"G"][:3],
                         [(0,), (1,), (0,)])
        # The stroke is centered in the 3 mm gutter between finished cards.
        self.assertGreater(self.bleed - self.mm_operators(page, b"w")[1][0] / 2, 1.25)

    def check_cut_guides(self, page, occupied_cells, *, proof_sheet=False, letter=False):
        count = 4 * len(occupied_cells)
        starts = self.mm_operators(page, b"m")[: -3 if proof_sheet else None]
        ends = self.mm_operators(page, b"l")[: -3 if proof_sheet else None]
        curves = self.mm_operators(page, b"c")
        rows = (275.98, 185.2, 94.2, 3.42) if letter else self.row_cuts
        strip_starts, strip_ends = ([(x, y) for y in rows] for x in (3.2, 212.7 if letter else 206.8))
        line_starts = strip_starts * 2
        self.assertEqual(starts[:len(line_starts)], line_starts)
        self.assertEqual(ends, strip_ends * 2)
        arc_starts = starts[len(line_starts):]
        self.assertEqual(len(arc_starts), 2 * count)
        self.assertEqual(len(curves), 2 * count)
        self.assertEqual(arc_starts[:count], arc_starts[count:])
        self.assertEqual(curves[:count], curves[count:])
        operations = page.get_contents().operations
        stroke_colors = [(op, tuple(map(float, values))) for values, op in operations if op in (b"G", b"RG")]
        gray = (b"G", (0,))
        lime = (b"RG", (0.58, 1, 0.06))
        widths = [(0.44,), (0.28,)]
        colors = [gray, lime]
        if occupied_cells:
            widths.extend([(0.52,), (0.40,)])
            colors.extend([gray, lime])
        self.assertEqual(self.mm_operators(page, b"w")[:len(widths)], widths)
        self.assertEqual([tuple(values) for values, op in operations if op == b"J"], [(0,)] * (len(widths) // 2))
        self.assertEqual(stroke_colors[:len(colors)], colors)
        self.assertEqual(sum(op == b"S" for _, op in operations), len(widths) + (3 if proof_sheet else 0))
        strip_half_width = widths[0][0] / 2
        self.assertAlmostEqual(self.bleed - strip_half_width, 1.28)
        if not occupied_cells:
            self.assertEqual(stroke_colors, colors)  # The back has no lime corner arcs.
            return

        arc_half_width = widths[2][0] / 2
        lime_half_width = widths[3][0] / 2
        corner_inset = self.bleed + 3
        corners = [(x, y, horizontal, vertical) for left, bottom in occupied_cells
                   for x, horizontal in ((left + corner_inset, -1), (left + self.cell_width - corner_inset, 1))
                   for y, vertical in ((bottom + corner_inset, -1), (bottom + self.cell_height - corner_inset, 1))]
        outline_points, lime_points = [], []
        for arc_index, ((x, y, horizontal, vertical), start, curve) in enumerate(zip(corners, arc_starts, curves)):
            vectors = [((px - x) * horizontal, (py - y) * vertical)
                       for px, py in (start, curve[:2], curve[2:4], curve[4:])]
            self.assertAlmostEqual(math.degrees(math.atan2(vectors[0][1], vectors[0][0])), 25, places=2)
            self.assertAlmostEqual(math.degrees(math.atan2(vectors[-1][1], vectors[-1][0])), 65, places=2)
            for index in range(21):
                t = index / 20
                weights = ((1-t)**3, 3*t*(1-t)**2, 3*t*t*(1-t), t**3)
                dx, dy = (sum(weight * vector[axis] for weight, vector in zip(weights, vectors)) for axis in range(2))
                radius = math.hypot(dx, dy)
                self.assertAlmostEqual(radius - arc_half_width - 3, 0.50, places=3)
                self.assertAlmostEqual(radius - lime_half_width - 3, 0.56, places=3)
                # A bound for the whole stroke, including both butt ends, along either axis.
                self.assertGreater(corner_inset - max(dx, dy) - arc_half_width, 0.75)
                if arc_index < 4:
                    # For visible peeks, sample just inside the lime stroke beyond the antialiased edge.
                    for points, inward in ((outline_points, arc_half_width), (lime_points, lime_half_width - 0.03)):
                        scale = (radius - inward) / radius
                        points.append((horizontal * (28.5 + dx * scale), vertical * (41 + dy * scale)))
        self.check_punch_window(outline_points, lime_points)

    def check_punch_window(self, outline_points, lime_points):
        def clearance(points, dx=0, dy=0, angle=0, *, width=63, height=88, radius=3):
            cos, sin = math.cos(math.radians(angle)), math.sin(math.radians(angle))
            distances = []
            for px, py in points:
                x, y = px - dx, py - dy
                x, y = abs(x * cos + y * sin) - width / 2 + radius, abs(-x * sin + y * cos) - height / 2 + radius
                distances.append(math.hypot(max(x, 0), max(y, 0)) + min(max(x, y), 0) - radius)
            return min(distances)

        self.assertAlmostEqual(clearance(outline_points), 0.50, places=3)
        for degrees in range(0, 360, 5):
            angle = math.radians(degrees)
            x, y = math.cos(angle), math.sin(angle)
            self.assertGreater(clearance(outline_points, 0.45 * x, 0.45 * y), 0.045)
            self.assertLess(clearance(lime_points, 0.85 * x, 0.85 * y), -0.15)
        # Model a slightly wider/longer opening and a smaller corner radius together.
        self.assertGreater(clearance(outline_points, 0.2, 0.2, width=63.2, height=88.2, radius=2.85), 0.01)
        # Modest skew can combine with an otherwise tolerated shift to show the guide.
        for degrees in (-0.75, 0.75):
            self.assertGreater(clearance(outline_points, angle=degrees), 0.20)
            self.assertLess(clearance(lime_points, 0.45, angle=degrees), -0.035)

    def check_image(self, page, slot, color):
        image = page.images[f"/Card{slot + 1}"].image
        for point, expected in (((160, 220), color), ((160, 40), (255, 255, 255))):
            self.assertTrue(all(abs(channel - goal) <= 3 for channel, goal in zip(image.getpixel(point), expected)))

    def check_letter_margin_labels(self, page, *, proof_sheet=False, cut_guides=False):
        self.assertEqual(page.rotation, 0)
        self.assertAlmostEqual(float(page.mediabox.width), 612)
        self.assertAlmostEqual(float(page.mediabox.height), 792)
        labels = []
        page.extract_text(visitor_text=lambda text, cm, tm, font, size:
                          labels.append((text.rstrip(), tm, size)) if text.strip() else None)
        left_count = 3 if cut_guides else 2
        self.assertEqual(len(labels), left_count + int(proof_sheet))
        column_edges = [(3, 8.95)] * left_count
        if proof_sheet:
            column_edges.append((206.95, 212.9))
        for (text, position, size), (left, right) in zip(labels, column_edges):
            self.assertEqual(position[:4], [0, 1, -1, 0])
            # Courier's ascent projects to the left after the quarter turn.
            self.assertGreater((position[4] - size * 0.8) / POINTS_PER_MM, left)
            self.assertLess((position[4] + size * 0.3) / POINTS_PER_MM, right)
        if cut_guides:
            scales = [float(values[0]) / 100 for values, op in page.get_contents().operations if op == b"Tz"]
            self.assertEqual(len(scales), 3)
            for index, ((text, position, size), scale) in enumerate(zip(labels[:3], scales)):
                self.assertEqual(size, 6.8)
                self.assertGreater(scale, 0.5)
                self.assertLessEqual(scale, 1)
                start = position[5] / POINTS_PER_MM
                end = start + size * 0.6 * len(text) * scale / POINTS_PER_MM
                self.assertGreater(start, self.letter_row_cuts[index + 1] + 2.99)
                self.assertLess(end, self.letter_row_cuts[index] - 2.99)
        else:
            for text, position, size in labels[:left_count]:
                self.assertGreater(position[5] / POINTS_PER_MM, 3)
                self.assertLess((position[5] + size * 0.6 * len(text)) / POINTS_PER_MM, 276.4)

    def test_printed_paper_and_date_fit_a4_and_letter_on_both_faces(self):
        requester, batch, label = "R" * 48, "B" * 96, "S" * 96
        for paper, cut_guides, stock in ((self.paper, True, "A4"),
                                         (self.letter_paper, True, "US Letter"),
                                         (self.letter_paper, False, "US Letter")):
            with self.subTest(paper=stock, cut_guides=cut_guides):
                sheet = self.render(f"{stock}-{cut_guides}", self.cards[:1], paper=paper, cut_guides=cut_guides,
                                    double_faced=True, requester=requester, batch=batch, page_label=label,
                                    generated_date="2026-11-20")
                with PdfReader(sheet) as reader:
                    for page, phase in zip(reader.pages, ("FRONT", "BACK")):
                        if stock == "A4":
                            self.check_media_and_labels(page)
                        else:
                            self.check_letter_margin_labels(page, cut_guides=cut_guides)
                        text = page.extract_text()
                        self.assertIn(f"{stock} | Generated 2026-11-20", text)
                        self.assertIn(f"Prepared by: {requester}", text)
                        self.assertIn(f"Batch: {batch}", text)
                        self.assertIn(f"{label} | {phase}", text)

    def test_exact_a4_and_fixed_full_and_partial_page_geometry(self):
        fronts = [{key: value for key, value in card.items() if not key.startswith("back")} for card in self.cards]
        full = self.render("full", fronts)
        partial = self.render("partial", fronts[:4])
        output = self.directory / "fronts.pdf"
        merge({"inputs": [str(full), str(partial)], "output": str(output), "pageCount": 2, **self.paper})
        with PdfReader(output) as reader:
            for index, page in enumerate(reader.pages):
                self.check_media_and_ticks(page)
                positions = [(x, y, self.cell_width, self.cell_height) for y in self.cell_bottoms for x in self.cell_lefts]
                occupied = 9 if index == 0 else 4
                self.assertEqual(self.mm_operators(page, b"re"), positions[:occupied])
                self.assertEqual(sum(operator == b"W" for _, operator in page.get_contents().operations), occupied)
                transforms = self.mm_operators(page, b"cm")
                # Fixture pixels are 0.2 mm wide. Mirror 1.6 mm, center the original trim, and clip at 1.5 mm.
                self.assertEqual(transforms, [(66.2, 0, 0, 91.2, x - 0.1, y - 0.1) for x, y, _, _ in positions[:occupied]])
                for slot in range(occupied):
                    self.check_image(page, slot, self.front_colors[slot])

    def test_merge_keeps_order_and_exact_stream_bytes_without_publishing_an_invalid_output(self):
        mixed = self.render("ordered", self.cards[:2], double_faced=True)
        ordinary = self.render("another", [{key: value for key, value in self.cards[-1].items() if not key.startswith("back")}])
        output = self.directory / "packets.pdf"
        request = {"inputs": [str(mixed), str(ordinary)], "output": str(output), "pageCount": 3, **self.paper}
        merge(request)
        with PdfReader(mixed) as first, PdfReader(ordinary) as second, PdfReader(output) as merged:
            self.assertEqual(merged.metadata.title, "CLC A4 3x3 - Dahle 550 + 63x88 R3 Punch")
            for source, target in zip([*first.pages, *second.pages], merged.pages):
                self.assertEqual(source.extract_text(), target.extract_text())
                for name, image in source["/Resources"]["/XObject"].items():
                    target_image = target["/Resources"]["/XObject"][name]
                    self.assertEqual(image.get_object()["/Filter"], target_image["/Filter"])
                    self.assertEqual(image.get_object()._data, target_image._data)
        original = output.read_bytes()
        with self.assertRaisesRegex(ValueError, "Expected 2 pages, got 3"):
            merge({**request, "pageCount": 2})
        self.assertEqual(output.read_bytes(), original)
        self.assertEqual(list(self.directory.glob(".merge-*")), [])

    def test_reverse_order_stack_prints_numbered_fronts_first_and_matching_backs_in_pickup_order(self):
        for paper in (self.paper, self.letter_paper):
            with self.subTest(paper=paper):
                stem = paper["paperSize"]
                packets = []
                for index in range(3):
                    # The last backed sheet has a single-sided filler beside the DFC.
                    cards = self.cards[index:index + 1]
                    if index == 2:
                        cards = [{"id": "single", "frontPath": self.cards[8]["frontPath"]}, *cards]
                    packets.append(self.render(f"{stem}-pkt-{index}", cards, paper=paper, double_faced=True,
                                               mixed=True, cut_guides=True, page_label=f"test DFC {index + 1}/3"))
                singles = [self.render(f"{stem}-single-{i}", [{"id": str(i), "frontPath": self.cards[i]["frontPath"]}],
                                       paper=paper, page_label=f"ordinary {i + 1}/2") for i in range(2)]
                ordinary = self.directory / f"{stem}-ordinary.pdf"
                merge({**paper, "inputs": singles, "output": ordinary, "pageCount": 2})
                sources = [*packets, ordinary]
                before = [hashlib.sha256(filename.read_bytes()).digest() for filename in sources]
                for side in ("fronts", "backs"):
                    fronts = side == "fronts"
                    output = self.directory / f"{stem}-{side}.pdf"
                    expected = [(packet, 0 if fronts else 1) for packet in packets]
                    if fronts:
                        expected.extend((ordinary, i) for i in range(2))
                    stack({**paper, "inputs": packets, **({"ordinary": ordinary} if fronts else {}),
                           "output": output, "side": side, "byteLimit": 32 * 1024 * 1024, "pageCount": len(expected)})
                    with PdfReader(output) as pdf:
                        self.assertEqual(len(pdf.pages), len(expected))
                        for i, (page, (filename, idx)) in enumerate(zip(reversed(pdf.pages), expected)):
                            text = page.extract_text()
                            with PdfReader(filename) as original:
                                src = original.pages[idx]
                                # A stamped page keeps the entire original content stream prefix,
                                # including each artwork transform, crop, die guide and blank.
                                operations = src.get_contents().operations
                                self.assertEqual(page.get_contents().operations[:len(operations)], operations)
                                images = src["/Resources"]["/XObject"]
                                actual = page["/Resources"]["/XObject"]
                                self.assertEqual(images.keys(), actual.keys())
                                for key, image in images.items():
                                    self.assertEqual(actual[key]._data, image.get_object()._data)
                            if i < 3:
                                self.assertIn(f"{'SAVE FOR BACK' if fronts else 'BACK'} {i + 1}/3", text)
                                self.assertIn(f"test DFC {i + 1}/3", text)
                            else:
                                self.assertIn(f"ordinary {i - 2}/2", text)
                                self.assertNotIn("SAVE FOR BACK", text)
                self.assertEqual([hashlib.sha256(filename.read_bytes()).digest() for filename in sources], before)

    def test_one_sheet_proof_uses_exact_dahle_grid_ticks_and_metric_scale(self):
        name = "household-dahle-a4-punch-v1"
        revision = "0123456789ab/01234567"
        proof({**self.paper, "directory": str(self.directory), "registrationMarks": True,
               "proofRecipe": name, "proofRevision": revision})
        with PdfReader(self.directory / "sheet.pdf", strict=True) as reader:
            self.assertEqual(len(reader.pages), 1)
            page = reader.pages[0]
            self.check_media_and_labels(page, proof_sheet=True)
            self.assertEqual(len(page.images), 9)
            boxes = self.mm_operators(page, b"re")
            self.assertEqual(boxes, [(x, y, self.cell_width, self.cell_height) for y in self.cell_bottoms for x in self.cell_lefts])
            positions = self.mm_operators(page, b"m")
            self.assertEqual(positions[:8], [(x, y) for y in self.row_cuts for x in (4.5, 204.2)])
            scale_start = next(x for x, y in positions if y == 6)
            scale_end = next(x for x, y in self.mm_operators(page, b"l") if y == 6)
            self.assertAlmostEqual(scale_end - scale_start, 50, places=4)
            text = page.extract_text()
            self.assertIn(f"{name} | {revision}", text)
            self.assertIn("Dahle row ticks | FRONT", text)
            self.assertIn("50 mm", text)

    def test_alignment_proof_uses_the_same_full_grid_guides_and_reports_enabled(self):
        proof({**self.paper, "directory": str(self.directory), "registrationMarks": True, "dahleAlignmentMarks": True,
               "proofRecipe": "household-dahle-a4-punch-v1", "proofRevision": "fixture"})
        self.assertIs(json.loads((self.directory / "result.json").read_text())["dahleAlignmentMarks"], True)
        with PdfReader(self.directory / "sheet.pdf", strict=True) as reader:
            self.assertEqual(len(reader.pages), 1)
            page = reader.pages[0]
            self.check_alignment_guides(page, [(6, 72, 138, 204)] * 3, proof_sheet=True)
            self.assertIn("Dahle row ticks + die-cutter alignment marks | FRONT", page.extract_text())

    def test_cut_guide_proof_uses_strip_lines_all_corners_and_distinct_page_label(self):
        proof({**self.paper, "directory": str(self.directory), "registrationMarks": True, "dahleCutGuides": True,
               "proofRecipe": "household-dahle-a4-punch-v1", "proofRevision": "fixture"})
        result = json.loads((self.directory / "result.json").read_text())
        self.assertIs(result["dahleCutGuides"], True)
        self.assertNotIn("dahleAlignmentMarks", result)
        self.assertFalse(result["registrationMarks"])
        cells = [(x, y) for y in self.cell_bottoms for x in self.cell_lefts]
        with PdfReader(self.directory / "sheet.pdf", strict=True) as reader:
            self.assertEqual(len(reader.pages), 1)
            page = reader.pages[0]
            self.check_media_and_labels(page, proof_sheet=True)
            self.check_cut_guides(page, cells, proof_sheet=True)
            self.assertIn("Dahle strip cut lines + R3 corner guides | FRONT", page.extract_text())
            self.assertIn("50 mm", page.extract_text())

    def test_cut_guides_keep_strip_lines_on_both_faces_and_mark_only_occupied_front_corners(self):
        cards = [{key: value for key, value in card.items() if index >= 5 or not key.startswith("back")}
                 for index, card in enumerate(self.cards[:7])]
        options = {"double_faced": True, "mixed": True}
        unchecked = self.render("no-guide-option", cards, **options)
        disabled = self.render("cut-guide-off", cards, **options, cut_guides=False)
        self.assertEqual(unchecked.read_bytes(), disabled.read_bytes())
        marked = self.render("cut-guide-on", cards, **options, cut_guides=True)
        with PdfReader(marked) as reader, PdfReader(unchecked) as baseline:
            first, back = reader.pages
            front_cells = [(x, y) for y in self.cell_bottoms[:2] for x in self.cell_lefts] + [(6, 12)]
            self.check_cut_guides(first, front_cells)
            self.check_cut_guides(back, [])
            for page, original in zip(reader.pages, baseline.pages):
                self.check_media_and_labels(page)
                for operator in (b"re", b"cm"):
                    self.assertEqual(self.mm_operators(page, operator), self.mm_operators(original, operator))
                self.assertEqual([image.data for image in page.images], [image.data for image in original.images])
                self.assertEqual(page.extract_text(), original.extract_text())

    def test_alignment_guides_track_actual_front_and_mirrored_back_occupancy(self):
        cards = [{key: value for key, value in card.items() if index >= 5 or not key.startswith("back")}
                 for index, card in enumerate(self.cards[:7])]
        options = {"double_faced": True, "mixed": True}
        omitted = self.render("mixed-omitted", cards, **options)
        explicit_off = self.render("mixed-off", cards, **options, alignment_marks=False)
        self.assertEqual(omitted.read_bytes(), explicit_off.read_bytes())
        self.assertEqual((omitted.parent / "result.json").read_bytes(), (explicit_off.parent / "result.json").read_bytes())
        marked = self.render("mixed-on", cards, **options, alignment_marks=True)
        with PdfReader(marked) as reader, PdfReader(omitted) as baseline:
            front, back = reader.pages
            self.check_alignment_guides(front, [(6, 72, 138, 204)] * 2 + [(6, 72)])
            self.check_alignment_guides(back, [(), (6, 72), (138, 204)])
            for page, original in zip(reader.pages, baseline.pages):
                self.check_media_and_ticks(page, alignment_marks=True)
                self.check_media_and_ticks(original)
                for operator in (b"re", b"cm"):
                    self.assertEqual(self.mm_operators(page, operator), self.mm_operators(original, operator))
                self.assertEqual([image.data for image in page.images], [image.data for image in original.images])
                self.assertEqual(page.extract_text(), original.extract_text())

    def test_rejects_nonboolean_or_cross_preset_alignment_marks(self):
        for request in ({**self.paper, "dahleAlignmentMarks": "true"}, {"paperSize": "letter", "dahleAlignmentMarks": True}):
            with self.subTest(request=request), self.assertRaisesRegex(ValueError, "Dahle-only"):
                chunk({"directory": str(self.directory), **request})

    def test_rejects_bad_cut_guide_and_combined_settings(self):
        requests = (({**self.paper, "dahleCutGuides": 1}, "Dahle-only"),
                    ({"paperSize": "letter", "dahleCutGuides": True}, "Dahle-only"),
                    ({**self.paper, "dahleCutGuides": True, "dahleAlignmentMarks": True}, "Choose either"))
        for request, error in requests:
            with self.subTest(request=request), self.assertRaisesRegex(ValueError, error):
                chunk({"directory": str(self.directory), **request})

    def test_mirrors_columns_for_upright_long_edge_backs_and_keeps_single_placement(self):
        cards = [dict(card) for card in self.cards[:5]]
        cards[0].pop("backPath")
        filename = self.render("mixed", cards, double_faced=True, mixed=True)
        with PdfReader(filename) as reader:
            first, back = reader.pages
            for page in reader.pages:
                self.check_media_and_ticks(page)
            self.assertIn("Prepared by: Fixture", first.extract_text())
            self.assertNotIn("REFEED FOR BACK", first.extract_text())
            self.assertNotIn("REFEED FOR BACK", back.extract_text())
            self.assertEqual(self.mm_operators(back, b"re"), [(72, 194, 66, 91), (6, 194, 66, 91),
                                                             (138, 103, 66, 91), (72, 103, 66, 91)])
            self.assertEqual(len(back.images), 4)
            for slot in range(1, 5):
                self.check_image(back, slot, self.back_colors[slot])

    def test_letter_full_and_partial_duplex_keep_upright_exact_trim_and_mirrored_backs(self):
        requester, batch, label = "R" * 48, "B" * 96, "S" * 96
        full = self.render("letter-full", self.cards, cut_guides=True, double_faced=True, paper=self.letter_paper,
                           requester=requester, batch=batch, page_label=label)
        partial = self.render("letter-partial", self.cards[:4], cut_guides=True, double_faced=True, paper=self.letter_paper)
        output = self.directory / "letter.pdf"
        merge({"inputs": [str(full), str(partial)], "output": str(output), "pageCount": 4, **self.letter_paper})
        with PdfReader(output, strict=True) as reader:
            self.assertEqual(reader.metadata.title, "CLC US Letter 3x3 - Dahle 550 + 63x88 R3 Punch")
            for index, (page, occupied) in enumerate(zip(reader.pages, (9, 9, 4, 4))):
                is_back = index % 2 == 1
                self.check_letter_margin_labels(page, cut_guides=True)
                self.assertIn(f"| {'BACK' if is_back else 'FRONT'}", page.extract_text())
                self.assertNotIn("REFEED FOR BACK", page.extract_text())
                if occupied == 9:
                    self.assertIn(f"Prepared by: {requester}", page.extract_text())
                    self.assertIn(f"Batch: {batch}", page.extract_text())
                    self.assertIn(label, page.extract_text())
                front = self.letter_cells[:occupied]
                self.check_cut_guides(page, [] if is_back else front, letter=True)
                cells = [(215.9 - self.cell_width - x, y) for x, y in front] if is_back else front
                self.assertEqual(self.mm_operators(page, b"re"), [(round(x, 4), y, 66, 91) for x, y in cells])
                self.assertEqual(self.mm_operators(page, b"cm"),
                                 [(66.2, 0, 0, 91.2, round(x - 0.1, 4), round(y - 0.1, 4)) for x, y in cells])
                self.assertEqual(len(page.images), occupied)
                for slot in range(occupied):
                    self.check_image(page, slot, (self.back_colors if is_back else self.front_colors)[slot])

    def test_letter_proofs_have_exact_cut_references_and_a_vertical_metric_scale(self):
        for guided in (False, True):
            with self.subTest(guided=guided):
                folder = self.directory / str(guided)
                folder.mkdir()
                name = "household-dahle-letter-punch-v1"
                proof({**self.letter_paper, "directory": str(folder), "registrationMarks": True, "dahleCutGuides": guided,
                       "proofRecipe": name, "proofRevision": "fixture"})
                result = json.loads((folder / "result.json").read_text())
                self.assertEqual(result.get("dahleCutGuides", False), guided)
                self.assertFalse(result["registrationMarks"])
                with PdfReader(folder / "sheet.pdf", strict=True) as reader:
                    self.assertEqual(len(reader.pages), 1)
                    page = reader.pages[0]
                    self.check_letter_margin_labels(page, proof_sheet=True, cut_guides=guided)
                    mark_label = "Dahle strip cut lines + R3 corner guides" if guided else "Dahle row ticks"
                    self.assertIn(f"{mark_label} | FRONT", page.extract_text())
                    self.assertIn(f"{name} | fixture", page.extract_text())
                    self.assertIn("50 mm", page.extract_text())
                    self.assertEqual(self.mm_operators(page, b"re"), [(x, y, 66, 91) for x, y in self.letter_cells])
                    self.assertEqual(len(page.images), 9)
                    starts, ends = (self.mm_operators(page, operator) for operator in (b"m", b"l"))
                    self.assertEqual(starts[-3], (210.75, 114.7))
                    self.assertEqual(ends[-3], (210.75, 164.7))
                    if not guided:
                        self.assertEqual(starts[:-3], [(x, y) for y in self.letter_row_cuts for x in (8.95, 205.65)] * 2)
                        self.assertEqual(ends[:-3], [(x, y) for y in self.letter_row_cuts for x in (10.25, 206.95)] * 2)
                        self.assertEqual(self.mm_operators(page, b"w")[:2], [(0.36,), (0.17,)])
                        self.assertEqual([tuple(values) for values, op in page.get_contents().operations if op == b"G"][:2],
                                         [(1,), (0,)])
                        self.assertGreater(self.letter_row_cuts[-1] - 0.36 / 2, 3)
                        self.assertLess(self.letter_row_cuts[0] + 0.36 / 2, 276.4)
                        continue
                    self.check_cut_guides(page, self.letter_cells, proof_sheet=True, letter=True)
                    widths = self.mm_operators(page, b"w")
                    half_outer_width = widths[0][0] / 2
                    self.assertAlmostEqual(starts[0][1] + half_outer_width, self.letter_row_cuts[0])
                    self.assertAlmostEqual(starts[3][1] - half_outer_width, self.letter_row_cuts[-1])
                    self.assertGreater(starts[3][1] - half_outer_width, 3)
                    self.assertLess(starts[0][1] + half_outer_width, 276.4)

    def test_dahle_letter_and_a4_reject_mismatched_paper_sizes(self):
        for paper_size, preset in (("a4", DAHLE_LETTER_PUNCH), ("letter", DAHLE_A4_PUNCH)):
            with self.subTest(paper_size=paper_size), self.assertRaisesRegex(ValueError, "Unsupported paper size"):
                chunk({"directory": str(self.directory), "paperSize": paper_size, "printPreset": preset})

    def test_prints_the_complete_meld_result_with_centered_proportional_art(self):
        # Scryfall's Brisela (INR) and Urza (BRO) use different scan proportions.
        for width, height in [(745, 1040), (1040, 1490)]:
            with self.subTest(size=(width, height)):
                path = self.directory / "result.png"
                artwork = Image.new("RGB", (width, height), "navy")
                draw = ImageDraw.Draw(artwork)
                draw.rectangle((0, 0, width - 1, 10), fill="white")
                draw.rectangle((0, height - 11, width - 1, height - 1), fill="yellow")
                draw.rectangle((width - 10, 35, width - 1, height - 36), fill="lime")
                draw.rectangle((7, 95, 17, height - 96), fill="red")
                artwork.save(path)
                source = path.read_bytes()
                digest = hashlib.sha256(source).hexdigest()
                face, meta, (w_mm, h_mm) = dahle_face(path, "scryfall", 0, meld_result=True)
                self.assertEqual(meta["sha256"], digest)
                self.assertAlmostEqual(w_mm, 63, delta=0.1)
                self.assertAlmostEqual(h_mm, 88, delta=0.1)
                self.assertEqual(image_copy(path, self.directory / "staged", meld_result=True)["sha256"], digest)
                with Image.open(self.directory / "staged.png") as staged:
                    # Model the upstream Silhouette worker's 1 mm crop before scaling.
                    cut_x, cut_y = math.floor(staged.width / 63), math.floor(staged.height / 88)
                    upstream_trim = staged.crop((cut_x, cut_y, staged.width - cut_x, staged.height - cut_y))
                for trimmed in [Image.open(BytesIO(face._data)), upstream_trim]:
                    left = (trimmed.width - width) // 2
                    self.assertLessEqual(abs(trimmed.height - height), 2)
                    self.assertLessEqual(abs(trimmed.width / trimmed.height - 63 / 88), 0.002)
                    samples = [((trimmed.width // 2, 3), (255, 255, 255)),
                               ((trimmed.width // 2, trimmed.height - 4), (255, 255, 0)),
                               ((left + 12, trimmed.height // 2), (255, 0, 0)),
                               ((trimmed.width - 2, trimmed.height // 2), (0, 255, 0))]
                    for point, expected in samples:
                        self.assertLess(max(abs(a-b) for a, b in zip(trimmed.getpixel(point), expected)), 8)
                self.assertEqual(path.read_bytes(), source)
                image_copy(path, self.directory / "legacy")  # Frozen half-backs keep the previous framing.
                self.assertEqual((self.directory / "legacy.png").read_bytes(), source)
        with self.assertRaisesRegex(ValueError, "no recognized"):
            dahle_face(path, "scryfall", 0)

    def test_uses_mpc_source_bleed_independently_of_the_output_clip(self):
        path = self.directory / "mpc.png"
        artwork = Image.new("RGB", (1387, 1887), "magenta")
        ImageDraw.Draw(artwork).rectangle((64, 64, 1323, 1823), fill="navy")
        artwork.save(path)
        for output_bleed in (0, 1, 1.5, 2):
            _, metadata, (width, height) = dahle_face(path, "saved-mpc", output_bleed)
            self.assertEqual(metadata["sourceBleedMm"], 3.175)
            self.assertAlmostEqual(width, 69.35)
            self.assertAlmostEqual(height, 94.35)
        cards = [{"id": "mpc", "frontPath": str(path), "frontSource": "saved-mpc"}]
        with PdfReader(self.render("mpc", cards)) as reader:
            page = reader.pages[0]
            self.assertEqual(self.mm_operators(page, b"re"), [(6, 194, 66, 91)])
            self.assertEqual(self.mm_operators(page, b"cm"), [(69.35, 0, 0, 94.35, 4.325, 192.325)])
            width, _, _, height, x, y = self.mm_operators(page, b"cm")[0]
            self.assertAlmostEqual(width - 2 * 3.175, 63)
            self.assertAlmostEqual(height - 2 * 3.175, 88)
            self.assertAlmostEqual(x + 3.175, 7.5)
            self.assertAlmostEqual(y + 3.175, 195.5)
        Image.new("RGB", (300, 400), "red").save(path)
        with self.assertRaisesRegex(ValueError, "no recognized 63 × 88 mm trim geometry"):
            dahle_face(path, "saved-mpc", 1)

    def test_extends_trim_only_art_including_transparent_rounded_corners(self):
        path = self.directory / "scryfall.png"
        artwork = Image.new("RGBA", (315, 440), (0, 0, 0, 0))
        ImageDraw.Draw(artwork).rounded_rectangle((0, 0, 314, 439), radius=25, fill="navy")
        artwork.save(path)
        for output_bleed, expected in ((0, (63, 88)), (1, (65, 90)), (1.5, (66.2, 91.2)), (2, (67, 92))):
            _, metadata, dimensions = dahle_face(path, "scryfall", output_bleed)
            self.assertEqual(metadata["sourceBleedMm"], 0)
            self.assertEqual(dimensions, expected)
        cards = [{"id": "rounded", "frontPath": str(path), "frontSource": "scryfall"}]
        with PdfReader(self.render("rounded", cards)) as reader:
            image = reader.pages[0].images[0].image
            self.assertTrue(all(abs(channel - goal) <= 3 for channel, goal in zip(image.getpixel((0, 0)), (0, 0, 128))))

    def test_edge_reflection_preserves_small_source_without_repeating_the_outer_pixel(self):
        source = Image.new("RGB", (5, 7), (210, 210, 210))
        ImageDraw.Draw(source).rectangle((0, 0, 4, 6), outline=(20, 20, 20))
        result = mirror_artwork_edges(source, 1)
        self.assertEqual(result.size, (7, 9))
        self.assertEqual(result.crop((1, 1, 6, 8)).tobytes(), source.tobytes())
        for point in ((0, 4), (6, 4), (3, 0), (3, 8), (0, 0), (6, 8)):
            self.assertEqual(result.getpixel(point), (210, 210, 210))

    def test_plain_dahle_pdfs_extend_past_an_opaque_fringe_but_keep_full_dark_borders(self):
        width, height, pad = 315, 440, 8
        for actual_paper in (self.paper, self.letter_paper):
            for border in (1, 20):
                with self.subTest(paper=actual_paper["paperSize"], border=border):
                    path = self.directory / f"opaque-edge-{border}.png"
                    artwork = Image.new("RGBA", (width, height), (210, 210, 210, 255))
                    ImageDraw.Draw(artwork).rectangle((0, 0, width - 1, height - 1), outline=(20, 20, 20, 255), width=border)
                    artwork.save(path)
                    cards = [{"id": "opaque-edge", "frontPath": str(path), "frontSource": "scryfall"}]
                    with PdfReader(self.render(f"{actual_paper['paperSize']}-{border}", cards, paper=actual_paper)) as reader:
                        page = reader.pages[0]
                        self.assertEqual(self.mm_operators(page, b"c"), [])
                        image = page.images[0].image
                        self.assertEqual(image.size, (width + 2 * pad, height + 2 * pad))
                        x, y = width // 2 + pad, height // 2 + pad
                        trim_edge = ((pad, y), (width + pad - 1, y), (x, pad), (x, height + pad - 1))
                        bleed_edge = ((pad - 1, y), (width + pad, y), (x, pad - 1), (x, height + pad))
                        for point in trim_edge:
                            self.assertAlmostEqual(image.getpixel(point)[0], 20, delta=3)
                        for point in bleed_edge:
                            self.assertAlmostEqual(image.getpixel(point)[0], 210 if border == 1 else 20, delta=3)

    def test_scan_fringe_repairs_only_opaque_outer_pixels_that_track_the_adjacent_art(self):
        width, height = 40, 60
        clean = Image.new("RGB", (width, height))
        clean.putdata([(70 + x + y,) * 3 for y in range(height) for x in range(width)])
        fringe = clean.copy()
        for y in range(height):
            for x, inward in ((0, 1), (width - 1, width - 2)):
                fringe.putpixel((x, y), tuple(value // 2 for value in clean.getpixel((inward, y))))
        for x in range(width):
            for y, inward in ((0, 1), (height - 1, height - 2)):
                fringe.putpixel((x, y), tuple(value // 2 for value in clean.getpixel((x, inward))))

        opacity = Image.new("L", clean.size, 255)
        opacity.putpixel((0, 7), 120)
        opacity.putpixel((1, 11), 120)
        expected = clean.copy()
        for y in range(1, height - 1):
            for x, inward in ((0, 1), (width - 1, width - 2)):
                expected.putpixel((x, y), clean.getpixel((inward, y)))
        for x in range(1, width - 1):
            for y, inward in ((0, 1), (height - 1, height - 2)):
                expected.putpixel((x, y), clean.getpixel((x, inward)))
        for point in ((0, 0), (0, height - 1), (width - 1, 0), (width - 1, height - 1), (0, 7), (0, 11)):
            expected.putpixel(point, fringe.getpixel(point))
        repair_scan_fringe(fringe, opacity)
        self.assertEqual(fringe.tobytes(), expected.tobytes())

        for border in (1, 4):
            with self.subTest(intentional_frame_width=border):
                framed = clean.copy()
                ImageDraw.Draw(framed).rectangle((0, 0, width - 1, height - 1), outline=(50, 50, 50), width=border)
                original = framed.tobytes()
                repair_scan_fringe(framed, None)
                self.assertEqual(framed.tobytes(), original)

    def test_scan_fringe_repair_is_limited_to_scryfall_artwork_requiring_synthetic_bleed(self):
        def bordered_source(name, size):
            width, height = size
            image = Image.new("RGB", size, (100, 100, 100))
            draw = ImageDraw.Draw(image)
            draw.rectangle((0, height // 2, width - 1, height - 1), fill=(190, 190, 190))
            draw.line((0, 0, 0, height // 2 - 1), fill=(50, 50, 50))
            draw.line((0, height // 2, 0, height - 1), fill=(95, 95, 95))
            path = self.directory / name
            image.save(path)
            return path

        trim = bordered_source("trim.png", (630, 880))
        small = bordered_source("small.png", (315, 440))
        native = bordered_source("native.png", (694, 944))
        for path, source, output_bleed, pad, sample in (
                (trim, "scryfall", 0, 0, 50),
                (trim, "scryfall", 1.5, 15, 100),
                (small, "scryfall", 1.5, 8, 50),
                (trim, "saved-mpc", 1.5, 15, 50),
                (native, "saved-mpc", 1.5, 0, 50),
                (native, "saved-mpc", 3.2, 1, 50)):
            with self.subTest(source=source, output_bleed=output_bleed):
                face, _, _ = dahle_face(path, source, output_bleed)
                with Image.open(BytesIO(face._data)) as image:
                    self.assertAlmostEqual(image.getpixel((pad, 100 + pad))[0], sample, delta=3)


class PageIdentificationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.pdf = Path(self.directory.name) / "sheet.pdf"
        writer = PdfWriter()
        image = DecodedStreamObject()
        image.set_data(b"\x11\x22\x33")
        image.update({NameObject("/Type"): NameObject("/XObject"), NameObject("/Subtype"): NameObject("/Image"),
                      NameObject("/Width"): NumberObject(1), NameObject("/Height"): NumberObject(1),
                      NameObject("/ColorSpace"): NameObject("/DeviceRGB"), NameObject("/BitsPerComponent"): NumberObject(8)})
        image_ref = writer._add_object(image)
        for _ in range(2):
            page = writer.add_blank_page(width=792, height=612)
            page[NameObject("/Resources")] = DictionaryObject({NameObject("/XObject"): DictionaryObject({NameObject("/Artwork"): image_ref})})
            content = DecodedStreamObject()
            content.set_data(b"q 10 0 0 10 100 100 cm /Artwork Do Q\n")
            page[NameObject("/Contents")] = writer._add_object(content)
        with self.pdf.open("wb") as stream:
            writer.write(stream)
        self.identity = {"version": 1, "requesterName": "Denny", "batchName": "Jin Sakai"}
        self.labels = [{"page": 1, "phase": "fronts", "label": "CLC 1234abcd DFC 1/2"},
                       {"page": 2, "phase": "backs", "label": "CLC 1234abcd DFC 1/2"}]

    def test_tags_both_faces_without_changing_geometry_or_artwork(self):
        before = PdfReader(self.pdf)
        original = [page["/Resources"]["/XObject"]["/Artwork"].get_data() for page in before.pages]
        identify_pages(self.pdf, self.identity, self.labels)
        after = PdfReader(self.pdf)
        for index, page in enumerate(after.pages):
            self.assertEqual(list(page.mediabox), [0, 0, 792, 612])
            self.assertEqual(page.rotation, 0)
            image = page["/Resources"]["/XObject"]["/Artwork"]
            self.assertEqual(image["/ColorSpace"], "/DeviceRGB")
            self.assertEqual(hashlib.sha256(image.get_data()).hexdigest(), hashlib.sha256(original[index]).hexdigest())
            self.assertIn("Queued by: Denny", page.extract_text())
            self.assertIn("Batch: Jin Sakai", page.extract_text())
            self.assertIn(f"CLC 1234abcd DFC 1/2 | {'FRONT' if index == 0 else 'BACK'}", page.extract_text())

    def test_hostile_pdf_text_is_literal_and_maximum_names_fit_the_margin(self):
        self.identity.update(requesterName="(person) \\ <test>", batchName="W" * 96, generatedDate="2026-11-20")
        self.labels[0]["label"] = "F" * 96
        identify_pages(self.pdf, self.identity, self.labels)
        reader = PdfReader(self.pdf)
        self.assertIn("Queued by: (person) \\ <test>", reader.pages[0].extract_text())
        for page in reader.pages:
            self.assertIn("US Letter | Generated 2026-11-20", page.extract_text())
            runs = []
            page.extract_text(visitor_text=lambda text, cm, tm, font, size: runs.append((text, tm, size)))
            for text, tm, size in runs:
                if not text.strip():
                    continue
                self.assertLessEqual(size, 7)
                self.assertEqual(tm[4], 66)
                self.assertIn(tm[5], (571, 578))
                self.assertLessEqual(tm[4] + len(text.rstrip("\n")) * size * 0.6, 726)

    def test_invalid_generation_dates_are_rejected_before_changing_the_sheet(self):
        original = self.pdf.read_bytes()
        for invalid in (None, "2026-02-30", "20261120", "2026-11-20 (test)"):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "date must be YYYY-MM-DD"):
                identify_pages(self.pdf, {**self.identity, "generatedDate": invalid}, self.labels)
        self.assertEqual(self.pdf.read_bytes(), original)

    def test_a4_labels_fit_each_side_and_paper_sizes_cannot_be_mixed(self):
        writer = PdfWriter(clone_from=self.pdf)
        for page in writer.pages:
            page.mediabox = RectangleObject([0, 0, 841.68, 595.2])
            image = page["/Resources"]["/XObject"]["/Artwork"]
            image[NameObject("/Width")] = NumberObject(7014)
            image[NameObject("/Height")] = NumberObject(4960)
        with self.pdf.open("wb") as stream:
            writer.write(stream)
        identify_pages(self.pdf, {**self.identity, "generatedDate": "2026-11-20"}, self.labels, "a4")
        validate_pdf(self.pdf, 2, "a4")
        with self.assertRaisesRegex(ValueError, "landscape Letter"):
            validate_pdf(self.pdf, 2, "letter")
        reader = PdfReader(self.pdf)
        for index, page in enumerate(reader.pages):
            runs = []
            page.extract_text(visitor_text=lambda text, cm, tm, font, size: runs.append((text, tm)) if text.strip() else None)
            self.assertEqual([round(tm[5], 2) for _, tm in runs], [561.2, 554.2])
            self.assertIn(["FRONT", "BACK"][index], runs[-1][0])
            self.assertIn("A4 | Generated 2026-11-20", runs[-1][0])

    def test_crowned_portrait_restores_geometry_without_reencoding_and_keeps_margin_labels(self):
        writer = PdfWriter(clone_from=self.pdf)
        for page in writer.pages:
            page.mediabox = RectangleObject([0, 0, 841.68, 595.2])
            image = page["/Resources"]["/XObject"]["/Artwork"]
            image[NameObject("/Width")] = NumberObject(7014)
            image[NameObject("/Height")] = NumberObject(4960)
        with self.pdf.open("wb") as stream:
            writer.write(stream)
        validate_pdf(self.pdf, 2, "crowned-a4", upstream=True)
        self.identity.update(batchName="W" * 96, generatedDate="2026-11-20")
        self.labels[0]["label"] = "X" * 96
        identify_pages(self.pdf, self.identity, self.labels, "crowned-a4", refeed_front=True)
        validate_pdf(self.pdf, 2, "crowned-a4")
        with self.assertRaisesRegex(ValueError, "landscape A4"):
            validate_pdf(self.pdf, 2, "a4")
        reader = PdfReader(self.pdf)
        for index, page in enumerate(reader.pages):
            self.assertEqual(page["/Resources"]["/XObject"]["/Artwork"].get_data(), b"\x11\x22\x33")
            transforms = [operands for operands, operator in page.get_contents().operations if operator == b"cm"]
            self.assertEqual([round(float(value), 2) for value in transforms[0]], [0, -1, 1, 0, 0, 841.68])
            runs = []
            page.extract_text(visitor_text=lambda text, cm, tm, font, size: runs.append((text, tm, size)) if text.strip() else None)
            self.assertEqual([round(tm[5], 2) for _, tm, _ in runs], [823.68, 814.68, 805.68])
            self.assertIn("A4 | Generated 2026-11-20", runs[0][0])
            self.assertIn(["FRONT", "BACK"][index], runs[-1][0])
            for text, tm, size in runs:
                self.assertLess(tm[4] + len(text.rstrip("\n")) * size * 0.6, 595.2 - 66)
            self.assertEqual("REFEED FOR BACK" in runs[-1][0], index == 0)

    def test_crowned_landscape_retains_the_standard_a4_box_and_upright_art(self):
        writer = PdfWriter(clone_from=self.pdf)
        for page in writer.pages:
            page.mediabox = RectangleObject([0, 0, 841.68, 595.2])
            image = page["/Resources"]["/XObject"]["/Artwork"]
            image[NameObject("/Width")] = NumberObject(7014)
            image[NameObject("/Height")] = NumberObject(4960)
        with self.pdf.open("wb") as stream:
            writer.write(stream)
        validate_pdf(self.pdf, 2, CROWNED_LANDSCAPE, upstream=True)
        self.identity["batchName"] = "W" * 96
        identify_pages(self.pdf, self.identity, self.labels, CROWNED_LANDSCAPE, refeed_front=True)
        validate_pdf(self.pdf, 2, CROWNED_LANDSCAPE)
        reader = PdfReader(self.pdf)
        for index, page in enumerate(reader.pages):
            self.assertEqual(list(page.mediabox), [0, 0, 841.68, 595.2])
            self.assertEqual(page.rotation, 0)
            self.assertEqual(page["/Resources"]["/XObject"]["/Artwork"].get_data(), b"\x11\x22\x33")
            transforms = [values for values, operator in page.get_contents().operations if operator == b"cm"]
            self.assertEqual(transforms, [[10, 0, 0, 10, 100, 100]])
            text = page.extract_text()
            self.assertEqual("REFEED FOR BACK" in text, index == 0)

    def test_rejects_unsafe_or_unbounded_identification_before_replacing_source(self):
        original = self.pdf.read_bytes()
        for identity in ({**self.identity, "requesterName": "name\nnext"}, {**self.identity, "batchName": "🐉"},
                         {**self.identity, "batchName": "x" * 97}, {**self.identity, "version": 2}):
            with self.assertRaises(ValueError):
                identify_pages(self.pdf, identity, self.labels)
            self.assertEqual(self.pdf.read_bytes(), original)

    def test_rejects_missing_or_misnumbered_side_labels(self):
        for labels in (self.labels[:1], [{**self.labels[0], "page": 2}, self.labels[1]],
                       [self.labels[0], {**self.labels[1], "phase": "other"}]):
            with self.assertRaises(ValueError):
                identify_pages(self.pdf, self.identity, labels)

    def test_does_not_tag_an_already_identified_artifact_again(self):
        identify_pages(self.pdf, self.identity, self.labels)
        original = self.pdf.read_bytes()
        with self.assertRaises(ValueError):
            identify_pages(self.pdf, self.identity, self.labels)
        self.assertEqual(self.pdf.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
