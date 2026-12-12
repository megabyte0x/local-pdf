import { createMergeRouter } from './pdf-merge-router.js';
import { createPdfToolsFromExports } from './pdf-wasm-runtime.js';

export function createMergeWorkerRouter({ loadExports }) {
  let merger;
  const merge = createMergeRouter({
    optIn: true,
    rustMerge: async inputs => {
      merger ??= loadExports().then(exports => createPdfToolsFromExports(exports).mergePdfs);
      return (await merger)(inputs);
    },
    fallbackMerge: () => null,
  });

  return message => {
    const { command, files, jobs, retainPageLabels, removeDuplicateFonts } = message;
    if (command !== 'merge' || !files.length || jobs.length !== files.length) {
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
