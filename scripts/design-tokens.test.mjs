// Design-system guards for the web app (run by `pnpm test`, no dependencies):
//  1. colours are only defined in the tokens file (everything else uses tokens),
//  2. text colours meet WCAG AA contrast (4.5:1) on every surface they are used on,
//  3. reduced-motion users get no continuous animation.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const webSrc = join(root, 'apps/web/src');
const tokensFile = join(webSrc, 'styles/_tokens.scss');

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.(ts|scss|html|css)$/.test(entry.name) ? [path] : [];
  });
}

test('colours are defined only in the design tokens', () => {
  const literal =
    /(?<![\w&])#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgba?|hsla?)\(\s*\d/gi;
  const offenders = [];
  for (const file of files(webSrc)) {
    if (file === tokensFile) continue;
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (literal.test(line)) offenders.push(`${relative(root, file)}:${i + 1}: ${line.trim()}`);
        literal.lastIndex = 0;
      });
  }
  assert.deepEqual(offenders, [], 'use var(--nova-…) tokens instead of colour literals');
});

/** Resolves `--name: …` declarations from the tokens file into RGB(A) values. */
function tokens() {
  const source = readFileSync(tokensFile, 'utf8');
  const raw = new Map(
    [...source.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  );
  const resolve = (value) =>
    value.replace(/var\(--([\w-]+)\)/g, (_, name) => resolve(raw.get(name) ?? ''));
  const color = (name) => {
    const m = /rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*(\d+)%)?\s*\)/.exec(resolve(raw.get(name)));
    assert.ok(m, `token --${name} must be an rgb() colour`);
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] / 100 };
  };
  return { color };
}

const over = (top, bottom) => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});
const luminance = ({ r, g, b }) => {
  const c = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('text colours meet WCAG AA (4.5:1) on every surface', () => {
  const t = tokens();
  const bg = t.color('nova-bg');
  const surfaces = {
    bg,
    elevated: t.color('nova-bg-elevated'),
    surface: over(t.color('nova-surface'), bg),
    // Tinted rows/badges: the strongest tint used in components (15%).
    tinted: over({ ...t.color('nova-accent'), a: 0.15 }, over(t.color('nova-surface'), bg)),
  };
  const texts = [
    'nova-text',
    'nova-text-muted',
    'nova-accent',
    'nova-accent-2',
    'nova-success',
    'nova-warning',
    'nova-danger',
  ];
  const failures = [];
  for (const name of texts) {
    for (const [surfaceName, surface] of Object.entries(surfaces)) {
      const ratio = contrast(t.color(name), surface);
      if (ratio < 4.5) failures.push(`${name} on ${surfaceName}: ${ratio.toFixed(2)}`);
    }
  }
  // Primary buttons: background-coloured text on the accent (and its hover).
  for (const fill of ['nova-accent', 'nova-accent-hover']) {
    const ratio = contrast(bg, t.color(fill));
    if (ratio < 4.5) failures.push(`nova-bg on ${fill}: ${ratio.toFixed(2)}`);
  }
  assert.deepEqual(failures, []);
});

test('reduced motion stops continuous animation globally', () => {
  const styles = readFileSync(join(webSrc, 'styles.scss'), 'utf8');
  const block = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(styles);
  assert.ok(block, 'styles.scss needs a prefers-reduced-motion block');
  assert.match(block[1], /animation-iteration-count:\s*1\s*!important/);
  assert.match(block[1], /animation-duration:\s*0\.01ms\s*!important/);
  assert.match(block[1], /transition-duration:\s*0\.01ms\s*!important/);
});
