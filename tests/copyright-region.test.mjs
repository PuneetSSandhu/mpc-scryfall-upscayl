import assert from "node:assert/strict";
import test from "node:test";

import {
  copyrightRegion,
  copyrightRegionInTemplate,
} from "../docs/copyright-region.mjs";
import { cardAreaInTemplate } from "../docs/print-geometry.mjs";

const inUnitSquare = ({ x, y, width, height }) =>
  x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 && y + height <= 1;

test("places the copyright box by card frame", () => {
  const modern = copyrightRegion({ frame: "2015", layout: "normal" });
  const classic = copyrightRegion({ frame: "2003", layout: "normal" });
  assert.ok(inUnitSquare(modern) && inUnitSquare(classic));
  // Modern frames print the notice at the bottom right, 2003 frames at the
  // bottom left under the artist credit.
  assert.ok(modern.x > 0.5);
  assert.ok(classic.x < 0.1 && classic.x + classic.width < 0.7);
  for (const frame of ["1993", "1997", "future"]) {
    assert.ok(inUnitSquare(copyrightRegion({ frame, layout: "normal" })), frame);
  }
});

test("skips frames it does not know and sideways layouts", () => {
  assert.equal(copyrightRegion({ frame: "1890", layout: "normal" }), null);
  assert.equal(copyrightRegion({}), null);
  assert.equal(copyrightRegion({ frame: "2003", layout: "split", keywords: ["Fuse"] }), null);
  assert.equal(copyrightRegion({ frame: "2015", layout: "planar" }), null);
  assert.ok(copyrightRegion({ frame: "2015", layout: "split", keywords: ["Aftermath"] }));
});

test("maps the box into the bleed template", () => {
  const card = { frame: "2015", layout: "normal" };
  const region = copyrightRegion(card);
  const mapped = copyrightRegionInTemplate(card);
  const area = cardAreaInTemplate();
  assert.ok(inUnitSquare(mapped));
  assert.ok(Math.abs(mapped.x - (area.x + region.x * area.width)) < 1e-12);
  assert.ok(Math.abs(mapped.height - region.height * area.height) < 1e-12);
  // The card fills 63 × 88 mm of MPC's 822 × 1122 px (at 300 DPI) template.
  assert.ok(Math.abs(area.width * 822 - 744.09) < 0.01);
  assert.ok(Math.abs(area.height * 1122 - 1039.37) < 0.01);
  assert.equal(copyrightRegionInTemplate({ frame: "2015", layout: "planar" }), null);
});

test("skips 1993-frame printings from before the notice line existed", () => {
  assert.equal(copyrightRegion({ frame: "1993", layout: "normal", released_at: "1993-08-05" }), null);
  assert.equal(copyrightRegion({ frame: "1993", layout: "normal", released_at: "1994-11-01" }), null);
  assert.ok(copyrightRegion({ frame: "1993", layout: "normal", released_at: "1995-04-01" }));
  assert.ok(copyrightRegion({ frame: "1997", layout: "normal", released_at: "1993-08-05" }));
});
