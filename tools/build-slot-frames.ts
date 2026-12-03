import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { qualityFrameSpecs } from '../src/ui/item-name-color.ts';
import { sourceAssetPath } from './asset-source.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = 'assets/ui/menus/inventory-slot.png';
const FRAME_MIN_RED_MINUS_BLUE = 20;
const REFERENCE_LUMINANCE = 170;

const RED_LUMINANCE_WEIGHT = 0.299;
const GREEN_LUMINANCE_WEIGHT = 0.587;
const BLUE_LUMINANCE_WEIGHT = 0.114;
const RGBA_PIXEL_BYTES = 4;
const MAX_CHANNEL_VALUE = 255;
type Rgb = readonly [red: number, green: number, blue: number];
const colorFromHex = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];
const FRAMES: readonly { file: string; color: Rgb }[] = qualityFrameSpecs().map(spec => ({
  file: `${spec.frame}.png`,
  color: colorFromHex(spec.color),
}));

function recolorFrame(source: PNG, color: Rgb): PNG {
  const [targetRed, targetGreen, targetBlue] = color;
  const result = new PNG({ width: source.width, height: source.height });
  for (let index = 0; index < source.data.length; index += RGBA_PIXEL_BYTES) {
    const red = source.data[index], green = source.data[index + 1], blue = source.data[index + 2], alpha = source.data[index + 3];
    result.data[index + 3] = alpha;
    if (alpha === 0 || red - blue < FRAME_MIN_RED_MINUS_BLUE) {
      result.data[index] = red;
      result.data[index + 1] = green;
      result.data[index + 2] = blue;
      continue;
    }
    const scale = (RED_LUMINANCE_WEIGHT * red + GREEN_LUMINANCE_WEIGHT * green + BLUE_LUMINANCE_WEIGHT * blue) / REFERENCE_LUMINANCE;
    result.data[index] = Math.min(MAX_CHANNEL_VALUE, Math.round(targetRed * scale));
    result.data[index + 1] = Math.min(MAX_CHANNEL_VALUE, Math.round(targetGreen * scale));
    result.data[index + 2] = Math.min(MAX_CHANNEL_VALUE, Math.round(targetBlue * scale));
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const source = PNG.sync.read(fs.readFileSync(sourceAssetPath(SOURCE)));
  for (const frame of FRAMES) {
    const file = path.join(ROOT, 'public/assets/ui/menus', frame.file);
    fs.writeFileSync(file, PNG.sync.write(recolorFrame(source, frame.color)));
    console.log('写入', path.relative(ROOT, file));
  }
}
