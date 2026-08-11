/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { GoogleGenAI } from "@google/genai";
import { AspectRatio, ASPECT_RATIO_CONFIG } from "../types";

export interface ReferenceFile {
  type: 'image' | 'text' | 'pdf';
  mimeType: string;
  data: string; // base64 for image/pdf, raw string for text
}

export interface PreviousSvgContext {
  prompt: string;
  content: string;
}

// ── Style Reference Preamble ───────────────────────────────────────────────────
// Injected before any reference images when a style is selected.
// Instructs Gemini to treat the images as visual style context ONLY —
// no objects, figures, places, or compositions may be reproduced.

export const STYLE_REFERENCE_PREAMBLE = `
╔══════════════════════════════════════════════════════════════╗
║              STYLE REFERENCE — READ THIS FIRST              ║
╚══════════════════════════════════════════════════════════════╝

The images that follow are provided as VISUAL STYLE REFERENCES ONLY.

Your sole task is to analyze HOW these works are made — the visual
language — not WHAT they depict.

EXTRACT and apply from these references:
  • Color palette — hue temperature, saturation level, tonal range
  • Line quality — weight, precision, character, edge treatment
  • Rendering technique — washes, hatching, flat fills, crosshatching,
    stippling, impasto, wet-on-wet, glazing, layering, etc.
  • Light and shadow — contrast level, diffusion, directionality
  • Texture and surface — smooth, granular, gestural, linear, organic
  • Compositional sensibility — rhythm, balance, use of negative space
  • Tonal mood — warmth, restraint, dynamism, delicacy, whimsy

STRICTLY FORBIDDEN — do NOT reproduce from these images:
  ✗ Any specific person, figure, face, portrait, or character depicted
  ✗ Any animal or creature shown in the reference images
  ✗ Any specific object, prop, tool, or artifact from the references
  ✗ Any building, architecture, landscape, or location depicted
  ✗ Any scene, composition, or spatial arrangement from the references
  ✗ Any text, lettering, symbols, or graphic marks shown
  ✗ Any color block or shape tied to specific depicted content

Think of yourself as a master artist who has deeply studied these works
to internalize a visual language — and is now applying that language
to a completely different, original, unrelated subject of their own.

The subject matter of your output is defined SOLELY by the generation
prompt below. The reference images inform ONLY the stylistic treatment.
══════════════════════════════════════════════════════════════════
`;

// ── Text Generation ────────────────────────────────────────────────────────────

/**
 * Generates plain text content using the Gemini API.
 * Useful for short prompts, descriptions, or refining user text.
 */
export const generateTextWithGemini = async (
  apiKey: string,
  prompt: string,
  systemInstruction?: string
): Promise<string> => {
  if (!apiKey) {
    throw new Error("No Gemini API key provided. Please add your API key in settings.");
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    
    const response = await ai.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: { parts: [{ text: prompt }] },
      config: {
        systemInstruction: systemInstruction || "You are a helpful assistant.",
        temperature: 0.7,
      },
    });

    return response.text || '';
  } catch (error: any) {
    console.error("Gemini Text Generation Error:", error);
    throw new Error(error.message || "Failed to generate text.");
  }
};

const isUnavailableModelError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('NOT_FOUND') ||
    message.includes('is not found') ||
    message.includes('not supported') ||
    message.includes('PERMISSION_DENIED') ||
    message.includes('permission denied');
};

const extractSvg = (rawText: string) => {
  const svgMatch = rawText.match(/<svg[\s\S]*?<\/svg>/i);
  if (svgMatch?.[0]) return svgMatch[0];
  return rawText.replace(/```xml/g, '').replace(/```svg/g, '').replace(/```/g, '').trim();
};

const isValidSvgMarkup = (svg: string) => {
  if (!svg.toLowerCase().includes('<svg')) return false;
  const parser = new DOMParser();
  const svgDoc = parser.parseFromString(svg, 'image/svg+xml');
  const parserError = svgDoc.querySelector('parsererror');
  return !parserError && svgDoc.documentElement.tagName.toLowerCase() === 'svg';
};

const randomIndex = (length: number) => {
  if (length <= 0) return 0;
  if (typeof crypto !== 'undefined' && 'getRandomValues' in crypto) {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return values[0] % length;
  }
  return Math.floor(Math.random() * length);
};

const randomItem = <T,>(items: T[]) => items[randomIndex(items.length)];

const COMPOSITION_SEEDS = [
  'asymmetric diagonal composition with strong negative space',
  'center-weighted emblematic composition with layered depth',
  'wide environmental composition with foreground, middle ground, and background',
  'cropped close-up composition focused on tactile details',
  'radial composition with orbiting secondary forms',
  'modular grid composition with varied scale relationships',
  'low-angle cinematic composition with a clear silhouette',
  'quiet editorial composition with sparse supporting elements',
];

const PALETTE_SEEDS = [
  'restrained two-color palette with one sharp accent',
  'warm/cool contrast palette with muted midtones',
  'high-key bright palette with crisp shadows',
  'deep nocturne palette with luminous accents',
  'earthy natural palette with desaturated highlights',
  'poster-like palette with flat confident color blocks',
  'soft atmospheric palette with subtle gradients',
  'technical blueprint palette with precise contrast',
];

const CONSTRUCTION_SEEDS = [
  'build forms from simple geometric primitives and clean masks',
  'build forms from flowing organic paths and layered transparencies',
  'build forms from precise linework, hatching, and controlled fills',
  'build forms from chunky silhouette shapes and minimal detail',
  'build forms from nested symbols, patterns, and repeated micro-shapes',
  'build forms from dimensional gradients and cast-shadow groups',
  'build forms from cut-paper layers with visible overlaps',
  'build forms from diagrammatic shapes and annotation-like structure',
];

const MAX_PREVIOUS_SVG_CONTEXT_CHARS = 24_000;

const generateSvgCode = async (
  ai: GoogleGenAI,
  prompt: string,
  reference: ReferenceFile | undefined,
  referenceUrl: string | undefined,
  spacePrompt: string | undefined,
  spaceKnowledge: any[] | undefined,
  styleReferences: ReferenceFile[] | undefined,
  aspectRatio: AspectRatio,
  requireAnimation: boolean,
  previousSvgContext?: PreviousSvgContext
) => {
  const { width, height } = ASPECT_RATIO_CONFIG[aspectRatio];
  const requestId =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const compositionSeed = randomItem(COMPOSITION_SEEDS);
  const paletteSeed = randomItem(PALETTE_SEEDS);
  const constructionSeed = randomItem(CONSTRUCTION_SEEDS);
  const systemPrompt = `
You are a world-class SVG illustrator and, when requested, SVG animation engineer.
Return ONLY raw SVG markup. Do not wrap it in markdown. Do not include explanatory text.

Session isolation:
- Treat every request as a completely fresh, standalone commission.
- No previous artwork, preview, history item, or app-session output is part of this request.
- Do not continue a visual series or preserve continuity unless the user's current prompt explicitly asks for a sequel/remix.
- The current prompt and explicit references below are the complete context; infer nothing from earlier generations.

Canvas:
- Include viewBox="0 0 ${width} ${height}".
- Use width="${width}" and height="${height}".
- Keep the SVG self-contained: no external images, no external CSS, no scripts.

Visual quality:
- Use thoughtful pathing, gradients, masks, filters, groups, and named classes where useful.
- Prefer clean vector construction over traced bitmap-like noise.
- Make the subject match the user's prompt, not prior examples.

${requireAnimation ? `
Animation requirements:
- The output MUST be an animated SVG.
- Include visible, looping animation using embedded <style> @keyframes and/or SVG SMIL elements such as <animate> and <animateTransform>.
- Animate at least two meaningful visual elements.
- Keep animation smooth, tasteful, and browser-compatible.
- Do not use JavaScript.
- Add transform-box/transform-origin or SVG transform attributes where needed so motion renders correctly.
` : `
Static SVG requirements:
- Do not include animation elements, CSS keyframes, or motion effects.
- Produce a normal static SVG illustration.
`}

${spacePrompt ? `Additional guidance for this Space: ${spacePrompt}` : ''}
`;

  const parts: any[] = [];

  if (styleReferences && styleReferences.length > 0) {
    parts.push({ text: STYLE_REFERENCE_PREAMBLE });
    for (const ref of styleReferences) {
      parts.push({ inlineData: { mimeType: ref.mimeType, data: ref.data } });
    }
    parts.push({ text: '\nGENERATION PROMPT (apply the style from the images above to this subject only):\n' });
  }

  parts.push({
    text: `Fresh request ID: ${requestId}
Creative variance for this request:
- Composition bias: ${compositionSeed}
- Palette bias: ${paletteSeed}
- Vector construction bias: ${constructionSeed}

Create ${requireAnimation ? 'an animated' : 'a'} SVG for this prompt:
${prompt}

Before writing SVG, internally choose a subject-specific composition, palette, symbol vocabulary, and object construction strategy. If the user's prompt conflicts with any variance bias above, follow the user's prompt. Do not mention that planning; output only SVG.`
  });

  if (referenceUrl) {
    parts.push({ text: `\nReference URL for visual context: ${referenceUrl}` });
  }

  if (spaceKnowledge && spaceKnowledge.length > 0) {
    parts.push({ text: "\nAdditional reference knowledge from the current Space:" });
    for (const item of spaceKnowledge) {
      if (item.type === 'url') {
        parts.push({ text: `- Reference URL: ${item.value}` });
      } else if (item.type === 'file') {
        if (typeof item.value === 'string' && item.value.startsWith('data:')) {
          const [header, data] = item.value.split(',');
          const mimeType = header.split(':')[1]?.split(';')[0];
          if (mimeType && data) {
            parts.push({ inlineData: { mimeType, data } });
          }
        } else {
          parts.push({ text: `- Reference File (${item.name || 'untitled'}): ${item.value}` });
        }
      }
    }
  }

  if (reference) {
    if (reference.type === 'image' || reference.type === 'pdf') {
      parts.push({ inlineData: { mimeType: reference.mimeType, data: reference.data } });
      parts.push({ text: "\nUse the attached file as additional visual reference while still creating original SVG markup." });
    } else if (reference.type === 'text') {
      parts.push({ text: `\nAdditional text reference:\n${reference.data}` });
    }
  }

  if (previousSvgContext) {
    const previousSvg = previousSvgContext.content.length > MAX_PREVIOUS_SVG_CONTEXT_CHARS
      ? `${previousSvgContext.content.slice(0, MAX_PREVIOUS_SVG_CONTEXT_CHARS)}\n<!-- Previous SVG truncated for context. -->`
      : previousSvgContext.content;

    parts.push({
      text: `\nThe user explicitly enabled "Use previous result" for this request. Only because that toggle is enabled, use the following prior prompt and SVG as continuity/remix context. Do not use prior context unless it is shown here.

Previous prompt:
${previousSvgContext.prompt}

Previous SVG:
${previousSvg}`
    });
  }

  const models = [
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash-mini',
    'gemini-3.1-pro',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
  ];
  const errors: string[] = [];

  for (const model of models) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          systemInstruction: systemPrompt,
          temperature: requireAnimation ? 0.65 : 0.85,
          topP: 0.95,
          maxOutputTokens: 16000,
        },
      });

      const svg = extractSvg(response.text || '');
      if (isValidSvgMarkup(svg)) return svg;

      errors.push(`${model}: returned invalid SVG markup.`);
      continue;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${model}: ${message}`);
      if (!isUnavailableModelError(error)) {
        throw error;
      }
    }
  }

  throw new Error(`No supported SVG code-generation model was available. ${errors.join(' | ')}`);
};

// ── SVG Generation ─────────────────────────────────────────────────────────────

/**
 * Generates an SVG string based on the user's prompt.
 * When styleReferences are provided, they are prepended as multimodal style-
 * context parts — the model is instructed to extract visual style only, never
 * reproduce depicted subjects.
 */
export const generateSvgFromPrompt = async (
  apiKey: string,
  prompt: string,
  reference?: ReferenceFile,
  referenceUrl?: string,
  spacePrompt?: string,
  spaceKnowledge?: any[],
  styleReferences?: ReferenceFile[],
  aspectRatio: AspectRatio = 'square',
  animated: boolean = false,
  previousSvgContext?: PreviousSvgContext
): Promise<string> => {
  if (!apiKey) {
    throw new Error("No Gemini API key provided. Please add your API key in settings.");
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    return await generateSvgCode(
      ai,
      prompt,
      reference,
      referenceUrl,
      spacePrompt,
      spaceKnowledge,
      styleReferences,
      aspectRatio,
      animated,
      previousSvgContext
    );

  } catch (error: any) {
    if (error.message?.includes('API_KEY_INVALID') || error.message?.includes('API key not valid')) {
      throw new Error("Your Gemini API key is invalid. Please check it in your settings.");
    }
    if (error.message?.includes('PERMISSION_DENIED')) {
      throw new Error("API key permission denied. Make sure your key has access to the Gemini API.");
    }
    if (error.message?.includes('RESOURCE_EXHAUSTED') || error.message?.includes('quota')) {
      throw new Error("Your API quota has been exceeded.");
    }
    console.error("API Error:", error);
    throw new Error(error.message || "Failed to generate SVG.");
  }
};
