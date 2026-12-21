# MPC Scryfall Prep

MPC Scryfall Prep is a browser-based tool for turning Scryfall card searches and
plain-text deck exports into high-resolution, bleed-ready PNG files for
[MakePlayingCards (MPC)](https://www.makeplayingcards.com/).

It is intended for proxy and custom-card workflows:

1. Paste card names, Scryfall queries, or a deck export.
2. Resolve each line to the correct printing.
3. Add bleed around the scan and AI-upscale it in the browser.
4. Download the prepared fronts (and backs, when present) for MPC upload, as
   one ZIP file.

No images are uploaded to an application server: searches go directly to the
public Scryfall API, image processing and AI upscaling happen on your device,
and the search list is stored only in the current browser. The site also loads Google Analytics
for visit metrics; Google may receive visit information. An optional Python
desktop formatter for the original Upscayl workflow is also included.

_Adapted from [woogerboy21/mpc-scryfall](https://github.com/woogerboy21/mpc-scryfall)._

## Website

The published site is available at
<https://puneetssandhu.github.io/mpc-scryfall-upscayl/>.

### Analytics setup

The site loads Google Analytics directly using measurement ID `G-D7E04D3G74`.
After deploying, confirm visits in GA4 Realtime. Review analytics consent and
privacy requirements for your audience, and avoid sending deck lists or search
terms to analytics. Do not add a second tag for the same property through Google
Tag Manager, as it can duplicate page views.

## Example

| Original full-art scan<br>744 × 1040 px | After edge extension<br>822 × 1122 px (MPC template at 300 DPI) | After Real-ESRGAN upscaling<br>1644 × 2244 px at 600 DPI |
| --- | --- | --- |
| <img src="./docs/assets/kaalia-original.webp" width="180" alt="Original full-art Kaalia of the Vast card"> | <img src="./docs/assets/kaalia-extended.webp" width="180" alt="Kaalia of the Vast after mirrored edge extension"> | <img src="./docs/assets/kaalia-extended-upscaled.webp" width="180" alt="Kaalia of the Vast after edge extension and Real-ESRGAN upscaling to 600 DPI"> |

The center and right images are produced by the browser app (shown here
compressed as WebP; the app exports PNG). The extended border mirrors the card
edges, and the right image was upscaled by Real-ESRGAN in the browser.

## What the app does

```mermaid
flowchart LR
    A["Deck export or Scryfall query"] --> B["Resolve exact printing"]
    B --> C["Load original PNG"]
    C --> D["Repair rounded corners"]
    D --> E["Add color or mirrored bleed"]
    E --> F["Real-ESRGAN 4× upscale (WebGPU or CPU)"]
    F --> G["Area-resample to exact MPC size at chosen DPI"]
    G --> M["Optional bottom-curve fill and stamp removal"]
    M --> H["PNG with DPI metadata"]
```

### Custom art

**Add your own art** (or dropping images on the card list) adds finished,
portrait card images that aren't on Scryfall, and **Use my own image** on a
search result replaces that face's scan. Use at least 745 × 1040 px for the card
alone or 822 × 1122 px with MPC's bleed; the bleed setting can be changed on each
card. Images stay in the browser and last until the page is closed or reloaded.
See [`docs/custom-art.mjs`](./docs/custom-art.mjs).

### Search and import

- Accepts plain names and Scryfall syntax. Each line resolves to one card: a
  name that is not an exact match falls back to Scryfall's fuzzy matcher, and a
  search matching several cards uses the first one and says so in the results.
- Understands set and collector-number entries from Moxfield, Archidekt, and
  similar exports.
- Collapses duplicate rows and keeps distinct identified printings.
- Lets each result switch to another printing without retyping the search.
- Supports double-faced cards and prepares each face separately.
- Saves the list in browser local storage and caches successful card data for
  24 hours.
- Paces Scryfall requests and automatically retries rate-limit or transient
  network responses.

Example searches:

```text
Arcane Signet s:FIC
Yuriko, the Tiger's Shadow s:CMM cn:690
```

### Prepare print files

The **Prepare print files** action:

1. Downloads the original Scryfall PNG directly into the browser.
2. Extends fully or partially transparent rounded corners to rectangular bounds.
3. Detects whether the scan has a uniform solid edge.
4. Uses a sampled edge color for standard cards, or mirrored edge content for
   borderless, full-art, and Secret Lair scans.
5. Adds bleed sized so the 63 × 88 mm card fills MPC's 822 × 1122 px
   (2.74 × 3.74 in) template: 39 px on the sides and 41 px at the top and
   bottom for a standard 744 × 1040 Scryfall PNG.
6. Upscales the padded image 4× with Real-ESRGAN, which reconstructs edges and
   detail instead of interpolating between pixels (see
   [AI upscaling](#ai-upscaling)).
7. Area-averages the 4× result down to the exact MPC template size at the
   chosen print resolution: 822 × 1122 px at 300 DPI (MPC's minimum),
   1644 × 2244 px at 600 DPI (default), 2192 × 2992 px at 800 DPI, or
   3288 × 4488 px at 1200 DPI.
8. Applies the optional finishing steps to that print-size image:
   - **Bottom curve:** on mirrored scans whose lower border is solid (detected
     automatically, or switched per card), fills the bottom bleed and a curved
     band of the side bleed with the card's border color, so reflected artwork
     does not show under the border.
   - **Security stamp:** paints over the oval, triangle, acorn or circle
     stamp when requested.

   Both are sized from the card's position in the final image, so they have
   the same shape at every DPI and antialiased edges at full resolution, and
   their colors are sampled from the upscaled card.
9. Exports a PNG with that resolution recorded in its `pHYs` metadata, so
   editors and uploaders see a 2.74 × 3.74 in image rather than assuming
   72 DPI.

Because step 8 runs after upscaling, the app keeps each face's upscaled image
while it is shown. Switching a prepared card's curve or stamp option, or
changing the global stamp settings and preparing again, redraws only step 8
and takes a fraction of a second. Changing the upscaler or print resolution
upscales again.

**Standard resize (no AI)** skips step 6 and resizes with the browser's Canvas
resampler. It is fast but only interpolates, so it adds no detail.

### AI upscaling

Upscaling runs entirely in the browser with
[ONNX Runtime Web](https://onnxruntime.ai/) and two compact
[Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) models, both 4×:

| Upscaler | Model | Best for |
| --- | --- | --- |
| AI · General (default) | `realesr-general-x4v3` | Painted art, which is most cards |
| AI · Illustration | `realesr-animevideov3` | Line art and flat illustration; about twice as fast |

- **Speed:** with WebGPU (current Chrome, Edge, Firefox and Safari) a card takes a few
  seconds on the GPU. Without it, the model runs on the CPU through
  WebAssembly at roughly 40–90 seconds per card; the app says when this
  happens.
- **First use** downloads the runtime and model (about 36 MB); the browser
  caches them for later visits.
- Images are processed in overlapping tiles so GPU memory stays bounded and
  tile boundaries are not visible.
- **Batches:** several faces are prepared at once, each in its own worker
  that keeps the model loaded between cards. How many depends on where the
  model runs (see [`docs/parallelism.mjs`](./docs/parallelism.mjs)):
  - **GPU:** two at a time. The GPU is the bottleneck, so the second worker
    mainly keeps it busy while the other card is resampled and encoded.
  - **CPU:** up to four at a time, one per spare core. GitHub Pages cannot
    enable the cross-origin isolation that multi-threaded WebAssembly needs,
    so separate workers are the only way to use more than one core, and CPU
    batches finish several times faster than one card at a time.
  - **Standard resize:** up to four at a time.

  Fewer run at once on devices with little memory, at high DPI, and on phones
  and tablets. The first card finds out whether the GPU works before more
  workers start. Each face shows its own progress, results keep the card
  list's order, and cancelling keeps the faces already finished; preparing
  again continues with the rest.

The runtime and models are served from [`docs/vendor/`](./docs/vendor/) and
[`docs/models/`](./docs/models/); see the READMEs there for versions, licenses,
and how the models were converted.

The optional security-stamp switch removes every stamp Scryfall identifies as
oval, triangle, acorn or circle. The known stamp outline is lined up with each image (foil
stamps on photographed cards are often a little off), then filled with the
colours right around it; an image that shows no stamp is left unchanged. Each
prepared face has its own override.

The optional **Remove copyright line** setting (off by default) fills the
card's printed copyright line with the colour around it, but only where that
line sits on a plain border, as on 2015-frame cards. The fill is done by
[`docs/solid-region-fill.mjs`](./docs/solid-region-fill.mjs), which works on
any region: it fills small marks that are surrounded by a solid or nearly
solid colour and leaves artwork, textured frames (such as the 1993–2003
frames' marbled bars) and neighbouring elements like P/T boxes untouched.
Where the line is printed is estimated per frame in
[`docs/copyright-region.mjs`](./docs/copyright-region.mjs). Cards it can
change get a per-face toggle.

The **Show MPC safe-area outline** toggle adds an approximate red guide to all
prepared previews, including both faces of double-sided cards. It assumes MPC's
[63 × 88 mm game-card product](https://www.makeplayingcards.com/design/custom-blank-card.html),
with 1/8 inch of bleed and a further 1/8 inch safe margin on each side. The
guide is not included in downloaded images; check the actual placement and
safe area in MPC's preview before ordering.

## MPC requirements

MPC print products have product-specific upload templates. For Magic-sized
**63 × 88 mm / poker-size game cards**, MPC's [image upload FAQ](https://www.makeplayingcards.com/pops/faq-photo.html)
lists the actual printed card size as **2.5 × 3.5 inches** and a minimum upload
of **822 × 1122 pixels at 300 DPI**. It describes **72 pixels total of print
bleed added across each dimension**—36 pixels on each side at 300 DPI—with the
allowance scaling proportionally at higher DPI (108 pixels per side at 900 DPI).
MPC's uploader and currently selected card product are the final authority;
always compare against its template and preview before ordering.

In practical terms, an MPC print face needs:

| Requirement | Why it matters | How this app addresses it |
| --- | --- | --- |
| Correct portrait aspect ratio | Prevents stretching or unexpected cropping | Output files have exactly the template's 822 : 1122 proportions |
| Full-bleed artwork beyond the cut line | Cutting tolerances can otherwise expose white edges | The app pads the scan to MPC's template proportions (39 px per side, 41 px top and bottom for a 744 × 1040 scan), using sampled color or mirrored artwork |
| Enough pixel resolution | Fine text and details must remain legible in print | Real-ESRGAN upscales each face and the file is sized to MPC's template at 300 (MPC's minimum), 600, 800, or 1200 DPI (1644 × 2244 px by default), with the DPI stored in the PNG |
| Rectangular upload art | Rounded transparent corners can reveal gaps in a print template | Transparent and partly transparent corner pixels are extended before bleed is added |
| Separate front and back files | Double-faced and custom back designs occupy different slots | Each available card face is exported as its own PNG; the filename identifies the face |
| Visual approval before printing | Bleed choices can vary by card treatment | The preview includes per-face bottom-curve and security-stamp controls before download |

```mermaid
flowchart TB
    subgraph Upload["MPC upload canvas"]
      B["Bleed zone: art continues beyond the cut"]
      subgraph Cut["Finished 63 × 88 mm card"]
        S["Safe image: Scryfall card scan"]
      end
    end
```

Output files match the poker-card template's proportions exactly and exceed its
minimum resolution. Use the MPC preview to confirm that the selected product
has fitted the artwork without cropping. Product dimensions and file limits can
change, so the app does not claim that one fixed template fits every MPC
product.

## Run the browser app locally

The app lives in [`docs/`](./docs/) and has no build step or package install;
the AI runtime and models are committed under `docs/vendor/` and `docs/models/`.
Serve that directory with any static web server:

```sh
python3 -m http.server 8000 --directory docs
```

Open <http://localhost:8000>.

For deployment, push the repository to GitHub and select **Settings → Pages →
Build and deployment → GitHub Actions**. The workflow in
[`.github/workflows/pages.yml`](./.github/workflows/pages.yml) publishes
`docs/` on pushes to `main` or `master`.

### Downloads

**Download all** and **Download selected** save one ZIP file
(`mpc-print-files-YYYY-MM-DD.zip`) holding every chosen PNG, so the browser
saves a single file instead of asking to allow many downloads. A double-faced
card's own **Download** button saves both faces as one ZIP, and a single image
downloads as its PNG.

The archive is built in the browser by
[`docs/zip-writer.mjs`](./docs/zip-writer.mjs). It stores the PNGs unchanged,
since they are already compressed, so filenames and DPI metadata are kept, and
it references the prepared images rather than copying them, so even a large
deck needs little extra memory. Archives past 4 GB, which a full deck at
1200 DPI can reach, are written as ZIP64. The ZIP goes to the browser's
downloads folder, or wherever the browser asks when it is set to ask for each
download.

## Tests

The image-preparation and import behavior uses Node's built-in test runner:

```sh
node --test tests/*.test.mjs
```

## Optional Python desktop formatter

The tools in [`python/`](./python/) are separate from the browser app and retain
the original Upscayl-based workflow.

### Requirements

- Python 3.12 with Tkinter.
- Internet access to Scryfall.
- [Upscayl](https://upscayl.org/download) and the `upscayl-bin` executable.
- A Real-ESRGAN-compatible model such as one of the
  [Upscayl/Real-ESRGAN models](https://github.com/xinntao/Real-ESRGAN).

Create the Python environment:

```sh
python3.12 -m venv .venv312
source .venv312/bin/activate
python -m pip install -r python/requirements.txt
```

Confirm Tkinter with:

```sh
python3.12 -m tkinter
```

Run the graphical interface:

```sh
python python/gui.py
```

The card list is [`python/cards.txt`](./python/cards.txt). The command-line
formatter can be run from its working directory:

```sh
cd python
python scryfall_formatter.py
```

An optional positional argument creates a separate output directory:

```sh
python scryfall_formatter.py Gwenom
```

The first GUI launch runs a setup wizard for the Python executable, formatter
script, and working folder. Configuration is stored per user:

- Windows: `%APPDATA%\MPC Scryfall Upscayl\config.json`
- macOS: `~/Library/Application Support/MPC Scryfall Upscayl/config.json`
- Linux: `$XDG_CONFIG_HOME/MPC Scryfall Upscayl/config.json`

## Content and ownership

Card images and metadata come from [Scryfall](https://scryfall.com/).
Magic: The Gathering is © Wizards of the Coast. Use this project only with
artwork and card data you have the right to reproduce, and follow the policies
of the printing service you use.
