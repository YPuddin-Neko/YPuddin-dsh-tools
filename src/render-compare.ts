import { Buffer } from 'node:buffer'
import { PNG } from 'pngjs'

const MAX_PIXELS = 12_000_000
export const MAX_RENDER_BYTES = 12 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

type Frame = { width: number; height: number; data: Uint8Array }
type Bounds = { left: number; top: number; right: number; bottom: number }
type Crop = { x: number; y: number; width: number; height: number }
const PREVIEW_MAX_SIDE = 384
const PREVIEW_PADDING = 16
const PREVIEW_GUTTER = 8
const newBounds = (): Bounds => ({ left: Infinity, top: Infinity, right: -1, bottom: -1 })
function addPoint(b: Bounds, x: number, y: number): void {
  if (x < b.left) b.left = x
  if (y < b.top) b.top = y
  if (x > b.right) b.right = x
  if (y > b.bottom) b.bottom = y
}
const box = (b: Bounds) => b.right < 0
  ? null : { x: b.left, y: b.top, width: b.right - b.left + 1, height: b.bottom - b.top + 1 }
const percent = (n: number, d: number) => Math.round(n * 100_000 / d) / 1000

function decodePng(data: Uint8Array): Frame {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)
    || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('请选择有效的 PNG 渲染图。')
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (bytes.length > MAX_RENDER_BYTES || width === 0 || height === 0 || width * height > MAX_PIXELS) {
    throw new Error('PNG 超出 12 MiB 或 1200 万像素；请先裁切渲染区域。')
  }
  if (bytes[28] !== 0) throw new Error('请把交错 PNG 导出为普通 PNG 后再比对。')
  try { return PNG.sync.read(bytes, { checkCRC: true }) }
  catch { throw new Error('PNG 解码失败；请检查文件是否完整。') }
}

function makePreview(before: Frame, after: Frame, change: Crop) {
  const x = Math.max(0, change.x - PREVIEW_PADDING)
  const y = Math.max(0, change.y - PREVIEW_PADDING)
  const cropWidth = Math.min(after.width, change.x + change.width + PREVIEW_PADDING) - x
  const cropHeight = Math.min(after.height, change.y + change.height + PREVIEW_PADDING) - y
  const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(cropWidth, cropHeight))
  const panelWidth = Math.max(1, Math.round(cropWidth * scale))
  const panelHeight = Math.max(1, Math.round(cropHeight * scale))
  const png = new PNG({ width: panelWidth * 2 + PREVIEW_GUTTER, height: panelHeight })
  for (let dy = 0; dy < panelHeight; dy++) {
    for (let dx = 0; dx < png.width; dx++) {
      const out = (dy * png.width + dx) * 4
      if (dx >= panelWidth && dx < panelWidth + PREVIEW_GUTTER) {
        png.data.set([96, 96, 96, 255], out)
        continue
      }
      const left = dx < panelWidth
      const column = left ? dx : dx - panelWidth - PREVIEW_GUTTER
      const sx = x + Math.floor((column + 0.5) * cropWidth / panelWidth)
      const sy = y + Math.floor((dy + 0.5) * cropHeight / panelHeight)
      const src = (sy * after.width + sx) * 4
      png.data.set((left ? before : after).data.subarray(src, src + 4), out)
    }
  }
  return {
    bytes: PNG.sync.write(png),
    crop: { x, y, width: cropWidth, height: cropHeight },
    width: png.width, height: png.height,
  }
}

export function compareRenderPng(current: Uint8Array, reference: Uint8Array | undefined, threshold = 8) {
  return prepareRenderComparison(current, reference, threshold, false).report
}

export function prepareRenderComparison(
  current: Uint8Array, reference: Uint8Array | undefined, threshold = 8, wantPreview = false,
) {
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255) throw new Error('差异阈值需为 0–255 的整数。')
  const image = decodePng(current)
  const before = reference === undefined ? undefined : decodePng(reference)
  const { width, height, data } = image
  const count = width * height
  const comparable = before !== undefined && before.width === width && before.height === height
  const visibleBounds = newBounds(), priorBounds = newBounds(), differenceBounds = newBounds()
  let visible = 0, previousVisible = 0, changed = 0, newlyVisible = 0, newlyTransparent = 0
  const quadrants = [0, 0, 0, 0]
  const prior = comparable ? before.data : undefined
  for (let i = 0; i < count; i++) {
    const off = i * 4, x = i % width, y = Math.floor(i / width)
    const a = data[off + 3]!
    if (a > 0) { visible++; addPoint(visibleBounds, x, y) }
    if (!prior) continue
    const b = prior[off + 3]!
    if (b > 0) { previousVisible++; addPoint(priorBounds, x, y) }
    if (a > 0 && b === 0) newlyVisible++
    if (b > 0 && a === 0) newlyTransparent++
    // Compare premultiplied RGB so RGB stored under fully transparent pixels is ignored.
    const differs = Math.abs(a - b) > threshold
      || Math.abs(data[off]! * a - prior[off]! * b) > threshold * 255
      || Math.abs(data[off + 1]! * a - prior[off + 1]! * b) > threshold * 255
      || Math.abs(data[off + 2]! * a - prior[off + 2]! * b) > threshold * 255
    if (differs) {
      changed++
      addPoint(differenceBounds, x, y)
      const quadrant = (y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)
      quadrants[quadrant] = quadrants[quadrant]! + 1
    }
  }
  const changedBounds = box(differenceBounds)
  const report = {
    current: { width, height, visiblePixels: visible, visiblePercent: percent(visible, count), visibleBounds: box(visibleBounds) },
    reference: before === undefined ? null : { width: before.width, height: before.height },
    comparison: !comparable ? null : {
      threshold, changedPixels: changed, changedPercent: percent(changed, count), changedBounds,
      referenceVisiblePixels: previousVisible, referenceVisibleBounds: box(priorBounds), newlyVisible, newlyTransparent,
      changedQuadrants: { topLeft: quadrants[0], topRight: quadrants[1], bottomLeft: quadrants[2], bottomRight: quadrants[3] },
    },
    note: before !== undefined && !comparable ? '两张图尺寸不同，未比较像素；请用同一画布尺寸重新渲染。' : undefined,
  }
  const preview = wantPreview && comparable && changedBounds !== null ? makePreview(before, image, changedBounds) : undefined
  return { report, preview }
}
