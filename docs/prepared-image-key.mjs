export function preparedImageKey(
  card,
  face,
  faceIndex,
  stampOptions,
  curveMode = "auto",
  stampMode = "auto",
) {
  return JSON.stringify([
    card.id,
    faceIndex,
    face.image_uris?.png || face.image_uris?.large,
    Boolean(stampOptions.enabled && stampOptions.oval),
    Boolean(stampOptions.enabled && stampOptions.triangle),
    curveMode,
    stampMode,
  ]);
}

export function preparedFaceGroupKey(card, stampOptions) {
  return JSON.stringify([
    card.id,
    Boolean(stampOptions.enabled && stampOptions.oval),
    Boolean(stampOptions.enabled && stampOptions.triangle),
  ]);
}
