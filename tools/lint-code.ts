import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface LintViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export const DEFAULT_MAX_FILE_LINES = 900;
export const DEFAULT_MAX_FUNCTION_LINES = 200;

/** Temporary ratchet limits for monoliths scheduled for decomposition in Milestones 4-6. */
export const FILE_LINE_RATCHET: Readonly<Record<string, number>> = {
  'src/scenes/world-combat.ts': 3900,
  'src/debug/quest-jump-derivation.ts': 2350,
  'src/scenes/world-scene.ts': 2300,
  'src/domain/combat-settlement.ts': 1400,
  'src/application/content-validation.ts': 1300,
  'src/domain/session.ts': 1220,
  'src/ui/story-ui.ts': 1210,
  'src/ui/title-menu-controller.ts': 1200,
  'src/ui/panels/gm-panel.ts': 1060,
  'src/rendering/story-presenter.ts': 1000,
};

/** Temporary ratchet limits for oversized functions scheduled for decomposition in Milestones 4-6. */
export const FUNCTION_LINE_RATCHET: Readonly<Record<string, number>> = {
  'src/session-lifecycle.ts:createSessionLifecycle': 740,
  'src/debug/quest-jump-derivation.ts:ensureVisibilityAndPassageEvents': 620,
  'src/debug/gm-actions.ts:createGmActions': 540,
  'src/application/story-performance-validation.ts:validateStoryPerformance': 285,
  'src/scenes/world-scene.ts:open': 280,
  'src/domain/quest-book.ts:plan': 240,
  'src/ui/pressure-debug-panel.ts:constructor': 235,
  'src/scenes/world-combat.ts:buildEnemy': 230,
  'src/scenes/world-combat.ts:constructor': 230,
  'src/scenes/world-combat.ts:createPartyController': 220,
};

/** Temporary allowlist until Step 4.1 replaces WorldCombat bare catch blocks. */
const EMPTY_CATCH_ALLOWLIST = new Set<string>([
  'src/scenes/world-combat.ts',
]);

const STALE_WORK_REF = new RegExp('\\bwork/(?:findings|tools)/');

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function collectTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...collectTsFiles(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) results.push(full);
  }
  return results.sort();
}

type FunctionWithBody =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

function isFunctionWithBody(node: ts.Node): node is FunctionWithBody {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function functionLabel(node: FunctionWithBody): string {
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) return node.parent.name.text;
  return '<anonymous>';
}

function collectCommentViolations(rel: string, content: string, violations: LintViolation[]): void {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, content);
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
      const comment = scanner.getTokenText();
      if (STALE_WORK_REF.test(comment)) {
        const line = content.slice(0, scanner.getTokenStart()).split('\n').length;
        violations.push({ file: rel, line, rule: 'no-stale-work-ref', message: 'Stale work/findings or work/tools comment reference' });
      }
    }
    token = scanner.scan();
  }
}

export function lintCode(rootDir: string): LintViolation[] {
  const violations: LintViolation[] = [];
  const roots = [path.join(rootDir, 'src'), path.join(rootDir, 'tools')];
  const files = roots.flatMap(dir => collectTsFiles(dir));

  for (const fullPath of files) {
    const rel = toPosix(path.relative(rootDir, fullPath));
    const content = fs.readFileSync(fullPath, 'utf8');
    const sourceFile = ts.createSourceFile(fullPath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const isSrcNonGenerated = rel.startsWith('src/') && !rel.startsWith('src/generated/');

    if (isSrcNonGenerated) {
      const lineCount = content.split('\n').length;
      const maxLines = FILE_LINE_RATCHET[rel] ?? DEFAULT_MAX_FILE_LINES;
      if (lineCount > maxLines) {
        violations.push({ file: rel, line: 1, rule: 'max-file-lines', message: `File has ${lineCount} lines (limit ${maxLines})` });
      }
    }

    collectCommentViolations(rel, content, violations);

    const visit = (node: ts.Node): void => {
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

      if (node.kind === ts.SyntaxKind.AnyKeyword) {
        violations.push({ file: rel, line, rule: 'no-explicit-any', message: 'Explicit `any` is forbidden' });
      }

      if (
        ts.isEnumDeclaration(node) ||
        (ts.isModuleDeclaration(node) && node.body && !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient)) ||
        ts.isParameterPropertyDeclaration(node, node.parent)
      ) {
        violations.push({ file: rel, line, rule: 'no-non-erasable-syntax', message: 'Non-erasable TypeScript syntax is forbidden' });
      }

      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && STALE_WORK_REF.test(node.text)) {
        violations.push({ file: rel, line, rule: 'no-stale-work-ref', message: 'Stale work/findings or work/tools string reference' });
      }

      if (ts.isCatchClause(node) && node.block.statements.length === 0 && !EMPTY_CATCH_ALLOWLIST.has(rel)) {
        const inner = content.slice(node.block.getStart(sourceFile) + 1, node.block.getEnd() - 1).trim();
        if (!inner) {
          violations.push({ file: rel, line, rule: 'no-empty-catch', message: 'Empty catch block without explanatory comment' });
        }
      }

      if (isSrcNonGenerated && isFunctionWithBody(node) && node.body) {
        const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
        const length = endLine - line + 1;
        const label = functionLabel(node);
        const key = `${rel}:${label}`;
        const maxFunc = FUNCTION_LINE_RATCHET[key] ?? DEFAULT_MAX_FUNCTION_LINES;
        if (length > maxFunc) {
          violations.push({ file: rel, line, rule: 'max-function-lines', message: `Function ${label} has ${length} lines (limit ${maxFunc})` });
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  return violations;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const violations = lintCode(root);
  if (violations.length > 0) {
    console.error(`lint-code 失败（共 ${violations.length} 处违规）：`);
    for (const v of violations) {
      console.error(`  - ${v.file}:${v.line} [${v.rule}] ${v.message}`);
    }
    process.exitCode = 1;
  } else {
    const fileCount =
      collectTsFiles(path.join(root, 'src')).length +
      collectTsFiles(path.join(root, 'tools')).length;
    console.log(`lint-code 通过：已检查 ${fileCount} 个 TypeScript 文件，0 处违规。`);
  }
}
