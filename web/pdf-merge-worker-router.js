import { createMergeRouter } from './pdf-merge-router.js';
import { createPdfToolsFromExports } from './pdf-wasm-runtime.js';

export function createMergeWorkerRouter({ loadExports }) {
    let merger;
    const merge = createMergeRouter({
        optIn: true,
        rustMerge: async (inputs, { retainPageLabels }) => {
            merger ??= loadExports().then(exports => (
                createPdfToolsFromExports(exports).mergeFiles
            ));
            return (await merger)(inputs, { retainPageLabels });
        },
        fallbackMerge: () => null,
    });

    return message => {
        const { command, files, jobs, retainPageLabels, removeDuplicateFonts } = message ?? {};
        if (command !== 'merge' || !Array.isArray(files) || !Array.isArray(jobs)) {
            return merge([], { optIn: false });
        }
        const fileCount = files.length;
        if (fileCount === 0 || jobs.length !== fileCount) {
            return merge([], { optIn: false });
        }

        const dataByName = new Map(files.map(({ name, data }) => [name, data]));
        const inputs = jobs.map(job => dataByName.get(job.fileName));
        return merge(inputs, {
            optIn: inputs.every(Boolean),
            jobs,
            retainPageLabels,
            removeDuplicateFonts,
        });
    };
}
