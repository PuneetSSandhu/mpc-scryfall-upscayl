# MPC Scryfall Card Prep

_Adapted from [woogerboy21/mpc-scryfall](https://github.com/woogerboy21/mpc-scryfall)._

The primary project is a JavaScript browser app for searching Scryfall and preparing card images. It runs in the browser, needs no Python installation, and preserves copyright notices. The optional Python desktop formatter remains available for the original Upscayl-based workflow.

## Browser app

The app lives in [`docs/`](./docs/). It searches Scryfall and displays the original card images; search lists are saved in the current browser and can be imported or exported as text files. Import or paste plain-text deck exports from sites such as Moxfield or Archidekt using each row's set code; collector numbers, when present, select exact printings. Set-and-collector and name-and-set searches are combined into browser-safe Scryfall GET requests; requests are paced at 750 ms intervals, and rate limits are retried automatically with visible search progress. Image files load only when displayed. Without a collector number, the importer searches by card name within that set, which may not distinguish multiple treatments. Each search result has a Printing dropdown to switch editions; Scryfall's paginated print list is fetched only when the dropdown is opened and cached in memory for the current page session. The full Scryfall bulk files are not bundled or loaded at startup. Repeated copies and blank/duplicate search lines are removed, distinct identified printings are retained, and rows without a set code are reported. Existing search-list text files remain supported.

After searching, **Extend & 2× upscale** first fills the transparent and partially transparent rounded corners to the card's rectangular bounds using nearby interior colors, and lightly blends the first two opaque pixels along the curved edge. It then adds standard color bleed for cards with a uniform solid-color edge, or mirrored bleed for borderless, Scryfall-marked full-art, and Secret Lair scans without a solid-color edge, and resizes the image in the browser. When a dark interior footer and dark lower-left and lower-right regions are detected on a mirrored card, side extensions follow a curved taper into the mirrored margins and the bottom margin is filled with the median color sampled from the card's existing bottom border; the detector ignores the scan's outermost edge pixels. Each prepared image has direct Bottom curve and Security stamp switches when those options apply, so they can be overridden for just that face. Prepared images remain available for queries still in the textbox and are removed after Search when their query or resolved card is no longer present. Another preparation pass processes only card faces not already prepared with the selected options. Choosing a new printing removes prepared images for the previous printing. An optional master toggle sets the default for removing Scryfall-identified oval or triangular security stamps; choose either type or both. Rare and mythic cards default to oval stamps, while Secret Lair and Universes Beyond cards default to triangles when Scryfall does not provide an explicit shape. Copyright notices and other image content are retained. Prepared images show the credited artist when Scryfall provides one. Select prepared images individually or toggle **Select all** / **Deselect all**; use **Download selected items** for the selection or **Download all** for every prepared image.

The browser uses its high-quality Canvas resampler rather than Pillow's exact Lanczos implementation or an AI Upscayl model. It has no Python or backend dependency. For local testing, serve `docs/` with any static HTTP server; for example, run `python3 -m http.server 8000 --directory docs` and open `http://localhost:8000`.

### Publish

Push the repository to GitHub, then select **Settings → Pages → Build and deployment → GitHub Actions**. The workflow at [`.github/workflows/pages.yml`](./.github/workflows/pages.yml) deploys the `docs/` folder on pushes to `main` or `master`. The page calls the public Scryfall API directly from the browser.

### Search for a specific version or set

**Set-specific searches**: To search within a particular set, add `s:` after the card name followed by the set code.

- Example: `Arcane Signet s:FIC`.

**Version-specific searches**: To select a specific version, use both `s:` for the set followed by `cn:` for the version number after the card name.

- Example: `Yuriko, the Tiger's Shadow s:CMM cn:690`

### Image processing notes

- Retro cards can be imported but the copyright is not removed.
- Full-art scans with a uniform solid-color edge use standard color bleed; other borderless scans use mirrored bleed.

## Optional Python desktop formatter

The Python tools are grouped under [`python/`](./python/) and remain available for the Upscayl-based image-processing workflow. They are separate from the primary browser app. The standalone ComfyUI helper is in [`python/tools/`](./python/tools/).

### Requirements

- Python 3.12 with Tkinter available.
- An internet connection (it uses Scryfall).
- An installation of [Upscayl](https://upscayl.org/download) and the location of the binary `upscayl-bin`.
- The location of the model you want to use to upscale the cards. [Models](https://github.com/xinntao/Real-ESRGAN)

Install Python 3.12 from a distribution that includes Tcl/Tk (the official macOS installer is one option). Confirm Tkinter is available with `python3.12 -m tkinter`, then set up the project environment:

```sh
python3.12 -m venv .venv312
source .venv312/bin/activate
python -m pip install -r python/requirements.txt
```

Run the graphical interface with `python python/gui.py`. The card list is `python/cards.txt`. To use the command-line formatter, run it from its working directory:

```sh
cd python
python scryfall_formatter.py
```

The formatter optionally accepts a parameter to create a separate directory for the upscaled images, e.g. `python scryfall_formatter.py Gwenom`.

The first GUI launch opens a setup wizard for the Python executable, formatter script, and working folder. The selected folder is used for `cards.txt`, the image cache, and generated outputs; the default working folder is `python/`. Setup is saved in the current user's application configuration directory; later launches skip the wizard. Delete `config.json` there if you need to run setup again:

- Windows: `%APPDATA%\MPC Scryfall Upscayl\config.json`
- macOS: `~/Library/Application Support/MPC Scryfall Upscayl/config.json`
- Linux: `$XDG_CONFIG_HOME/MPC Scryfall Upscayl/config.json` (defaults to `~/.config`)

### Why are output images from Replicate cached?

In case you want to modify the postprocessing logic for every script execution. For example, you might decide that you want to use a different way of removing the copyright and the holographic stamp.
