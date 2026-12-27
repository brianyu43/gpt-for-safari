// Coordinates are CSS pixels in the visible tab. Safari's bitmap size can
// differ from the viewport by both the display scale and the page zoom.
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

export function regionBetween(x1: number, y1: number, x2: number, y2: number,
                              viewportWidth: number, viewportHeight: number): Region | undefined {
  const x = Math.max(0, Math.min(x1, x2));
  const y = Math.max(0, Math.min(y1, y2));
  const width = Math.min(viewportWidth, Math.max(x1, x2)) - x;
  const height = Math.min(viewportHeight, Math.max(y1, y2)) - y;
  if (width < 4 || height < 4) return;
  return { x, y, width, height, viewportWidth, viewportHeight };
}

export function pixelBounds(area: Region, bitmapWidth: number, bitmapHeight: number) {
  const { x, y, width, height, viewportWidth, viewportHeight } = area;
  const sx = bitmapWidth / viewportWidth, sy = bitmapHeight / viewportHeight;
  const left = Math.ceil(x * sx), top = Math.ceil(y * sy);
  const right = Math.floor((x + width) * sx), bottom = Math.floor((y + height) * sy);
  // A malformed crop or changed viewport must never fall back to a full image.
  if (![left, top, right, bottom].every(Number.isSafeInteger) ||
      !(viewportWidth > 0 && viewportHeight > 0 && left >= 0 && top >= 0 &&
        right <= bitmapWidth && bottom <= bitmapHeight && right > left && bottom > top) ||
      Math.abs(sx / sy - 1) > 0.025) {
    throw new Error("화면 크기가 바뀌었습니다. 영역을 다시 선택하세요.");
  }
  return { left, top, width: right - left, height: bottom - top };
}
