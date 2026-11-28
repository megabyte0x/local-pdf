document.addEventListener('webviewerloaded', ({ detail }) => {
  detail.source.PDFViewerApplicationOptions.setAll({
    disablePreferences: true,
    disableRange: true,
    enableScripting: false,
    isEvalSupported: false,
    annotationEditorMode: -1, // AnnotationEditorType.DISABLE
    annotationMode: 1, // AnnotationMode.ENABLE without form editing
    cMapUrl: new URL('cmaps/', document.baseURI).href,
    iccUrl: new URL('iccs/', document.baseURI).href,
    standardFontDataUrl: new URL('standard_fonts/', document.baseURI).href,
    wasmUrl: new URL('wasm/', document.baseURI).href,
  });
}, { once: true });
