/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

import React, { useEffect, useRef, useState } from 'react';
import { GeneratedSvg, Space } from '../types';
import { Bookmark, CheckCircle2, Download, Loader2, Video, X, Copy, Check } from 'lucide-react';

interface SvgPreviewProps {
  data: GeneratedSvg | null;
  selectedSpace?: Space | null;
  onSaveToSpace?: (svgId: string, spaceId: string) => void;
  onDelete?: (svgId: string) => void;
  onKeep?: (svgId: string) => void;
}

export const SvgPreview: React.FC<SvgPreviewProps> = ({ data, selectedSpace, onSaveToSpace, onDelete, onKeep }) => {
  const [copied, setCopied] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [isSavedToSpace, setIsSavedToSpace] = useState(false);
  const [isDownloadingPng, setIsDownloadingPng] = useState(false);
  const [isExportingMp4, setIsExportingMp4] = useState(false);
  const [pngError, setPngError] = useState<string | null>(null);
  const [mp4Error, setMp4Error] = useState<string | null>(null);
  const [mp4Status, setMp4Status] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const ffmpegRef = useRef<import('@ffmpeg/ffmpeg').FFmpeg | null>(null);
  const ffmpegLogRef = useRef('');

  // Reset copied state when data changes
  useEffect(() => {
    setCopied(false);
    setCopiedPrompt(false);
    setShowCode(false);
    setIsSavedToSpace(data?.spaceId ? true : false);
    setPngError(null);
    setMp4Error(null);
    setMp4Status(null);

  }, [data]);

  if (!data) return null;

  const handleSaveToSpace = () => {
    if (selectedSpace && onSaveToSpace) {
      onSaveToSpace(data.id, selectedSpace.id);
      setIsSavedToSpace(true);
    }
  };

  const downloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDownloadSvg = () => {
    downloadBlob(
      new Blob([data.content], { type: 'image/svg+xml;charset=utf-8' }),
      `vectorcraft-${data.id}.svg`
    );
  };

  const getSvgDimensions = (svgText: string) => {
    const fallback = { width: 1024, height: 1024 };
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const svg = doc.documentElement;
    if (!svg || svg.tagName.toLowerCase() !== 'svg') return fallback;

    const parseLength = (value: string | null) => {
      if (!value || value.includes('%')) return null;
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };

    const width = parseLength(svg.getAttribute('width'));
    const height = parseLength(svg.getAttribute('height'));
    if (width && height) return { width, height };

    const viewBox = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
    if (viewBox && viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0) {
      return { width: width || viewBox[2], height: height || viewBox[3] };
    }

    return fallback;
  };

  const prepareSvgForPngExport = (svgText: string, width: number, height: number) => {
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const svg = doc.documentElement;
    if (!svg || svg.tagName.toLowerCase() !== 'svg') return svgText;

    if (!svg.getAttribute('xmlns')) {
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    }
    if (!svg.getAttribute('viewBox')) {
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    }
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));

    return new XMLSerializer().serializeToString(svg);
  };

  const loadImage = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not load SVG for export.'));
    image.src = url;
  });

  const canvasToBlob = (canvas: HTMLCanvasElement, type: string) => (
    new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Could not render export file.'));
        }
      }, type);
    })
  );

  const drawImageToSquareCanvas = (
    context: CanvasRenderingContext2D,
    image: HTMLImageElement,
    width: number,
    height: number,
    canvasSize: number
  ) => {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvasSize, canvasSize);

    const padding = Math.round(canvasSize * 0.08);
    const maxSize = canvasSize - padding * 2;
    const scale = Math.min(maxSize / width, maxSize / height);
    const drawWidth = width * scale;
    const drawHeight = height * scale;
    const x = (canvasSize - drawWidth) / 2;
    const y = (canvasSize - drawHeight) / 2;

    context.drawImage(image, x, y, drawWidth, drawHeight);
  };

  const loadFfmpeg = async () => {
    if (ffmpegRef.current?.loaded) {
      return ffmpegRef.current;
    }

    setMp4Status('Loading video encoder...');

    const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
      import('@ffmpeg/ffmpeg'),
      import('@ffmpeg/util'),
    ]);
    const ffmpeg = ffmpegRef.current || new FFmpeg();
    ffmpegRef.current = ffmpeg;

    ffmpeg.on('log', ({ message }) => {
      ffmpegLogRef.current = message;
      console.debug('[ffmpeg]', message);
    });

    ffmpeg.on('progress', ({ progress }) => {
      const percent = Math.min(100, Math.max(0, Math.round(progress * 100)));
      setMp4Status(percent > 0 ? `Encoding MP4 ${percent}%...` : 'Encoding MP4...');
    });

    const coreURL = `${window.location.origin}${import.meta.env.BASE_URL}vendor/ffmpeg/ffmpeg-core.js`;
    const wasmURL = `${window.location.origin}${import.meta.env.BASE_URL}vendor/ffmpeg/ffmpeg-core.wasm`;

    await ffmpeg.load({
      coreURL: await toBlobURL(coreURL, 'text/javascript'),
      wasmURL: await toBlobURL(wasmURL, 'application/wasm'),
    });

    return ffmpeg;
  };

  const handleDownloadPng = async () => {
    setIsDownloadingPng(true);
    setPngError(null);

    const { width, height } = getSvgDimensions(data.content);
    const exportScale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * exportScale);
    canvas.height = Math.round(height * exportScale);

    const context = canvas.getContext('2d');
    if (!context) {
      setIsDownloadingPng(false);
      setPngError('PNG export is not supported in this browser.');
      return;
    }

    const exportSvg = prepareSvgForPngExport(data.content, width, height);
    const svgUrl = URL.createObjectURL(new Blob([exportSvg], { type: 'image/svg+xml;charset=utf-8' }));

    try {
      const image = await loadImage(svgUrl);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      const pngBlob = await canvasToBlob(canvas, 'image/png');

      downloadBlob(pngBlob, `vectorcraft-${data.id}.png`);
    } catch (error) {
      console.error('PNG export failed:', error);
      setPngError(error instanceof Error ? error.message : 'PNG export failed.');
    } finally {
      URL.revokeObjectURL(svgUrl);
      setIsDownloadingPng(false);
    }
  };

  const handleDownloadMp4 = async () => {
    setIsExportingMp4(true);
    setMp4Error(null);
    setMp4Status('Preparing 1080x1080 frame...');

    const canvasSize = 1080;
    const fps = 60;
    const { width, height } = getSvgDimensions(data.content);
    const canvas = document.createElement('canvas');
    canvas.width = canvasSize;
    canvas.height = canvasSize;

    const context = canvas.getContext('2d');
    if (!context) {
      setIsExportingMp4(false);
      setMp4Error('MP4 export is not supported in this browser.');
      return;
    }

    const exportSvg = prepareSvgForPngExport(data.content, width, height);
    const svgUrl = URL.createObjectURL(new Blob([exportSvg], { type: 'image/svg+xml;charset=utf-8' }));
    const inputName = `vectorcraft-${data.id}.png`;
    const outputName = `vectorcraft-${data.id}.mp4`;

    try {
      const image = await loadImage(svgUrl);
      drawImageToSquareCanvas(context, image, width, height, canvasSize);
      const frameBlob = await canvasToBlob(canvas, 'image/png');
      const [{ fetchFile }, ffmpeg] = await Promise.all([
        import('@ffmpeg/util'),
        loadFfmpeg(),
      ]);

      setMp4Status('Encoding MP4...');
      await ffmpeg.writeFile(inputName, await fetchFile(frameBlob));
      const zoomExitCode = await ffmpeg.exec([
        '-loop', '1',
        '-framerate', String(fps),
        '-i', inputName,
        '-vf', `zoompan=z='1+0.035*(1-cos(2*PI*on/${fps * 15}))/2':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${fps * 15}:s=${canvasSize}x${canvasSize}:fps=${fps},format=yuv420p`,
        '-frames:v', String(fps * 15),
        '-r', String(fps),
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '18',
        '-movflags', '+faststart',
        outputName,
      ]);

      if (zoomExitCode !== 0) {
        setMp4Status('Retrying MP4 export without motion effect...');
        await ffmpeg.deleteFile(outputName).catch(() => false);

        const fallbackExitCode = await ffmpeg.exec([
          '-loop', '1',
          '-framerate', '30',
          '-i', inputName,
          '-t', '15',
          '-vf', `scale=${canvasSize}:${canvasSize},format=yuv420p`,
          '-r', '30',
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-crf', '22',
          '-movflags', '+faststart',
          outputName,
        ]);

        if (fallbackExitCode !== 0) {
          throw new Error(`MP4 encoding failed. Last FFmpeg log: ${ffmpegLogRef.current || 'No encoder log available.'}`);
        }
      }

      const output = await ffmpeg.readFile(outputName);
      const mp4Blob = new Blob([output], { type: 'video/mp4' });
      downloadBlob(mp4Blob, `vectorcraft-${data.id}-1080x1080-15s-60fps.mp4`);

      await Promise.all([
        ffmpeg.deleteFile(inputName).catch(() => false),
        ffmpeg.deleteFile(outputName).catch(() => false),
      ]);
    } catch (error) {
      console.error('MP4 export failed:', error);
      setMp4Error(error instanceof Error ? error.message : 'MP4 export failed.');
    } finally {
      URL.revokeObjectURL(svgUrl);
      setIsExportingMp4(false);
      setMp4Status(null);
    }
  };

  const handleCopyCode = () => {
    navigator.clipboard.writeText(data.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCopyPrompt = () => {
    navigator.clipboard.writeText(data.prompt);
    setCopiedPrompt(true);
    setTimeout(() => setCopiedPrompt(false), 2000);
  };

  return (
    <div className="w-full max-w-4xl mx-auto mt-12 px-4 animate-in fade-in slide-in-from-bottom-8 duration-700">
      <div className="bg-base-900 border border-white/10 rounded-2xl overflow-hidden shadow-2xl">
        {/* Toolbar */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 bg-base-800/50">
          <h3 className="text-sm font-medium text-base-300 truncate max-w-[150px] sm:max-w-xs">
            Result: <span className="text-base-500">"{data.prompt}"</span>
          </h3>
          <div className="flex flex-wrap justify-end gap-2">
            {selectedSpace && !isSavedToSpace && (
              <button
                onClick={handleSaveToSpace}
                className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-brand-400 bg-brand-400/10 border border-brand-400/20 rounded-lg hover:bg-brand-400/20 transition-colors shadow-sm"
              >
                <Bookmark size={18} />
                <span className="hidden sm:inline">Save to {selectedSpace.title}</span>
              </button>
            )}
            {isSavedToSpace && (
              <div className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-brand-400 bg-brand-400/5 border border-brand-400/10 rounded-lg">
                <CheckCircle2 size={18} />
                <span className="hidden sm:inline">Saved to Space</span>
              </div>
            )}

            <button
              onClick={() => onDelete?.(data.id)}
              className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-red-400 bg-red-400/10 border border-red-400/20 rounded-lg hover:bg-red-400/20 transition-colors shadow-sm"
            >
              <X size={18} />
              <span className="hidden sm:inline">Delete</span>
            </button>
            <button
              onClick={() => onKeep?.(data.id)}
              className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-green-400 bg-green-400/10 border border-green-400/20 rounded-lg hover:bg-green-400/20 transition-colors shadow-sm"
            >
              <Check size={18} />
              <span className="hidden sm:inline">Keep</span>
            </button>
            <button
              onClick={handleDownloadSvg}
              className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-base-900 bg-white rounded-lg hover:bg-base-200 transition-colors shadow-sm"
              title="Download SVG"
            >
              <Download size={18} />
              <span className="hidden sm:inline">SVG</span>
            </button>
            <button
              onClick={handleDownloadPng}
              disabled={isDownloadingPng || isExportingMp4}
              className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-base-900 bg-white rounded-lg hover:bg-base-200 transition-colors shadow-sm disabled:opacity-60 disabled:cursor-wait"
              title="Download PNG"
            >
              {isDownloadingPng ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
              <span className="hidden sm:inline">PNG</span>
            </button>
            <button
              onClick={handleDownloadMp4}
              disabled={isExportingMp4 || isDownloadingPng}
              className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-base-900 bg-white rounded-lg hover:bg-base-200 transition-colors shadow-sm disabled:opacity-60 disabled:cursor-wait"
              title="Download animated 15 second MP4 at 60 FPS, 1080x1080"
            >
              {isExportingMp4 ? <Loader2 size={18} className="animate-spin" /> : <Video size={18} />}
              <span className="hidden sm:inline">{isExportingMp4 ? 'MP4...' : 'MP4 15s'}</span>
            </button>

          </div>
        </div>

        {pngError && (
          <div className="px-4 py-2 bg-red-500/10 border-b border-red-500/20 text-xs text-red-300">
            {pngError}
          </div>
        )}

        {mp4Error && (
          <div className="px-4 py-2 bg-red-500/10 border-b border-red-500/20 text-xs text-red-300">
            {mp4Error}
          </div>
        )}

        {mp4Status && (
          <div className="px-4 py-2 bg-[#00A2FD]/10 border-b border-[#00A2FD]/20 text-xs text-[#00A2FD]">
            {mp4Status}
          </div>
        )}

        {/* Canvas Area */}
        <div className="p-8 flex items-center justify-center bg-[#101A28] min-h-[400px] relative">
          {showCode ? (
            <div className="w-full max-w-4xl h-full max-h-[500px] overflow-auto bg-base-950 rounded-xl border border-white/10 p-4 relative text-left">
              <div className="sticky top-0 flex justify-end mb-2">
                <button
                  onClick={handleCopyCode}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-base-300 bg-base-800 hover:bg-base-700 hover:text-white rounded-lg transition-colors shadow-sm border border-white/5"
                >
                  {copied ? (
                    <><Check size={14} className="text-green-400" /> Copied!</>
                  ) : (
                    <><Copy size={14} /> Copy Code</>
                  )}
                </button>
              </div>
              <pre className="text-sm text-base-400 font-mono whitespace-pre-wrap break-all">
                <code>{data.content}</code>
              </pre>
            </div>
          ) : (
            <>
              <div className="absolute top-4 right-4">
                <button
                  onClick={handleCopyCode}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-base-300 bg-base-800/50 hover:bg-base-700 hover:text-white rounded-lg transition-colors shadow-sm border border-white/5 backdrop-blur-sm"
                  title="Copy SVG Code"
                >
                  {copied ? (
                    <><Check size={14} className="text-green-400" /> Copied!</>
                  ) : (
                    <><Copy size={14} /> Copy SVG</>
                  )}
                </button>
              </div>
              <div 
                ref={containerRef}
                className="w-full max-w-[512px] h-auto transition-all duration-500 transform hover:scale-[1.02] filter drop-shadow-2xl"
                dangerouslySetInnerHTML={{ __html: data.content }} 
              />
            </>
          )}
        </div>
        
        {/* Metadata Footer */}
        <div className="p-6 bg-base-900 border-t border-white/10 flex flex-col sm:flex-row sm:items-start justify-between gap-6">
          <div className="flex-1">
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-bold text-base-500 uppercase tracking-widest flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-brand-500"></span>
                Prompt Used
              </h4>
              <button
                onClick={handleCopyPrompt}
                className="flex items-center gap-1 text-xs font-medium text-base-400 hover:text-white transition-colors"
                title="Copy Prompt"
              >
                {copiedPrompt ? (
                  <><Check size={14} className="text-green-400" /> Copied</>
                ) : (
                  <><Copy size={14} /> Copy</>
                )}
              </button>
            </div>
            <p className="text-sm text-base-300 leading-relaxed bg-base-950/50 p-3 rounded-lg border border-white/5">{data.prompt}</p>
          </div>
          <div className="sm:text-right shrink-0">
            <h4 className="text-xs font-bold text-base-500 uppercase tracking-widest mb-2">Generated On</h4>
            <p className="text-sm text-base-400 font-mono bg-base-950/50 p-3 rounded-lg border border-white/5">
              {new Date(data.timestamp).toLocaleDateString()} <span className="text-base-600 mx-1">•</span> {new Date(data.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
