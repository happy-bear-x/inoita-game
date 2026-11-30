import test from 'node:test';
import assert from 'node:assert/strict';
import { drawRoundBand } from '../src/ui/panels/round-band.ts';
import { drawSolidBorder } from '../src/ui/panels/solid-border.ts';

interface RectCall {
  x: number;
  y: number;
  width: number;
  height: number;
  color: number;
  alpha: number;
  style: Record<string, string>;
}

class Surface {
  images: { file: string; x: number; y: number; width: number; height: number }[] = [];
  rects: RectCall[] = [];
  image(file: string, x: number, y: number, width: number, height: number) {
    this.images.push({ file, x, y, width, height });
    return { setAlpha() { return this; }, setFlipX() { return this; }, setFlipY() { return this; } };
  }
  rect(x: number, y: number, width: number, height: number, color: number, alpha: number) {
    const style: Record<string, string> = {};
    this.rects.push({ x, y, width, height, color, alpha, style });
    return { element: { style } };
  }
}

test('实心圆角金边条由单个矢量节点绘制，不再拼接多块贴图', () => {
  for (const [x, y, width, height] of [[496, 0, 224, 53], [496, 0, 409, 53], [537, 0, 409, 53]] as const) {
    const surface = new Surface();
    drawSolidBorder(surface as never, x, y, width, height);
    assert.equal(surface.images.length, 0, '不得用多块角/边贴图拼接，避免缩放接缝与拉伸错位');
    assert.equal(surface.rects.length, 1, '整个标题条必须是单个连续 DOM 节点');
    const [pill] = surface.rects;
    assert.deepEqual([pill.x, pill.y, pill.width, pill.height], [x + 5, y + 5, width - 10, height - 10]);
    assert.equal(pill.color, 0x695031);
    assert.equal(pill.alpha, 1);
    assert.equal(pill.style.boxSizing, 'border-box');
    assert.equal(pill.style.border, '2px solid #ae9b7c');
    assert.equal(pill.style.borderRadius, '19px');
    assert.match(pill.style.boxShadow, /^0 0 0 1px #000000,/);
  }
});

test('压暗的圆角带由单个圆角节点绘制，消除半透明九宫格接缝', () => {
  for (const [x, y, width, height, strength] of [
    [118, 202, 343, 34, 80],
    [513, 75, 190, 48, 50],
    [519, 75, 364, 48, 50],
    [516, 136, 341, 101, 50],
  ] as const) {
    const surface = new Surface();
    drawRoundBand(surface as never, x, y, width, height, strength);
    assert.equal(surface.images.length, 0, '不得再用四角贴图与五块矩形拼接');
    assert.equal(surface.rects.length, 1, `${width}×${height} 应为单个连续节点`);
    const [band] = surface.rects;
    assert.deepEqual([band.x, band.y, band.width, band.height], [x, y, width, height]);
    assert.equal(band.color, 0x6f6f6f);
    assert.equal(band.alpha, strength / 100);
    assert.equal(band.style.borderRadius, '15px');
    assert.equal(band.style.clipPath, undefined);
  }
});

test('带贯通挖空的圆角带拆成互不接触的左右外圆角端帽', () => {
  // 队伍装备页：(516, 136, 341, 101) 被中央立绘槽 (623, 124, 127, 114) 纵向贯通切开。
  const surface = new Surface();
  drawRoundBand(surface as never, 516, 136, 341, 101, 50, { x: 623, y: 124, width: 127, height: 114 });
  assert.equal(surface.images.length, 0);
  assert.equal(surface.rects.length, 2);
  const [left, right] = surface.rects;
  assert.deepEqual([left.x, left.y, left.width, left.height], [516, 136, 107, 101]);
  assert.equal(left.style.borderRadius, '15px 0 0 15px');
  assert.deepEqual([right.x, right.y, right.width, right.height], [750, 136, 107, 101]);
  assert.equal(right.style.borderRadius, '0 15px 15px 0');
  assert.ok(left.x + left.width < right.x, '左右两段之间完整留出立绘挖空区，不接触无接缝');
});

test('带内部挖空的圆角带在单节点上用轴对齐 evenodd 路径挖空', () => {
  const surface = new Surface();
  drawRoundBand(surface as never, 100, 100, 200, 100, 50, { x: 140, y: 120, width: 80, height: 40 });
  assert.equal(surface.images.length, 0);
  assert.equal(surface.rects.length, 1);
  const [band] = surface.rects;
  assert.equal(band.style.borderRadius, '15px');
  assert.equal(
    band.style.clipPath,
    'polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 20px, 40px 20px, 40px 60px, 120px 60px, 120px 20px, 0 20px)',
  );
});

test('实心金边条与压暗圆角带正确处理退化尺寸与越界强度', () => {
  const surface = new Surface();
  drawSolidBorder(surface as never, 0, 0, 0, 53);
  drawSolidBorder(surface as never, 0, 0, 200, -1);
  drawRoundBand(surface as never, 0, 0, 100, 48, 0);
  drawRoundBand(surface as never, 0, 0, 100, 48, -20);
  drawRoundBand(surface as never, 0, 0, 0, 48, 50);
  assert.equal(surface.rects.length, 0, '非正尺寸或零强度不生成无效节点');

  drawRoundBand(surface as never, 10, 20, 80, 20, 150);
  assert.equal(surface.rects.length, 1);
  assert.equal(surface.rects[0]!.alpha, 1, '强度超过 100 夹紧到 1');
  assert.equal(surface.rects[0]!.style.borderRadius, '10px', '圆角半径不超过半高');
});
