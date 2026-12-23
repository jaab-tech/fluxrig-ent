// Studio is built into the Go package that embeds it, so the Mixer serves
// it with no Node at run time and Go alone builds fluxrig-ent from the tree.
import { readFileSync } from 'node:fs';
import { EOL } from 'node:os';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import license from 'rollup-plugin-license';
import { defineConfig } from 'vitest/config';

// A binary that adds to Studio builds this source with its own plug-ins:
// STUDIO_PLUGINS names its list (a module under src/, default export a
// StudioPlugin[]), and STUDIO_OUT_DIR where its build goes. Without them the
// build has no plug-in and goes into the Go package that embeds it.
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const plugins = process.env.STUDIO_PLUGINS ? here(process.env.STUDIO_PLUGINS) : here('./src/plugins/none.ts');
const outDir = process.env.STUDIO_OUT_DIR ?? here('../pkg/studio/web');

// calm-diagram and the CALM types are the vendored source, imported through
// these aliases (see third_party/finos-calm/UPSTREAM.md). tsconfig.json maps
// the same names for the typecheck.
const calm = (path: string) => fileURLToPath(new URL(`./third_party/finos-calm/${path}`, import.meta.url));

// The notice lists each npm package whose code is in the bundle. Three works
// are in the build without being such a package, and the notice must name
// them too: the vendored CALM source (Apache-2.0, whose NOTICE file must
// travel with it), and Tailwind CSS and daisyUI, whose CSS the build emits.
// Each is written in the layout of the plugin's own entries.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf-8').trim();
const pkg = (name: string) =>
  JSON.parse(read(`./node_modules/${name}/package.json`)) as { version: string; license: string; repository: { url: string } };
const calmCommit = /\| Commit \| ([0-9a-f]{40}) \|/.exec(read('./third_party/finos-calm/UPSTREAM.md'))?.[1];
if (!calmCommit) throw new Error('third_party/finos-calm/UPSTREAM.md names no commit');
const entry = (fields: Array<[string, string]>, licenseText: string, noticeText?: string) =>
  [
    ...fields.map(([k, v]) => `${k}: ${v}`),
    'License Text:',
    '===',
    '',
    licenseText,
    ...(noticeText ? ['', 'Notice:', '===', '', noticeText] : []),
  ].join(EOL);
const extraNotices = [
  entry(
    [
      ['Name', '@finos/calm-diagram and @finos/calm-models (vendored source, third_party/finos-calm)'],
      ['Version', `commit ${calmCommit}`],
      ['License', 'Apache-2.0'],
      ['Private', 'false'],
      ['Repository', 'https://github.com/finos/architecture-as-code'],
    ],
    read('./third_party/finos-calm/LICENSE'),
    read('./third_party/finos-calm/NOTICE'),
  ),
  ...(['tailwindcss', 'daisyui'] as const).map((name) => {
    const p = pkg(name);
    return entry(
      [
        ['Name', `${name} (in the CSS of the build)`],
        ['Version', p.version],
        ['License', p.license],
        ['Private', 'false'],
        ['Repository', p.repository.url],
      ],
      read(`./node_modules/${name}/LICENSE`),
    );
  }),
];

export default defineConfig({
  base: '/studio/',
  resolve: {
    alias: {
      '@finos/calm-diagram': calm('calm-diagram/src/index.ts'),
      '@finos/calm-models/types': fileURLToPath(new URL('./src/vendor/calm-models-types.ts', import.meta.url)),
      '@studio-plugins': plugins,
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    // The notices of the third-party code in the bundle, served beside it.
    license({
      thirdParty: {
        output: {
          file: `${outDir}/licenses.txt`,
          template: (dependencies) =>
            [...dependencies.map((d) => d.text()), ...extraNotices].join(`${EOL}${EOL}---${EOL}${EOL}`),
        },
      },
    }),
  ],
  build: {
    outDir,
    emptyOutDir: true,
    sourcemap: false,
  },
  // `npm run dev` serves Studio and sends the API to a Mixer, so the
  // session cookie stays on one origin. FLUXRIG_MIXER names that Mixer.
  server: {
    proxy: {
      '/api': process.env.FLUXRIG_MIXER ?? 'http://localhost:8080',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
  },
});
