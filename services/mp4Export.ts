/**
 * MP4 export for Vector AI artwork.
 *
 * Encodes a "breathing" zoom animation of a single artwork frame using
 * WebCodecs (hardware-accelerated H.264) muxed by mediabunny.
 *
 * Why not ffmpeg.wasm (the previous implementation): synthesising 900 frames of
 * 1080x1080 with the `zoompan` filter and encoding them with libx264 inside a
 * single-threaded wasm build took minutes per export and required the page to
 * be cross-origin isolated (COEP) for SharedArrayBuffer. WebCodecs does the same
 * job with the browser's own encoder in seconds, needs no 32 MB wasm download,
 * and needs no special headers.
 *
 * The output spec matches the previous export exactly: 1080x1080, 15 s, 60 fps,
 * white background, artwork fitted inside an 8% margin, and the same
 * cosine-eased zoom from 1.0 to 1 + zoom (and back) across the clip.
 */
import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  getFirstEncodableVideoCodec,
  type VideoCodec,
} from 'mediabunny';

export const MP4_FRAME_SIZE = 1080;
export const MP4_FPS = 60;
export const MP4_SECONDS = 15;
export const MP4_BACKGROUND = '#ffffff';
export const MP4_PADDING_RATIO = 0.08;
export const MP4_ZOOM = 0.035;

/** Codecs tried in order; H.264 first for maximum player compatibility. */
const PREFERRED_CODECS: VideoCodec[] = ['avc', 'av1', 'vp9'];

export type DrawableImage = HTMLImageElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas;

export interface ZoomMp4Options {
  /** The artwork to animate. */
  image: DrawableImage;
  /** Intrinsic artwork width, used to fit it into the square frame. */
  artWidth: number;
  /** Intrinsic artwork height, used to fit it into the square frame. */
  artHeight: number;
  size?: number;
  fps?: number;
  seconds?: number;
  /** Peak zoom as a fraction, e.g. 0.035 = 3.5% larger at mid-clip. */
  zoom?: number;
  background?: string;
  paddingRatio?: number;
  /** Called with 0..1 after each encoded frame. */
  onProgress?: (fraction: number) => void;
}

export class Mp4UnsupportedError extends Error {
  constructor() {
    super(
      'This browser cannot encode video. MP4 export needs WebCodecs H.264 support — Chrome, Edge, Safari 16.4+, or Firefox 130+.'
    );
    this.name = 'Mp4UnsupportedError';
  }
}

/** Whether this browser can encode the export's frame size. */
export async function canEncodeExport(size: number = MP4_FRAME_SIZE): Promise<boolean> {
  const codec = await getFirstEncodableVideoCodec(PREFERRED_CODECS, { width: size, height: size });
  return codec !== null;
}

/**
 * Renders and encodes the zoom animation. Returns the finished MP4.
 * Frames are drawn and submitted one at a time, awaiting the muxer each pass so
 * encoder memory stays bounded regardless of clip length.
 */
export async function encodeZoomMp4(options: ZoomMp4Options): Promise<Blob> {
  const {
    image,
    artWidth,
    artHeight,
    size = MP4_FRAME_SIZE,
    fps = MP4_FPS,
    seconds = MP4_SECONDS,
    zoom = MP4_ZOOM,
    background = MP4_BACKGROUND,
    paddingRatio = MP4_PADDING_RATIO,
    onProgress,
  } = options;

  const codec = await getFirstEncodableVideoCodec(PREFERRED_CODECS, { width: size, height: size });
  if (!codec) {
    throw new Mp4UnsupportedError();
  }

  // Fit the artwork inside the square frame exactly as the PNG export does.
  const padding = Math.round(size * paddingRatio);
  const maxArtSize = size - padding * 2;
  const fit = Math.min(maxArtSize / artWidth, maxArtSize / artHeight);
  const drawWidth = artWidth * fit;
  const drawHeight = artHeight * fit;
  const drawX = (size - drawWidth) / 2;
  const drawY = (size - drawHeight) / 2;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) {
    throw new Mp4UnsupportedError();
  }

  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target,
  });
  const source = new CanvasSource(canvas, {
    codec,
    quality: QUALITY_HIGH,
    keyFrameInterval: 2,
  });
  output.addVideoTrack(source, { frameRate: fps });

  await output.start();

  const totalFrames = Math.max(1, Math.round(fps * seconds));
  const frameDuration = 1 / fps;

  try {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      // Same easing as the previous ffmpeg filter:
      //   z = 1 + zoom * (1 - cos(2*PI*on/(fps*seconds))) / 2
      const scale = 1 + (zoom * (1 - Math.cos((2 * Math.PI * frame) / totalFrames))) / 2;

      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = background;
      context.fillRect(0, 0, size, size);
      if (scale !== 1) {
        context.translate(size / 2, size / 2);
        context.scale(scale, scale);
        context.translate(-size / 2, -size / 2);
      }
      context.drawImage(image, drawX, drawY, drawWidth, drawHeight);

      await source.add(frame * frameDuration, frameDuration);
      onProgress?.((frame + 1) / totalFrames);
    }
    await output.finalize();
  } finally {
    // Releases the encoder and any pending frames even if a frame threw.
    if (output.state !== 'finalized') {
      await output.cancel().catch(() => undefined);
    }
  }

  const buffer = target.buffer;
  if (!buffer) {
    throw new Error('MP4 encoding produced no data.');
  }
  return new Blob([buffer], { type: 'video/mp4' });
}
