import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const [html, app, calendar, css, categories, workspace, workspaceCss, editorModel, editor, editorCss, theme, stitchCss, worker, workspaceWorker, editorWorker] = await Promise.all(
  ['index.html', 'app.js', 'calendar.js', 'calendar.css', 'finance-categories.js', 'workspace.js', 'workspace.css', 'editor-model.js', 'editor.js', 'editor.css', 'theme.js', 'stitch.css', 'worker.mjs', 'workspace-worker.mjs', 'editor-worker.mjs'].map(read),
);
const assets = {
  '/': { type: 'text/html; charset=utf-8', body: html },
  '/app.js': { type: 'text/javascript; charset=utf-8', body: app },
  '/calendar.js': { type: 'text/javascript; charset=utf-8', body: calendar },
  '/kkh.js': { type: 'text/javascript; charset=utf-8', body: await read('kkh.js') },
  '/calendar.css': { type: 'text/css; charset=utf-8', body: css },
  '/kkh.css': { type: 'text/css; charset=utf-8', body: await read('kkh.css') },
  '/finance-categories.js': { type: 'text/javascript; charset=utf-8', body: categories },
  '/workspace.js': { type: 'text/javascript; charset=utf-8', body: workspace },
  '/workspace.css': { type: 'text/css; charset=utf-8', body: workspaceCss },
  '/editor-model.js': { type: 'text/javascript; charset=utf-8', body: editorModel },
  '/editor.js': { type: 'text/javascript; charset=utf-8', body: editor },
  '/editor.css': { type: 'text/css; charset=utf-8', body: editorCss },
  '/stitch.css': { type: 'text/css; charset=utf-8', body: stitchCss },
  '/receipt-ocr.js': { type: 'text/javascript; charset=utf-8', body: await read('receipt-ocr.js') },
  '/theme.js': { type: 'text/javascript; charset=utf-8', body: theme },
};
await mkdir(new URL('dist/server/', root), { recursive: true });
await writeFile(new URL('dist/server/index.js', root), 'const assets = ' + JSON.stringify(assets) + ';\n' + [worker, workspaceWorker, editorModel, editorWorker].join('\n'));
if (process.argv.includes('--vercel')) {
  const directory = new URL('public/ops-assets/ocr/', root);
  await mkdir(directory, { recursive: true });
  const sources = [
    ['tesseract.js/dist', 'tesseract.esm.min.js'],
    ['tesseract.js/dist', 'worker.min.js'],
    ['tesseract.js-core', 'tesseract-core-lstm.wasm.js'],
    ['@tesseract.js-data/kor/4.0.0_best_int', 'kor.traineddata.gz'],
    ['@tesseract.js-data/eng/4.0.0_best_int', 'eng.traineddata.gz'],
  ];
  await Promise.all(sources.map(([path, file]) => copyFile(new URL('node_modules/' + path + '/' + file, root), new URL(file, directory))));
} else {
  await mkdir(new URL('dist/.openai/', root), { recursive: true });
  await writeFile(new URL('dist/.openai/hosting.json', root), await read('.openai/hosting.json'));
}
