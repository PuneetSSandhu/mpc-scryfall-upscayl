// `output` ({ upscaler, dpi }) is left out when a key should identify a card
// face independently of the print settings, e.g. for per-face overrides.
function outputParts(output) {
  return output ? [output.upscaler, output.dpi] : [];
}

// `copyright` is { removal, mode }: the global copyright-line setting and the
// per-face override ("auto", "on" or "off").
export function preparedImageKey(
  card,
  face,
  faceIndex,
  stampOptions,
  curveMode = "auto",
  stampMode = "auto",
  output = null,
  { removal = false, mode = "auto" } = {},
) {
  return JSON.stringify([
    card.id,
    faceIndex,
    face.image_uris?.png || face.image_uris?.large,
    Boolean(stampOptions.enabled && stampOptions.oval),
    Boolean(stampOptions.enabled && stampOptions.triangle),
    curveMode,
    stampMode,
    Boolean(removal),
    mode,
    ...outputParts(output),
  ]);
}

export function preparedFaceGroupKey(card, stampOptions, output = null, copyrightRemoval = false) {
  return JSON.stringify([
    card.id,
    Boolean(stampOptions.enabled && stampOptions.oval),
    Boolean(stampOptions.enabled && stampOptions.triangle),
    Boolean(copyrightRemoval),
    ...outputParts(output),
  ]);
}
