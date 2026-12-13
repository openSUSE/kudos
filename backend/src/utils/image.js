// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

import fs from "fs";
import sharp from "sharp";

const dataUriCache = new Map();

/**
 * Convert SVG string → PNG buffer safely for Lambda.
 * Satori renders the card at CARD_WIDTH × CARD_HEIGHT; `scale` rasterises it
 * at a higher density so the result stays sharp on HiDPI/Retina screens.
 */
export async function svgToPng(svg, scale = 2) {
  const buffer = Buffer.from(svg);
  return await sharp(buffer, { density: 72 * scale })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/**
 * Load a local raster image (PNG) as a data URI, optionally downscaling it
 * first. Used to keep embedded assets in the generated SVG small — the full
 * 1024×1536 mascot would otherwise add ~900 KB of base64 per card.
 */
export async function imageToDataUri(filePath, { maxWidth } = {}) {
  if (!filePath || !fs.existsSync(filePath)) return null;

  const stat = fs.statSync(filePath);
  const cacheKey = `${filePath}:${stat.mtimeMs}:${maxWidth ?? "full"}`;
  if (dataUriCache.has(cacheKey)) return dataUriCache.get(cacheKey);

  let pipeline = sharp(filePath);
  if (maxWidth) {
    pipeline = pipeline.resize({ width: maxWidth, withoutEnlargement: true });
  }

  const bytes = await pipeline
    .png({ compressionLevel: 9, palette: true })
    .toBuffer();
  const dataUri = `data:image/png;base64,${bytes.toString("base64")}`;
  dataUriCache.set(cacheKey, dataUri);
  return dataUri;
}
