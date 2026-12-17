// builds dist: the package for import (index.js) and for require (index.cjs), each with its types
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const packageDirectory = resolve(import.meta.dirname, '..');
const distDirectory = join(packageDirectory, 'dist');

function compile({ moduleKind, outputDirectory }) {
  execFileSync(
    'npx',
    [
      'tsc',
      '--ignoreConfig',
      join(packageDirectory, 'src/index.ts'),
      '--outDir',
      outputDirectory,
      '--declaration',
      '--target',
      'ES2022',
      '--module',
      moduleKind,
      ...(moduleKind === 'NodeNext' ? ['--moduleResolution', 'NodeNext'] : []),
      '--strict',
      '--skipLibCheck',
      '--types',
      'node',
    ],
    { cwd: packageDirectory, stdio: 'inherit' },
  );
}

rmSync(distDirectory, { recursive: true, force: true });
compile({ moduleKind: 'NodeNext', outputDirectory: distDirectory });
const commonJsDirectory = mkdtempSync(join(tmpdir(), 'sentby-commonjs-'));
compile({ moduleKind: 'CommonJS', outputDirectory: commonJsDirectory });
copyFileSync(join(commonJsDirectory, 'index.js'), join(distDirectory, 'index.cjs'));
copyFileSync(join(commonJsDirectory, 'index.d.ts'), join(distDirectory, 'index.d.cts'));
