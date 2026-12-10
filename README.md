# MPC Scryfall Prep

MPC Scryfall Prep is a browser-based tool for turning Scryfall card searches and
plain-text deck exports into high-resolution, bleed-ready PNG files for
[MakePlayingCards (MPC)](https://www.makeplayingcards.com/).

It is intended for proxy and custom-card workflows:

1. Paste card names, Scryfall queries, or a deck export.
2. Resolve each line to the correct printing.
3. Add bleed around the scan and upscale it in the browser.
4. Download the prepared fronts (and backs, when present) for MPC upload.

No images are uploaded to an application server: searches go directly to the
public Scryfall API, image processing happens in browser memory, and the search
list is stored only in the current browser. The site also loads Google Analytics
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

The source artwork below is the scan returned by Scryfall. The prepared sample
shows the edge-extended result: transparent rounded corners are repaired and an
art-aware margin continues beyond the intended card edge.

| Scryfall source scan | Edge-extended print file |
| --- | --- |
| ![Kaalia of the Vast source scan](./imgcache/Kaalia%20of%20the%20Vast%23SLD%231563_scryfall_original.png) | ![Kaalia of the Vast extended output](./formatted/Kaalia%20of%20the%20Vast%23SLD%231563%23cornerart-edge-v2%23mirror.png) |

The included samples are 744 × 1040 pixels before preparation and 824 × 1120
pixels after 40-pixel edge extension. The browser app performs the same
conceptual preparation at 2× scale, producing 1648 × 2240 pixels for a source of
that size.

## What the app does

```mermaid
flowchart LR
    A["Deck export or Scryfall query"] --> B["Resolve exact printing"]
    B --> C["Load original PNG"]
    C --> D["Repair rounded corners"]
    D --> E["Add color or mirrored bleed"]
    E --> F["2× canvas upscale"]
    F --> G["PNG download for MPC"]
```

### Search and import

- Accepts plain names and full Scryfall syntax.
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

The **Extend & 2× upscale** action:

1. Downloads the original Scryfall PNG directly into the browser.
2. Extends fully or partially transparent rounded corners to rectangular bounds.
3. Detects whether the scan has a uniform solid edge.
4. Uses a sampled edge color for standard cards, or mirrored edge content for
   borderless, full-art, and Secret Lair scans.
5. Detects curved lower borders where applicable and blends their mirrored
   extensions into the bottom margin.
6. Adds 40 source pixels of bleed on every side.
7. Resamples the padded image to 2× using the browser's high-quality Canvas
   resampler.
8. Exports a PNG; no AI service or Python backend is involved.

The optional security-stamp control targets Scryfall-identified oval or
triangular stamps. Each prepared face has its own override. Copyright notices,
artist content, rules text, and the rest of the original scan remain in place.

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
| Correct portrait aspect ratio | Prevents stretching or unexpected cropping | Scryfall's card scan is kept at its original proportions before symmetric padding |
| Full-bleed artwork beyond the cut line | Cutting tolerances can otherwise expose white edges | The app adds 40 source pixels on all four sides, using sampled color or mirrored artwork |
| Enough pixel resolution | Fine text and details must remain legible in print | Every prepared face is doubled in width and height; the included 744 × 1040 example becomes 1648 × 2240 |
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

The browser output is intentionally larger than the common upload template,
rather than forcing a destructive crop to an exact pixel count. Retaining the
larger image preserves detail and the template-compatible aspect ratio; use the
MPC preview to ensure its selected product has fitted the artwork without
cropping. Product dimensions and file limits can change, so the app does not
claim that one fixed template fits every MPC product.

## Run the browser app locally

The app lives in [`docs/`](./docs/) and has no build step or package install.
Serve that directory with any static web server:

```sh
python3 -m http.server 8000 --directory docs
```

Open <http://localhost:8000>.

For deployment, push the repository to GitHub and select **Settings → Pages →
Build and deployment → GitHub Actions**. The workflow in
[`.github/workflows/pages.yml`](./.github/workflows/pages.yml) publishes
`docs/` on pushes to `main` or `master`.

### Browser download behavior

Chromium browsers with the File System Access API prompt for a save folder on
the first download and reuse it for the current page session. Reload the page
to choose a different folder. Firefox and Safari do not allow a webpage to
select one automatically:

- **Firefox:** enable **Always ask you where to save files** in
  **Settings → General → Downloads**.
- **Safari:** set **File download location** to **Ask for each download** in
  **Settings → General**.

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
