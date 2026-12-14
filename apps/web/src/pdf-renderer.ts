let rendererPromise: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | undefined;

/** Vite emits a local worker asset. No CDN, PDF iframe, scripting manager or annotation DOM. */
export function loadPdfRenderer() {
  return rendererPromise ??= Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]).then(([renderer, worker]) => {
    renderer.GlobalWorkerOptions.workerSrc = worker.default; return renderer;
  }).catch(error => { rendererPromise = undefined; throw error; });
}
