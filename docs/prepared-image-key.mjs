// `output` ({ upscaler, dpi }) is left out when a key should identify a card
// face independently of the print settings, e.g. for per-face overrides.
function outputParts(output) {
  return output ? [output.upscaler, output.dpi] : [];
}

export function preparedImageKey(
  card,
  face,
  faceIndex,
  stampOptions,
  curveMode = "auto",
  stampMode = "auto",
  output = null,
) {
  return JSON.stringify([
    card.id,
    faceIndex,
    face.image_uris?.png || face.image_uris?.large,
    Boolean(stampOptions.enabled && stampOptions.oval),
    Boolean(stampOptions.enabled && stampOptions.triangle),
    curveMode,
    stampMode,
    ...outputParts(output),
  ]);
}

export function preparedFaceGroupKey(card, stampOptions, output = null) {
  return JSON.stringify([
    card.id,
    Boolean(stampOptions.enabled && stampOptions.oval),
    Boolean(stampOptions.enabled && stampOptions.triangle),
    ...outputParts(output),
  ]);
}
