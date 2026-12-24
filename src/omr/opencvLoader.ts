import type cvTypes from '@techstark/opencv-js';

export type OpenCv = typeof cvTypes;

export interface OpenCvHandle {
  cv: OpenCv;
}

export interface RawRgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

let cachedHandle: OpenCvHandle | null = null;
let loadingPromise: Promise<OpenCvHandle> | null = null;

function isReadyCv(candidate: unknown): candidate is OpenCv {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as Record<string, unknown>).Mat === 'function' &&
    typeof (candidate as Record<string, unknown>).warpPerspective === 'function'
  );
}

function waitForModuleReady(mod: unknown, timeoutMs = 30_000): Promise<OpenCvHandle> {
  if (isReadyCv(mod)) {
    return Promise.resolve({ cv: mod });
  }

  return new Promise<OpenCvHandle>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('טעינת מנוע עיבוד התמונה (OpenCV.js) ארכה יותר מדי זמן.'));
      }
    }, timeoutMs);

    const finish = (ready: OpenCv) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Wrap inside { cv } so JavaScript Promise resolution never unwraps Emscripten's `.then`
      resolve({ cv: ready });
    };

    if (typeof mod === 'object' && mod !== null) {
      const m = mod as Record<string, unknown>;
      const prevCallback = m.onRuntimeInitialized;
      m.onRuntimeInitialized = () => {
        if (typeof prevCallback === 'function') {
          prevCallback();
        }
        if (isReadyCv(m)) {
          finish(m);
        }
      };

      // Poll briefly in case runtime initialized just before assigning callback
      const poll = setInterval(() => {
        if (settled) {
          clearInterval(poll);
          return;
        }
        if (isReadyCv(m)) {
          clearInterval(poll);
          finish(m);
        }
      }, 40);
    } else {
      clearTimeout(timer);
      reject(new Error('מנוע OpenCV.js לא נטען בצורה תקינה.'));
    }
  });
}

async function loadBrowserOpenCv(): Promise<OpenCvHandle> {
  const win = window as unknown as { cv?: unknown };
  if (isReadyCv(win.cv)) {
    return { cv: win.cv };
  }

  const existingScript = document.querySelector<HTMLScriptElement>('script[data-opencv="true"]');
  if (!existingScript) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.dataset.opencv = 'true';
      script.async = true;
      script.src = new URL('vendor/opencv.js', document.baseURI).href;
      script.onload = () => resolve();
      script.onerror = () =>
        reject(new Error('לא ניתן לטעון את קובץ OpenCV.js. ודא חיבור ראשוני או רענן את הדף.'));
      document.head.appendChild(script);
    });
  }

  // Some builds expose window.cv as a factory function returning a Promise
  if (typeof win.cv === 'function') {
    const instance = await (win.cv as () => Promise<OpenCv>)();
    if (isReadyCv(instance)) {
      return { cv: instance };
    }
  }

  // Wait up to 3s for script execution to attach window.cv if script was already in DOM
  const start = Date.now();
  while (!win.cv && Date.now() - start < 3000) {
    await new Promise((r) => setTimeout(r, 50));
  }

  return waitForModuleReady(win.cv);
}

async function loadNodeOpenCv(): Promise<OpenCvHandle> {
  const moduleName = 'node:module';
  const nodeModule = (await import(/* @vite-ignore */ moduleName)) as {
    createRequire: (url: string) => NodeRequire;
  };
  const require = nodeModule.createRequire(import.meta.url);
  const mod = require('@techstark/opencv-js');
  return waitForModuleReady(mod);
}

/**
 * Loads OpenCV.js lazily once and returns a `{ cv }` handle.
 * Wrapping in `{ cv }` avoids Emscripten's persistent `.then` property hanging Promise chains.
 */
export async function loadOpenCv(): Promise<OpenCvHandle> {
  if (cachedHandle) return cachedHandle;
  if (!loadingPromise) {
    const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
    loadingPromise = (isBrowser ? loadBrowserOpenCv() : loadNodeOpenCv())
      .then((handle) => {
        cachedHandle = handle;
        return handle;
      })
      .catch((err) => {
        loadingPromise = null;
        throw err;
      });
  }
  return loadingPromise;
}

export function isOpenCvLoaded(): boolean {
  return cachedHandle !== null;
}
