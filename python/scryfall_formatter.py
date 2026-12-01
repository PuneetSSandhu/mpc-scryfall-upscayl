import argparse
import enum
import scrython
import imageio.v3 as imageio
import os
import numpy as np
from pathlib import Path
import glob
from PIL import Image
from debug_config import DEBUG

BLEED_MODE = "mirror"
# Scryfall's 745x1040 image is already about 300 DPI at card size; 2x is about 600 DPI.
LANCZOS_SCALE = 2

# TODO: currently inconsistant file checking
STAMP_REMOVAL_ENABLE = False

# Directory used for caching upscaled images to avoid re-upscaling when we just want to re-format
CACHE_DIR = "imgcache"
# Directory used for storing formatted images
FORMATTED_DIR = "formatted"
# Directory used to store upscaled emages
UPSCAYLD = "upscayld"
# ! DO NOT TOUCH. Redacting the copyright ultimately depend on these numbers
# See PNG output size at https://scryfall.com/docs/api/images
SCRYFALL_BASE_SIZE = (745, 1040)

STAMP_COLOR = [98, 99, 98]

border_factor = 3 / 4  # adjust this if the borders are overlapping with any frames

# Coordinate multiplier for redaction bounds and bleed padding.
UPSCALE_FACTOR = 1

class CardFrame(enum.Enum):
    MODERN = 1
    RETRO = 0

    @classmethod
    def from_card(cls, card):
        card_frame = card["frame"]
        if card_frame == "2015":
            return CardFrame.MODERN
        else:
            return CardFrame.RETRO


class CardType(enum.Enum):
    CREATURE = 1
    PLANESWALKER = 2
    RETRO = 3
    OTHER = 4

    @classmethod
    def from_card(cls, card):
        if "power" and "toughness" in card:
            return CardType.CREATURE
        elif "loyalty" in card:
            return CardType.PLANESWALKER
        elif "retro" in card:
            return CardType.RETRO
        else:
            return CardType.OTHER


class RedactBoxType(enum.Enum):
    MODERN_COPYRIGHT_DEFAULT = (430, 700, 970, 1040)
    MODERN_COPYRIGHT_CREATURE = (430, 700, 990, 1040)
    MODERN_COPYRIGHT_CREATURE_EXTRA_UNIVERSES_BEYOND = (430, 575, 970, 1040)
    MODERN_COPYRIGHT_PLANESWALKER = (430, 700, 990, 1040)

    def redactBox(self) -> tuple:
        return tuple([i * UPSCALE_FACTOR for i in self.value])


def search_and_process_card(query):
    query = query.strip()

    # If advanced search syntax is used
    if ":" in query or "=" in query:
        results = scrython.cards.Search(q=query).data

        if not results:
            print(f"No results found for: {query}")
            return

        card = results[0]

    # Otherwise do a name lookup
    else:
        card = scrython.cards.Named(exact=query)

    card = card.to_dict()

    if "card_faces" in card and card["layout"] != "split":
        for face_number, face_card in enumerate(card["card_faces"]):
            process_card(
                card=card,
                frame=CardFrame.from_card(card),
                type=CardType.from_card(face_card),
                image_uris=face_card["image_uris"],
                face_number=face_number,
            )
    else:
        process_card(
            card=card,
            frame=CardFrame.from_card(card),
            type=CardType.from_card(card),
            image_uris=card["image_uris"],
            face_number=None,
        )


def draw_corner_triangle(im, size=48, color=(0, 0, 0)):
    h, w, _ = im.shape
    size = min(size, h, w)

    y, x = np.ogrid[:size, :size]
    mask = (x + y) < size

    # Top-left
    im[:size, :size][mask] = color

    # Top-right
    im[:size, -size:][mask[:, ::-1]] = color

    # Bottom-left
    im[-size:, :size][mask[::-1, :]] = color

    # Bottom-right
    im[-size:, -size:][mask[::-1, ::-1]] = color

    return im


def extend_transparent_corners(im):
    rgb = im[:, :, :3].astype(np.float32)
    alpha = np.clip(im[:, :, 3].astype(np.float32) / 255, 0, 1)
    height, width = alpha.shape

    if not np.any(alpha > 0):
        raise ValueError("Cannot extend corners of an image with no visible pixels")

    visible_rows = np.flatnonzero(np.any(alpha > 0, axis=1))
    bottom_edge_y = int(visible_rows[-1])
    bottom_edge_columns = np.flatnonzero(alpha[bottom_edge_y] > 0)
    bottom_edge_color = np.median(
        rgb[bottom_edge_y, bottom_edge_columns], axis=0
    )

    extended = rgb.copy()
    for top, left in ((True, True), (True, False), (False, True), (False, False)):
        edge_y = 0 if top else height - 1
        edge_x = 0 if left else width - 1
        visible_on_row = np.flatnonzero(alpha[edge_y] > 0)
        visible_on_column = np.flatnonzero(alpha[:, edge_x] > 0)
        if not visible_on_row.size or not visible_on_column.size:
            continue

        x_gap = (
            int(visible_on_row[0])
            if left
            else width - 1 - int(visible_on_row[-1])
        )
        y_gap = (
            int(visible_on_column[0])
            if top
            else height - 1 - int(visible_on_column[-1])
        )
        if x_gap == 0 and y_gap == 0:
            continue

        # Keep the samples just inside the rounded edge, before the title frame.
        offset_x = min(x_gap, width // 2)
        offset_y = min(y_gap, height // 2)
        if offset_x == 0 or offset_y == 0:
            continue

        destination_y = (
            slice(0, offset_y) if top else slice(height - offset_y, height)
        )
        destination_x = (
            slice(0, offset_x) if left else slice(width - offset_x, width)
        )
        if not top:
            extended[destination_y, destination_x] = bottom_edge_color
            continue

        source_start_y = max(offset_y - 12, 0)
        source_start_x = max(offset_x - 12, 0)
        source_y = (
            slice(source_start_y, source_start_y + offset_y)
            if top
            else slice(
                height - source_start_y - offset_y,
                height - source_start_y,
            )
        )
        source_x = (
            slice(source_start_x, source_start_x + offset_x)
            if left
            else slice(
                width - source_start_x - offset_x,
                width - source_start_x,
            )
        )

        sample_height = min(max(2 * offset_y, 20), 24, height)
        sample_width = min(max(2 * offset_x, 20), 24, width)
        sample_y = (
            slice(0, sample_height)
            if top
            else slice(height - sample_height, height)
        )
        sample_x = (
            slice(0, sample_width)
            if left
            else slice(width - sample_width, width)
        )
        sample_rgb = rgb[sample_y, sample_x]
        sample_alpha = alpha[sample_y, sample_x]
        usable = (sample_alpha > 0) & (sample_rgb.mean(axis=2) > 24)
        if not np.any(usable):
            usable = (alpha > 0) & (rgb.mean(axis=2) > 24)
            fallback_color = (
                np.median(rgb[usable], axis=0)
                if np.any(usable)
                else np.array([32, 32, 32])
            )
        else:
            fallback_color = np.median(sample_rgb[usable], axis=0)
        if fallback_color.mean() <= 24:
            fallback_color = np.array([32, 32, 32])

        sampled_rgb = rgb[source_y, source_x]
        sampled_alpha = alpha[source_y, source_x, None]
        corner_fill = sampled_rgb * sampled_alpha + fallback_color * (1 - sampled_alpha)
        dark_samples = corner_fill.mean(axis=2) <= 24
        corner_fill[dark_samples] = fallback_color
        extended[destination_y, destination_x] = corner_fill

    return np.clip(
        rgb * alpha[:, :, None] + extended * (1 - alpha[:, :, None]), 0, 255
    ).astype(im.dtype)


def pad_full_art_image(im, pad, mode):
    if mode == "none" or pad == 0:
        return im
    if mode != "mirror":
        raise ValueError(f"Unsupported full-art bleed mode: {mode}")

    padded = np.pad(im, ((pad, pad), (pad, pad), (0, 0)), mode="reflect")
    _, width = padded.shape[:2]
    output = Image.fromarray(padded.astype(np.uint8)).convert("RGBA")
    average_width = max(1, pad // 2)
    if average_width % 2 == 0:
        average_width += 1
    average_radius = average_width // 2
    average_kernel = np.full(average_width, 1 / average_width, dtype=np.float32)

    def average_edge_profile(edge):
        extended = np.pad(
            edge,
            ((average_radius, average_radius), (0, 0)),
            mode="edge",
        )
        return np.stack(
            [
                np.convolve(extended[:, channel], average_kernel, mode="valid")
                for channel in range(edge.shape[1])
            ],
            axis=1,
        )

    distance_from_side = (pad - 1) - np.arange(pad, dtype=np.float32)[None, :]
    distance_from_top = (pad - 1) - np.arange(pad, dtype=np.float32)[:, None]
    distances = distance_from_side + distance_from_top
    top_weight = np.divide(
        distance_from_side,
        distances,
        out=np.full((pad, pad), 0.5, dtype=np.float32),
        where=distances > 0,
    )[:, :, None]

    axis = np.arange(pad, dtype=np.int16)
    x, y = np.meshgrid(axis, axis, indexing="ij")
    edge_distance = np.minimum.reduce((x, y, pad - 1 - x, pad - 1 - y))
    feather_width = max(1, pad // 8)
    alpha = np.clip(edge_distance / feather_width, 0, 1)
    alpha = np.rint(alpha * alpha * (3 - 2 * alpha) * 255).astype(np.uint8)

    for left in (True, False):
        x_slice = slice(0, pad) if left else slice(width - pad, width)
        top_edge = padded[pad, x_slice].astype(np.float32)
        side_x = pad if left else width - pad - 1
        side_edge = padded[:pad, side_x].astype(np.float32)

        if not left:
            top_edge = np.flip(top_edge, axis=0)

        top_profile = average_edge_profile(top_edge)
        side_profile = average_edge_profile(side_edge)
        gradient = (
            top_profile[None, :, :] * top_weight
            + side_profile[:, None, :] * (1 - top_weight)
        )
        corner_fill = np.clip(np.rint(gradient), 0, 255).astype(padded.dtype)

        if not left:
            corner_fill = np.flip(corner_fill, axis=1)
        patch = Image.fromarray(np.dstack((corner_fill, alpha))).rotate(
            -45 if left else 45,
            resample=Image.Resampling.BICUBIC,
            expand=True,
        )

        inset = pad // 4
        shift = pad // 4
        outward = -1 if left else 1
        center_x = (pad + inset if left else width - pad - 1 - inset) + outward * shift
        center_y = pad + inset - shift
        position = (
            round(center_x - (patch.width - 1) / 2),
            round(center_y - (patch.height - 1) / 2),
        )
        output.alpha_composite(patch, dest=position)

    return np.asarray(output.convert("RGB")).astype(padded.dtype, copy=False)


def resize_lanczos(image, size):
    return image.resize(size, Image.Resampling.LANCZOS)


def resize_image(input_path, output_path):
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    with Image.open(input_path) as image:
        target_size = (image.width * LANCZOS_SCALE, image.height * LANCZOS_SCALE)
        resize_lanczos(image, target_size).save(output_path)


def process_card(card, frame, type, image_uris, face_number=None):
    # Using / in image names does not play were well with Linux
    cardname = f"{card['name'].replace('//', '&')}#{card['set'].upper()}#{(card['collector_number'])}"
    if face_number is not None:
        cardname += f"#face{face_number + 1}"
    print(f"[[{cardname}]] Found card: {card['scryfall_uri']}")

    has_planeswalker_face = any(
        "loyalty" in face for face in (card.get("card_faces") or ())
    )
    skip_face_masks = face_number is not None and has_planeswalker_face

    is_full_art = bool(card.get("full_art")) or card["border_color"] == "borderless"
    formatted_name = f"{cardname}#cornerart-edge-v2"
    if is_full_art:
        formatted_name += f"#{BLEED_MODE}"
    upscaled_dir = os.path.join(
        UPSCAYLD, "upscaled", BLEED_MODE if is_full_art else "standard"
    )

    if DEBUG:
        debug_path = os.path.join(CACHE_DIR, cardname + "_scryfall_original" + ".png")
        imageio.imwrite(debug_path, imageio.imread(image_uris["png"]))

    formatted_path = os.path.join(FORMATTED_DIR, formatted_name + ".png")
    formatted_path_no_stamp = os.path.join(FORMATTED_DIR, formatted_name + "noStamp.png")
    cached_path = os.path.join(CACHE_DIR, cardname + ".png")
    upscayld_path = os.path.join(upscaled_dir, f"{cardname}_upscaled.png")
    mdfc_front_upscayld_path = os.path.join(
        upscaled_dir, f"doubleSided/back/{cardname}_upscaled.png"
    )
    mdfc_back_upscayld_path = os.path.join(
        upscaled_dir, f"doubleSided/front/{cardname}_upscaled.png"
    )

    bypass_extension = False

    if os.path.exists(upscayld_path):
        print(f"[[{cardname}]] Already upscayled")
        return
    elif os.path.exists(mdfc_front_upscayld_path) or os.path.exists(
        mdfc_back_upscayld_path
    ):
        print(f"[[{cardname}]] Already upscayled MDFC")
        return
    elif STAMP_REMOVAL_ENABLE and os.path.exists(formatted_path_no_stamp):
        print(f"[[{cardname}]] Already formatted")
        bypass_extension = True
    elif os.path.exists(formatted_path):
        print(f"[[{cardname}]] Already formatted")
        bypass_extension = True
    elif os.path.exists(cached_path):
        print(f"[[{cardname}]] Using cached upscaled image, reformatting...")
        im = imageio.imread(cached_path)
    else:
        print(f"[[{cardname}]] No cached image found, downloading from Scryfall...")
        im = imageio.imread(image_uris["png"])
        imageio.imwrite(cached_path, im.astype(np.uint8))
        print(f"[[{cardname}]] Image saved to cache")

    if not bypass_extension:
        # Pick a "band" from the border of the card to use as the border colour
        bordercolour = np.median(
            im[(im.shape[0] - 32) :, 200 : (im.shape[1] - 200)], axis=(0, 1)
        )

        # Remove copyright line
        match frame:
            case CardFrame.MODERN if not skip_face_masks:
                match type:
                    case CardType.CREATURE:
                        box = RedactBoxType.MODERN_COPYRIGHT_CREATURE.redactBox()
                        # Universes Beyond cards have an extra copyright line which is shifted
                        # depending on the type of the card
                        box_ub = (
                            RedactBoxType.MODERN_COPYRIGHT_CREATURE_EXTRA_UNIVERSES_BEYOND.redactBox()
                        )
                    case CardType.PLANESWALKER:
                        box = RedactBoxType.MODERN_COPYRIGHT_PLANESWALKER.redactBox()
                        box_ub = None
                    case CardType.OTHER:
                        box = RedactBoxType.MODERN_COPYRIGHT_DEFAULT.redactBox()
                        box_ub = None

                leftPix, rightPix, topPix, bottomPix = box
                im[topPix:bottomPix, leftPix:rightPix, :] = bordercolour
                if box_ub:
                    leftPix, rightPix, topPix, bottomPix = box_ub
                    im[topPix:bottomPix, leftPix:rightPix, :] = bordercolour

        # --- Extend transparent card corners before adding bleed ---
        if im.shape[2] == 4:
            im = extend_transparent_corners(im)
        # Pad image
        pad = 40 * UPSCALE_FACTOR  # Pad image by 1/8th of inch on each edge
        bordertol = 32  # Overfill onto existing border by 32px to remove white corners

        if is_full_art:
            print("Full art card identified")
            bordertol = 0
            im_padded = pad_full_art_image(im, pad, BLEED_MODE)
            if BLEED_MODE == "none":
                pad = 0
        else:
            im_padded = np.zeros([im.shape[0] + 2 * pad, im.shape[1] + 2 * pad, 3])

            for i in range(0, 3):
                im_padded[pad : im.shape[0] + pad, pad : im.shape[1] + pad, i] = im[:, :, i]

        bordercolour = bordercolour[: im_padded.shape[2]]

        # Only overfill if bordertol > 0
        if bordertol > 0:
            # Left
            im_padded[:, 0 : int((pad + bordertol) * border_factor), :] = bordercolour

            # Right
            im_padded[
                :,
                im_padded.shape[1]
                - int((pad + bordertol) * border_factor) : im_padded.shape[1],
                :,
            ] = bordercolour
            # Top overlap less for legendary name border
            im_padded[0 : int((pad + bordertol) * border_factor), :, :] = bordercolour
            # Bottom
            im_padded[
                im_padded.shape[0]
                - int((pad + bordertol) * border_factor) : im_padded.shape[0],
                :,
                :,
            ] = bordercolour
            im_padded = draw_corner_triangle(im_padded, size=0, color=bordercolour)

        # full art cards will need a 30 pixel offset for the stamp to be covered
        if (
            card.get("security_stamp")
            and card["frame"] == "2015"
            and (card["rarity"] == "rare" or card["rarity"] == "mythic")
            and card["security_stamp"] == "oval"
            and STAMP_REMOVAL_ENABLE
            and not skip_face_masks
            and not card["full_art"]
        ):
            h_img, w_img, _ = im_padded.shape

            # --- Holostamp position (relative, not hard-coded) ---
            cx = int(w_img * 0.50)  # centered horizontally
            cy = int(h_img * 0.90)  # near bottom

            rx = int(w_img * 0.045)  # horizontal radius
            ry = int(h_img * 0.018)  # vertical radius

            # --- Build ellipse mask ---
            y, x = np.ogrid[:h_img, :w_img]
            mask = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1

            # --- Apply border colour ---
            im_padded[mask] = bordercolour
        elif (
            card.get("security_stamp")
            and card["frame"] == "2015"
            and (card["rarity"] == "rare" or card["rarity"] == "mythic")
            and card["security_stamp"] == "triangle"
            and STAMP_REMOVAL_ENABLE
            and not skip_face_masks
            and not card["full_art"]
        ):
            h_img, w_img, _ = im_padded.shape
            width = int(w_img * 0.1)
            height = int(h_img * 0.045)
            # --- Triangle position (relative) ---
            cx = int(w_img * 0.50)  # centered horizontally
            cy = int(h_img * 0.905)  # near bottom

            # Triangle vertices (pointing up)
            p1 = (cx, cy + height // 2)  # tip of triangle pointing down
            p2 = (cx - width // 2, cy - height // 2)  # top left
            p3 = (cx + width // 2, cy - height // 2)  # top right

            # --- Build mask using barycentric technique ---
            y, x = np.mgrid[:h_img, :w_img]

            def sign(px, py, ax, ay, bx, by):
                return (px - bx) * (ay - by) - (ax - bx) * (py - by)

            b1 = sign(x, y, *p1, *p2) < 0.0
            b2 = sign(x, y, *p2, *p3) < 0.0
            b3 = sign(x, y, *p3, *p1) < 0.0

            mask = (b1 == b2) & (b2 == b3)

            im_padded[mask] = bordercolour

        # Write image to disk
        imageio.imwrite(formatted_path, im_padded.astype(np.uint8))
        print(f"[[{cardname}]] Formatted image saved to disk")

    if face_number is not None:
        if face_number == 0:
            output_upscaled = (
                f"{upscaled_dir}/doubleSided/front/{cardname}_upscaled.png"
            )
        else:
            output_upscaled = (
                f"{upscaled_dir}/doubleSided/back/{cardname}_upscaled.png"
            )
    else:
        output_upscaled = f"{upscaled_dir}/{cardname}_upscaled.png"

    resize_image(formatted_path, output_upscaled)
    print(f"[[{cardname}]] Upscaled image saved to {output_upscaled}")


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Format and upscale card images.")
    parser.add_argument(
        "output_name",
        nargs="?",
        help="optional name for a separate output directory",
    )
    parser.add_argument(
        "--bleed-mode",
        choices=("mirror", "none"),
        default="mirror",
        help="full-art edge treatment; use none to disable added bleed",
    )
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = parse_args()
    BLEED_MODE = args.bleed_mode
    output_root = f"{args.output_name}_upscayld" if args.output_name else "upscayld"
    UPSCAYLD = str(Path(output_root) / "upscaled")

    if not os.path.exists(FORMATTED_DIR):
        os.makedirs(FORMATTED_DIR)
    if not os.path.exists(CACHE_DIR):
        os.makedirs(CACHE_DIR)
    Path(UPSCAYLD).mkdir(parents=True, exist_ok=True)
    (Path(UPSCAYLD) / "doubleSided").mkdir(parents=True, exist_ok=True)

    # Loop through each card in cards.txt and scan em all
    with open("cards.txt", "r") as fp:
        cardSet = set()
        for cardname in fp:  # remove duplicates
            cardSet.add(cardname)

        total_cards = len(cardSet)
        for index, cardname in enumerate(cardSet, start=1):
            search_and_process_card(cardname)
            print(f"[[progress]] {index}/{total_cards}", flush=True)
