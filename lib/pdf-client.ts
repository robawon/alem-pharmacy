"use client";

import type { ScannerSourcePage } from "./types";

const MAX_PDF_PAGES = 12;

let workerConfigured = false;

async function getPdfJs() {
  const pdfjs = await import("pdfjs-dist");
  if (!workerConfigured && typeof window !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
    workerConfigured = true;
  }
  return pdfjs;
}

/**
 * Convert an uploaded File (image or PDF) into one or more ScannerSourcePage objects.
 * For PDFs, renders each page (up to MAX_PDF_PAGES) as a crisp PNG data URL AND extracts embedded text.
 */
export async function processUploadedFileToPages(file: File): Promise<ScannerSourcePage[]> {
  const isPdf =
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

  if (!isPdf) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error(`Failed to read image ${file.name}`));
      reader.readAsDataURL(file);
    });

    return [
      {
        id: `src-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fileName: file.name,
        mimeType: file.type || "image/jpeg",
        pageNumber: 1,
        sourceKind: "image",
        previewDataUrl: dataUrl,
      },
    ];
  }

  const pdfjs = await getPdfJs();
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const pageTotal = Math.min(pdf.numPages, MAX_PDF_PAGES);
  const pages: ScannerSourcePage[] = [];

  for (let p = 1; p <= pageTotal; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1.8 });
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    if (context) {
      await page.render({ canvas, canvasContext: context, viewport }).promise;
    }

    let embeddedText = "";
    try {
      const textContent = await page.getTextContent();
      embeddedText = textContent.items
        .map((it: any) => (typeof it.str === "string" ? it.str : ""))
        .join(" ")
        .replace(/\s{2,}/g, " ")
        .trim();
    } catch {
      embeddedText = "";
    }

    pages.push({
      id: `src-${Date.now()}-p${p}-${Math.random().toString(36).slice(2, 6)}`,
      fileName: file.name,
      mimeType: "image/png",
      pageNumber: p,
      sourceKind: "pdf_page",
      previewDataUrl: canvas.toDataURL("image/png"),
      embeddedText: embeddedText || undefined,
    });
  }

  await loadingTask.destroy();
  return pages;
}
