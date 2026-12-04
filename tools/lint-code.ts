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
export const DEFAULT_MAX_COMPLEXITY = 65;

export const COMPLEXITY_RATCHET: Readonly<Record<string, number>> = {
  'src/application/story-reference-validation.ts:validateStoryReferences': 94,
  'src/domain/party-tactics.ts:choosePartyAction': 77,
  'src/domain/story-world.ts:apply': 73,
  'src/debug/quest-jump-visibility.ts:projectEnemyAvailabilitySwitches': 71,
  'src/debug/quest-jump-index.ts:buildIndex': 68,
  'src/domain/bag.ts:verifyBagState': 67,
};

const EMPTY_CATCH_ALLOWLIST = new Set<string>();
const DIRECT_WEB_STORAGE_ALLOWLIST = new Set<string>([
  'src/application/device-storage.ts',
  'src/application/save-storage.ts',
]);
const DIRECT_WEB_STORAGE_GLOBALS = new Set<string>(['localStorage', 'sessionStorage']);

/** Phaser Scene 加载器上会直接下载运行时资源的成员。 */
const SCENE_LOAD_METHODS = new Set<string>([
  'image',
  'spritesheet',
  'atlas',
  'multiatlas',
  'audio',
  'video',
  'json',
  'xml',
  'text',
  'html',
  'binary',
  'bitmapFont',
  'tilemapTiledJSON',
  'tilemapCSV',
  'plugin',
  'scene',
  'pack',
  'animation',
]);
const DIRECT_SCENE_LOAD_ALLOWLIST = new Set<string>(['src/rendering/scene-assets.ts']);
const HARDCODED_SERVICE_URL = /^https?:\/\//;
const ALLOWED_URL_LITERALS = new Set<string>(['http://www.w3.org/2000/svg']);

const STALE_WORK_REF = new RegExp('\\bwork/(?:findings|tools)/');
const TS_SUPPRESSION_REF = /@ts-(?:ignore|expect-error|nocheck)\b/;

function isPropertyOrDeclName(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return true;
  if (ts.isQualifiedName(parent) && parent.right === id) return true;
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === id
  ) {
    return true;
  }
  if (ts.isBindingElement(parent) && (parent.propertyName === id || parent.name === id)) return true;
  if ((ts.isParameter(parent) || ts.isVariableDeclaration(parent)) && parent.name === id) return true;
  if (ts.isImportSpecifier(parent) && (parent.propertyName === id || parent.name === id)) return true;
  if (ts.isTypeReferenceNode(parent) || ts.isTypeParameterDeclaration(parent)) return true;
  return false;
}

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

function cyclomaticComplexity(fnNode: FunctionWithBody): number {
  let complexity = 1;
  const walk = (node: ts.Node): void => {
    if (node !== fnNode && isFunctionWithBody(node)) return;
    if (
      ts.isIfStatement(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isCaseClause(node) ||
      ts.isCatchClause(node) ||
      ts.isConditionalExpression(node)
    ) {
      complexity++;
    } else if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        complexity++;
      }
    }
    ts.forEachChild(node, walk);
  };
  if (fnNode.body) walk(fnNode.body);
  return complexity;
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
      if (TS_SUPPRESSION_REF.test(comment)) {
        const line = content.slice(0, scanner.getTokenStart()).split('\n').length;
        violations.push({ file: rel, line, rule: 'no-ts-suppression', message: 'TypeScript suppression directive is forbidden' });
      }
    }
    token = scanner.scan();
  }
}

export function lintCode(rootDir: string): LintViolation[] {
  const violations: LintViolation[] = [];
  const roots = [path.join(rootDir, 'src'), path.join(rootDir, 'tools')];
  const files = roots.flatMap(dir => collectTsFiles(dir)).concat(collectTsFiles(path.join(rootDir, 'tests')));

  for (const fullPath of files) {
    const rel = toPosix(path.relative(rootDir, fullPath));
    const content = fs.readFileSync(fullPath, 'utf8');
    const sourceFile = ts.createSourceFile(fullPath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const isTests = rel.startsWith('tests/');
    const isSrcOrTools = rel.startsWith('src/') || rel.startsWith('tools/');
    const isSrcNonGenerated = rel.startsWith('src/') && !rel.startsWith('src/generated/');
    const isRendering = rel.startsWith('src/rendering/') && !DIRECT_SCENE_LOAD_ALLOWLIST.has(rel);
    const isInSrc = rel.startsWith('src/');

    if (isTests && rel.endsWith('.test.ts') && path.posix.dirname(rel) !== 'tests') {
      violations.push({
        file: rel,
        line: 1,
        rule: 'no-nested-test-file',
        message: 'Test entrypoints must stay flat in tests/*.test.ts',
      });
    }

    if (isSrcNonGenerated) {
      const lineCount = content.split('\n').length;
      const maxLines = DEFAULT_MAX_FILE_LINES;
      if (lineCount > maxLines) {
        violations.push({ file: rel, line: 1, rule: 'max-file-lines', message: `File has ${lineCount} lines (limit ${maxLines})` });
      }
    }

    if (isSrcOrTools) collectCommentViolations(rel, content, violations);

    const visit = (node: ts.Node): void => {
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

      if (isSrcOrTools && node.kind === ts.SyntaxKind.AnyKeyword) {
        violations.push({ file: rel, line, rule: 'no-explicit-any', message: 'Explicit `any` is forbidden' });
      }

      if (isSrcOrTools && ts.isImportTypeNode(node)) {
        violations.push({ file: rel, line, rule: 'no-inline-import-type', message: 'Use top-level `import type` instead of inline `import(...)` type expressions' });
      }

      if (
        ts.isEnumDeclaration(node) ||
        (ts.isModuleDeclaration(node) && node.body && !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient)) ||
        ts.isParameterPropertyDeclaration(node, node.parent)
      ) {
        violations.push({ file: rel, line, rule: 'no-non-erasable-syntax', message: 'Non-erasable TypeScript syntax is forbidden' });
      }

      if (isSrcOrTools && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && STALE_WORK_REF.test(node.text)) {
        violations.push({ file: rel, line, rule: 'no-stale-work-ref', message: 'Stale work/findings or work/tools string reference' });
      }

      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && isInSrc) {
        if (HARDCODED_SERVICE_URL.test(node.text) && !ALLOWED_URL_LITERALS.has(node.text)) {
          violations.push({
            file: rel,
            line,
            rule: 'no-hardcoded-service-url',
            message: `Service URL "${node.text}" is hardcoded; read it from application/endpoints.ts`,
          });
        }
      }

      if (isSrcNonGenerated && ts.isPropertyAccessExpression(node) && node.name.text === 'toast') {
        violations.push({
          file: rel,
          line,
          rule: 'no-blocking-toast',
          message: 'Blocking toast is forbidden; use GameUI.showInstant',
        });
      }

      if (
        isSrcNonGenerated &&
        ((ts.isIdentifier(node) && node.text === 'feedbackText') ||
          ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === 'feedbackText'))
      ) {
        violations.push({
          file: rel,
          line,
          rule: 'no-feedback-text',
          message: 'QuestGoal.feedbackText was removed; return results as data instead',
        });
      }

      if (
        isRendering &&
        ts.isPropertyAccessExpression(node) &&
        SCENE_LOAD_METHODS.has(node.name.text) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'load'
      ) {
        violations.push({
          file: rel,
          line,
          rule: 'no-direct-scene-load',
          message: 'Phaser resource downloads must go through loadSceneAssets',
        });
      }

      if (isSrcOrTools && ts.isCatchClause(node) && node.block.statements.length === 0 && !EMPTY_CATCH_ALLOWLIST.has(rel)) {
        const inner = content.slice(node.block.getStart(sourceFile) + 1, node.block.getEnd() - 1).trim();
        if (!inner) {
          violations.push({ file: rel, line, rule: 'no-empty-catch', message: 'Empty catch block without explanatory comment' });
        }
      }

      if (
        isSrcNonGenerated &&
        !DIRECT_WEB_STORAGE_ALLOWLIST.has(rel) &&
        ts.isIdentifier(node) &&
        DIRECT_WEB_STORAGE_GLOBALS.has(node.text) &&
        !isPropertyOrDeclName(node)
      ) {
        violations.push({
          file: rel,
          line,
          rule: 'no-direct-web-storage',
          message: `Direct \`${node.text}\` access is forbidden outside device-storage.ts / save-storage.ts`,
        });
      }

      if (isSrcNonGenerated && isFunctionWithBody(node) && node.body) {
        const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
        const length = endLine - line + 1;
        const label = functionLabel(node);
        const key = `${rel}:${label}`;
        const maxFunc = DEFAULT_MAX_FUNCTION_LINES;
        if (length > maxFunc) {
          violations.push({ file: rel, line, rule: 'max-function-lines', message: `Function ${label} has ${length} lines (limit ${maxFunc})` });
        }
        const complexity = cyclomaticComplexity(node);
        const maxComplexity = COMPLEXITY_RATCHET[key] ?? DEFAULT_MAX_COMPLEXITY;
        if (complexity > maxComplexity) {
          violations.push({
            file: rel,
            line,
            rule: 'max-cyclomatic-complexity',
            message: `Function ${label} has cyclomatic complexity ${complexity} (limit ${maxComplexity})`,
          });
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
