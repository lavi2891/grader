import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const candidates = [
  path.join(rootDir, 'node_modules/@techstark/opencv-js/dist/opencv.js'),
  path.join(rootDir, 'node_modules/@techstark/opencv-js/opencv.js'),
];

const sourcePath = candidates.find((p) => fs.existsSync(p));
if (!sourcePath) {
  console.warn('[copy-opencv] @techstark/opencv-js not found yet; skipping copy.');
  process.exit(0);
}

const targetDir = path.join(rootDir, 'public/vendor');
const targetPath = path.join(targetDir, 'opencv.js');
fs.mkdirSync(targetDir, { recursive: true });
fs.copyFileSync(sourcePath, targetPath);
console.log(`[copy-opencv] Copied ${path.relative(rootDir, sourcePath)} -> ${path.relative(rootDir, targetPath)}`);
