/**
 * Facial Recognition by Geometric Landmarks
 * 
 * Uses face-api.js to extract 68 facial landmarks and compute
 * a 128-dimension face descriptor (geometric vector).
 * Comparison is done via euclidean distance — runs 100% in the browser.
 */
import * as faceapi from 'face-api.js';
import { Capacitor } from '@capacitor/core';

// No app iOS os modelos vão dentro do pacote (scripts/copy-face-models.mjs);
// no PWA o service worker guarda os da CDN após o primeiro uso.
const MODEL_URL = Capacitor.isNativePlatform()
  ? '/face-models'
  : 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';

let modelsLoaded = false;
let modelsLoadingPromise: Promise<void> | null = null;
let activeFaceBackend: string | null = null;

type FaceDescriptorPayload =
  | number[]
  | { descriptor?: number[] | null }
  | null
  | undefined;

type FaceApiTensorflowBackend = {
  getBackend?: () => string;
  ready?: () => Promise<void>;
  setBackend?: (backend: string) => Promise<boolean> | boolean;
};

function getFaceTensorflowBackend(): FaceApiTensorflowBackend | undefined {
  return (faceapi as typeof faceapi & { tf?: FaceApiTensorflowBackend }).tf;
}

function hasWebGLSupport(): boolean {
  if (typeof document === 'undefined') return false;

  try {
    const canvas = document.createElement('canvas');
    return ['webgl2', 'webgl', 'experimental-webgl'].some((contextName) =>
      Boolean((canvas.getContext as (contextId: string) => RenderingContext | null)(contextName))
    );
  } catch {
    return false;
  }
}

function getPreferredFaceBackends(preferredBackends: string[]): string[] {
  const supportsWebGL = hasWebGLSupport();
  const filtered = preferredBackends.filter((backend) => backend !== 'webgl' || supportsWebGL);
  return filtered.includes('cpu') ? filtered : [...filtered, 'cpu'];
}

async function ensureFaceBackend(preferredBackends: string[] = ['webgl', 'cpu']): Promise<string> {
  const tf = getFaceTensorflowBackend();
  if (!tf) {
    activeFaceBackend = 'unknown';
    return activeFaceBackend;
  }

  const orderedBackends = getPreferredFaceBackends(preferredBackends);

  const currentBackend = tf.getBackend?.();
  if (currentBackend) {
    try {
      if (currentBackend === 'webgl' && !hasWebGLSupport()) {
        throw new Error('WebGL indisponível neste dispositivo.');
      }

      await tf.ready?.();
      activeFaceBackend = currentBackend;
      return currentBackend;
    } catch (error) {
      activeFaceBackend = null;
      if (orderedBackends.length === 0) {
        throw error;
      }
    }
  }

  let lastError: unknown;

  for (const backend of orderedBackends) {
    try {
      const changed = await tf.setBackend?.(backend);
      if (changed === false) continue;

      await tf.ready?.();
      activeFaceBackend = tf.getBackend?.() || backend;
      return activeFaceBackend;
    } catch (error) {
      lastError = error;
    }
  }

  const fallbackBackend = tf.getBackend?.();
  if (fallbackBackend) {
    activeFaceBackend = fallbackBackend;
    return fallbackBackend;
  }

  throw lastError instanceof Error ? lastError : new Error('Nenhum backend facial disponível no navegador.');
}

async function switchFaceBackend(backend: string): Promise<boolean> {
  const tf = getFaceTensorflowBackend();
  if (!tf?.setBackend) return false;

  try {
    const changed = await tf.setBackend(backend);
    if (changed === false) return false;

    await tf.ready?.();
    activeFaceBackend = tf.getBackend?.() || backend;
    return true;
  } catch {
    return false;
  }
}

async function runFaceDetection(
  input: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): Promise<FaceDetectionResult | null> {
  const detection = await faceapi
    .detectSingleFace(input, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
    .withFaceLandmarks()
    .withFaceDescriptor();

  if (!detection) return null;

  const landmarks = detection.landmarks.positions.map(p => [p.x, p.y]);
  const descriptor = Array.from(detection.descriptor);
  const box = detection.detection.box;

  return {
    descriptor,
    landmarks,
    box: { x: box.x, y: box.y, width: box.width, height: box.height },
    confidence: detection.detection.score * 100,
  };
}

export async function loadFaceModels(): Promise<void> {
  if (modelsLoaded) return;
  if (modelsLoadingPromise) return modelsLoadingPromise;

  modelsLoadingPromise = (async () => {
    await ensureFaceBackend(getPreferredFaceBackends(['webgl', 'cpu']));
    await Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
    ]);
    modelsLoaded = true;
  })();

  try {
    await modelsLoadingPromise;
  } catch (error) {
    modelsLoadingPromise = null;
    throw error;
  }
}

export function areModelsLoaded(): boolean {
  return modelsLoaded;
}

export function getActiveFaceBackend(): string | null {
  return activeFaceBackend;
}

export interface FaceDetectionResult {
  descriptor: number[];          // 128-dim face descriptor
  landmarks: number[][];         // 68 landmark points [x,y]
  box: { x: number; y: number; width: number; height: number };
  confidence: number;
}

function normalizeFaceDescriptor(input: FaceDescriptorPayload): number[] {
  const source = Array.isArray(input)
    ? input
    : input && typeof input === 'object' && Array.isArray(input.descriptor)
      ? input.descriptor
      : [];

  return source
    .map((value) => (typeof value === 'number' ? value : Number(value)))
    .filter((value) => Number.isFinite(value));
}

function getFaceDistance(descriptor1: FaceDescriptorPayload, descriptor2: FaceDescriptorPayload): number | null {
  const normalizedDescriptor1 = normalizeFaceDescriptor(descriptor1);
  const normalizedDescriptor2 = normalizeFaceDescriptor(descriptor2);

  if (!normalizedDescriptor1.length || normalizedDescriptor1.length !== normalizedDescriptor2.length) {
    return null;
  }

  return faceapi.euclideanDistance(
    new Float32Array(normalizedDescriptor1),
    new Float32Array(normalizedDescriptor2)
  );
}

function scoreFromFaceDistance(distance: number): number {
  if (!Number.isFinite(distance) || distance < 0) return 0;

  if (distance <= 0.6) {
    return 100 - (distance / 0.6) * 40;
  }

  if (distance <= 1) {
    return 60 - ((distance - 0.6) / 0.4) * 60;
  }

  return 0;
}

function maxDistanceForThreshold(threshold: number): number {
  const safeThreshold = Math.max(0, Math.min(100, threshold));

  if (safeThreshold >= 60) {
    return ((100 - safeThreshold) / 40) * 0.6;
  }

  return 0.6 + ((60 - safeThreshold) / 60) * 0.4;
}

/**
 * Detect face from an HTMLVideoElement or HTMLImageElement and extract descriptor
 */
export async function detectFace(
  input: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): Promise<FaceDetectionResult | null> {
  await loadFaceModels();

  try {
    return await runFaceDetection(input);
  } catch (error) {
    const switchedToCpu = activeFaceBackend !== 'cpu' && await switchFaceBackend('cpu');
    if (!switchedToCpu) throw error;

    return runFaceDetection(input);
  }
}

/**
 * Compare two face descriptors using euclidean distance
 * Returns a similarity score 0-100 (100 = identical)
 */
export function compareFaces(descriptor1: number[], descriptor2: number[]): number {
  const distance = getFaceDistance(descriptor1, descriptor2);
  if (distance === null) return 0;

  const score = scoreFromFaceDistance(distance);
  return Math.round(score * 100) / 100;
}

/**
 * Check if two faces match based on a threshold
 */
export function facesMatch(descriptor1: number[], descriptor2: number[], threshold = 70): boolean {
  const distance = getFaceDistance(descriptor1, descriptor2);
  if (distance === null) return false;

  return distance <= maxDistanceForThreshold(threshold);
}

/**
 * Extract geometric measurements from landmarks for auditing
 */
export function extractGeometricProfile(landmarks: number[][]): Record<string, number> {
  if (landmarks.length < 68) return {};

  const dist = (a: number[], b: number[]) => 
    Math.sqrt(Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2));

  // Key measurements (ratios to normalize for distance)
  const eyeLeft = landmarks[36];
  const eyeRight = landmarks[45];
  const noseTip = landmarks[30];
  const mouthLeft = landmarks[48];
  const mouthRight = landmarks[54];
  const chinBottom = landmarks[8];
  const foreheadApprox = landmarks[27]; // between eyes top

  const interEyeDistance = dist(eyeLeft, eyeRight);

  return {
    eye_distance: interEyeDistance,
    nose_to_chin_ratio: dist(noseTip, chinBottom) / interEyeDistance,
    mouth_width_ratio: dist(mouthLeft, mouthRight) / interEyeDistance,
    face_height_ratio: dist(foreheadApprox, chinBottom) / interEyeDistance,
    nose_to_mouth_ratio: dist(noseTip, landmarks[62]) / interEyeDistance,
    left_eye_to_nose_ratio: dist(eyeLeft, noseTip) / interEyeDistance,
    right_eye_to_nose_ratio: dist(eyeRight, noseTip) / interEyeDistance,
  };
}

/**
 * Draw face landmarks on a canvas (for visual feedback)
 */
export function drawLandmarks(
  canvas: HTMLCanvasElement,
  landmarks: number[][],
  box: FaceDetectionResult['box']
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Draw bounding box
  ctx.strokeStyle = 'hsl(142, 76%, 36%)';
  ctx.lineWidth = 2;
  ctx.strokeRect(box.x, box.y, box.width, box.height);

  // Draw landmark points
  ctx.fillStyle = 'hsl(142, 76%, 36%)';
  landmarks.forEach(([x, y]) => {
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, Math.PI * 2);
    ctx.fill();
  });
}

/**
 * Capture a frame from video as an image data URL
 */
export function captureVideoFrame(video: HTMLVideoElement): string {
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(video, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.85);
}
