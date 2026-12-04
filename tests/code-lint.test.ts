import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lintCode, DEFAULT_MAX_FILE_LINES, DEFAULT_MAX_COMPLEXITY } from '../tools/lint-code.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

test('lintCode passes with zero violations across src/ and tools/', () => {
  const violations = lintCode(REPO_ROOT);
  assert.deepEqual(violations, []);
});

test('lintCode detects explicit any, empty catch, stale work refs, non-erasable syntax, and oversized files', t => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inoita-lint-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const srcDir = path.join(tempRoot, 'src');
  fs.mkdirSync(srcDir, { recursive: true });

  fs.writeFileSync(
    path.join(srcDir, 'bad-rules.ts'),
    [
      '// legacy bug documented at work/findings/old-note.md',
      '// @ts-expect-error bypass type error',
      'export const leak = (value: any): unknown => value;',
      'export type InlineRef = import("./other.ts").Thing;',
      'export enum LegacyMode { Off, On }',
      'export const directRead = (): string | null => localStorage.getItem("k");',
      'export const notify = (ui: { toast: (m: string) => void }) => ui.toast("x");',
      'export const goal = { feedbackText: "x" };',
      'export const endpoint = "https://evil.example/__cloud";',
      'export function silent() {',
      '  try { return 1; } catch {}',
      '}',
    ].join('\n'),
    'utf8',
  );

  fs.mkdirSync(path.join(srcDir, 'rendering'), { recursive: true });
  fs.writeFileSync(
    path.join(srcDir, 'rendering', 'bad-load.ts'),
    'export const loadIcon = (scene: { load: { image: (k: string) => void } }) => scene.load.image("icon");\n',
    'utf8',
  );

  fs.mkdirSync(path.join(tempRoot, 'tests', 'helpers'), { recursive: true });
  fs.writeFileSync(path.join(tempRoot, 'tests', 'helpers', 'nested.test.ts'), 'export const ok = 1;\n', 'utf8');

  const longLines = Array.from({ length: DEFAULT_MAX_FILE_LINES + 5 }, (_, i) => `export const c${i} = ${i};`).join('\n');
  fs.writeFileSync(path.join(srcDir, 'too-big.ts'), longLines, 'utf8');

  const complexBranches = Array.from({ length: DEFAULT_MAX_COMPLEXITY + 2 }, (_, i) => `  if (n === ${i}) return ${i};`).join('\n');
  fs.writeFileSync(
    path.join(srcDir, 'too-complex.ts'),
    `export function overlyComplex(n: number): number {\n${complexBranches}\n  return -1;\n}\n`,
    'utf8',
  );

  const violations = lintCode(tempRoot);
  const rules = new Set(violations.map(v => v.rule));
  assert.ok(rules.has('no-stale-work-ref'), 'detects stale work/findings comment');
  assert.ok(rules.has('no-ts-suppression'), 'detects @ts-expect-error / @ts-ignore directives');
  assert.ok(rules.has('no-explicit-any'), 'detects explicit any');
  assert.ok(rules.has('no-inline-import-type'), 'detects inline import(...) type expressions');
  assert.ok(rules.has('no-non-erasable-syntax'), 'detects enum declaration');
  assert.ok(rules.has('no-direct-web-storage'), 'detects direct localStorage/sessionStorage access');
  assert.ok(rules.has('no-empty-catch'), 'detects empty catch block without comment');
  assert.ok(rules.has('no-blocking-toast'), 'detects blocking toast calls');
  assert.ok(rules.has('no-feedback-text'), 'detects removed QuestGoal.feedbackText');
  assert.ok(rules.has('no-hardcoded-service-url'), 'detects hardcoded service URLs in src');
  assert.ok(rules.has('no-direct-scene-load'), 'detects rendering code bypassing loadSceneAssets');
  assert.ok(rules.has('no-nested-test-file'), 'detects test entrypoints outside tests/ root');
  assert.ok(rules.has('max-file-lines'), 'detects file exceeding max line threshold');
  assert.ok(rules.has('max-cyclomatic-complexity'), 'detects function exceeding cyclomatic complexity limit');
});
