import { build } from 'esbuild';
import { mkdir, cp, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
await mkdir('vendor', { recursive: true });
await build({ stdin: { contents: 'export { createClient } from "@supabase/supabase-js";', resolveDir: process.cwd(), loader: 'js' }, bundle: true, format: 'esm', platform: 'browser', minify: true, outfile: 'vendor/supabase.js' });
await build({ stdin: { contents: 'export { toDataURL } from "qrcode";', resolveDir: process.cwd(), loader: 'js' }, bundle: true, format: 'esm', platform: 'browser', minify: true, outfile: 'vendor/qrcode.js' });
await build({ stdin: { contents: 'export { default } from "gsap";', resolveDir: process.cwd() }, bundle: true, format: 'esm', platform: 'browser', minify: true, outfile: 'vendor/gsap.js' });
await build({ stdin: { contents: 'export { default } from "lenis";', resolveDir: process.cwd() }, bundle: true, format: 'esm', platform: 'browser', minify: true, outfile: 'vendor/lenis.js' });
await cp('node_modules/lenis/dist/lenis.css', 'vendor/lenis.css');
await cp('node_modules/lenis/LICENSE', 'vendor/lenis-LICENSE.txt');
await build({
  entryPoints: ['ui/spotlight-entry.jsx'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  outfile: 'vendor/spotlight.js',
});
const spotlightLicenses = [
  ['React Bits Spotlight Card', 'ui/react-bits/LICENSE.md'],
  ['React, React DOM, and Scheduler', 'node_modules/react/LICENSE'],
];
await writeFile('vendor/spotlight-LICENSE.txt', (await Promise.all(
  spotlightLicenses.map(async ([name, file]) => name + '\n\n' + await readFile(file, 'utf8')),
)).join('\n\n'));
const apkBuild = process.argv.includes('--apk');
const outputName = apkBuild ? 'dist-apk' : 'dist';
const output = resolve(outputName);
if (dirname(output)!==resolve('.') || basename(output)!==outputName) throw new Error('Unexpected build output directory');
await rm(output,{recursive:true,force:true});
await mkdir(output, { recursive: true });
const appFiles = ['index.html', 'club.html', 'portal.css', 'styles.css', 'config.js', 'js', 'vendor', 'assets'];
if (apkBuild) appFiles.push('apk');
for (const item of appFiles) await cp(item, resolve(output, item), { recursive: true });
// Exact allowlist: no .env files, SQL, server scripts, or dependency tree are published.
let localEnv={};
try {
  localEnv = Object.fromEntries((await readFile('.env.local', 'utf8')).split(/\r?\n/).filter(l => l.includes('=')&&!l.trimStart().startsWith('#')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]; }));
} catch (e) { if (e.code !== 'ENOENT') throw e; }
const {config}=await import('../config.js');
const publicConfig={
  ...config,
  supabaseUrl:process.env.NEXT_PUBLIC_SUPABASE_URL||localEnv.NEXT_PUBLIC_SUPABASE_URL||config.supabaseUrl,
  supabaseKey:process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY||localEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY||config.supabaseKey,
  defaultLive:!apkBuild && (process.env.VERCEL==='1'||config.defaultLive===true)
};
await writeFile(resolve(output, 'config.js'),`export const config = ${JSON.stringify(publicConfig,null,2)};\n`);
console.log(`Built static frontend in ${outputName}/. Public Supabase settings only.`);
