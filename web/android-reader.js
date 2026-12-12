// PDF.js AnnotationEditorType.DISABLE: the reader is view-only.
const annotationEditorModeDisabled = -1;
// PDF.js AnnotationMode.ENABLE: draw annotations without form editing.
const annotationModeEnabled = 1;

document.addEventListener('webviewerloaded', ({ detail }) => {
    detail.source.PDFViewerApplicationOptions.setAll({
        disablePreferences: true,
        disableRange: true,
        enableScripting: false,
        isEvalSupported: false,
        annotationEditorMode: annotationEditorModeDisabled,
        annotationMode: annotationModeEnabled,
        cMapUrl: new URL('cmaps/', document.baseURI).href,
        iccUrl: new URL('iccs/', document.baseURI).href,
        standardFontDataUrl: new URL('standard_fonts/', document.baseURI).href,
        wasmUrl: new URL('wasm/', document.baseURI).href,
    });
}, { once: true });
