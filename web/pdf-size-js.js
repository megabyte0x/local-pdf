import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';

const KIB_SIZE_BYTES = 1024;
const MIB_SIZE_BYTES = 1024 * KIB_SIZE_BYTES;

function formatBytes(bytes) {
    if (bytes >= MIB_SIZE_BYTES) {
        return `${(bytes / MIB_SIZE_BYTES).toFixed(2)} MB`;
    }
    return `${(bytes / KIB_SIZE_BYTES).toFixed(1)} KB`;
}

function collectPageStreamRefs(pdf) {
    const pageStreamRefs = new Set();
    for (const page of pdf.getPages()) {
        const content = page.node.get(PDFName.of('Contents'));
        for (const entry of content instanceof PDFArray ? content.asArray() : [content]) {
            if (entry) {
                pageStreamRefs.add(entry.toString());
            }
        }
    }
    return pageStreamRefs;
}

function collectFontRefs(objects) {
    const fontRefs = new Set();
    for (const [, object] of objects) {
        if (!(object instanceof PDFDict)) {
            continue;
        }
        for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
            const ref = object.get(PDFName.of(key));
            if (ref) {
                fontRefs.add(ref.toString());
            }
        }
    }
    return fontRefs;
}

function streamGroup(stream, ref, fontRefs, pageStreamRefs) {
    const type = stream.dict.get(PDFName.of('Type'))?.toString();
    const subtype = stream.dict.get(PDFName.of('Subtype'))?.toString();
    if (subtype === '/Image') {
        return 'images';
    }
    if (type === '/Metadata') {
        return 'metadata';
    }
    const key = ref.toString();
    if (fontRefs.has(key)) {
        return 'fonts';
    }
    if (pageStreamRefs.has(key)) {
        return 'pageContent';
    }
    return 'otherStreams';
}

export async function analyzeSizeJavaScriptRaw(file) {
    const pdf = await PDFDocument.load(await file.arrayBuffer(), {
        ignoreEncryption: true,
        updateMetadata: false,
    });
    const pageStreamRefs = collectPageStreamRefs(pdf);
    const objects = pdf.context.enumerateIndirectObjects();
    const fontRefs = collectFontRefs(objects);
    const totalsBytes = { images: 0, fonts: 0, pageContent: 0, metadata: 0, otherStreams: 0 };
    for (const [ref, object] of objects) {
        if (object instanceof PDFRawStream) {
            const group = streamGroup(object, ref, fontRefs, pageStreamRefs);
            totalsBytes[group] += object.getContentsSize();
        }
    }
    return { pages: pdf.getPageCount(), ...totalsBytes };
}

export function formatSizeAnalysis(file, analysis) {
    const totals = {
        Images: analysis.images,
        Fonts: analysis.fonts,
        'Page content': analysis.pageContent,
        Metadata: analysis.metadata,
        'Other streams': analysis.otherStreams,
    };
    const countedBytes = Object.values(totals).reduce((sum, value) => sum + value, 0);
    const containerBytes = Math.max(0, file.size - countedBytes);
    return `${analysis.pages} page(s) · ${formatBytes(file.size)} total\n\n` +
        Object.entries(totals).map(([name, bytes]) => `${name}: ${formatBytes(bytes)}`).join('\n') +
        `\nContainer and other data: about ${formatBytes(containerBytes)}\n\n` +
        'Values are estimates based on stored PDF streams.';
}

export async function analyzeSizeJavaScript(file) {
    return formatSizeAnalysis(file, await analyzeSizeJavaScriptRaw(file));
}
