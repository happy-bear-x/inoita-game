export interface PortraitSize { width: number; height: number }
export interface PortraitFit {
  scale: number;
  cropX: number;
  cropY: number;
  cropWidth: number;
  cropHeight: number;
}

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const positive = (value: number): number => Math.max(1, value);

export function portraitFit(source: PortraitSize, box: PortraitSize, anchorX = .5, anchorY = .5): PortraitFit {
  const sourceWidth = positive(source.width), sourceHeight = positive(source.height);
  const boxWidth = positive(box.width), boxHeight = positive(box.height);
  const scale = Math.max(boxWidth / sourceWidth, boxHeight / sourceHeight);
  const cropWidth = Math.min(sourceWidth, boxWidth / scale), cropHeight = Math.min(sourceHeight, boxHeight / scale);
  return {
    scale,
    cropX: (sourceWidth - cropWidth) * clamp01(anchorX),
    cropY: (sourceHeight - cropHeight) * clamp01(anchorY),
    cropWidth,
    cropHeight
  };
}
