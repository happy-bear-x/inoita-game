import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type WikiPageType = 'architecture' | 'subsystem' | 'operations' | 'governance';

export interface WikiFrontmatter {
  type: WikiPageType;
  title: string;
  updated: string;
  sources: string[];
  related: string[];
}

export interface WikiLintResult {
  ok: boolean;
  errors: string[];
  wikiPages: string[];
  agentFiles: string[];
}

const VALID_TYPES = new Set<string>(['architecture', 'subsystem', 'operations', 'governance']);
const IGNORED_DIRS = new Set<string>([
  '.git',
  'node_modules',
  'dist',
  'test-results',
  '.releases',
  'asset-archive',
  'apk-out',
  '.cloud-save',
  '.cloud-save-dev',
  '.diagnostics',
  '.serena',
  '.claude',
  '.agents',
]);

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseWikiFrontmatter(
  content: string,
  relFile: string,
): { frontmatter?: WikiFrontmatter; errors: string[] } {
  const errors: string[] = [];
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { errors: [`${relFile}: 缺少顶层 YAML frontmatter（--- ... ---）`] };
  }
  const endIndex = normalized.indexOf('\n---\n', 4);
  if (endIndex === -1) {
    return { errors: [`${relFile}: YAML frontmatter 未闭合`] };
  }

  const block = normalized.slice(4, endIndex);
  const scalars = new Map<string, string>();
  const lists = new Map<string, string[]>();
  let currentListKey: string | undefined;

  for (const rawLine of block.split('\n')) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue;
    const listMatch = rawLine.match(/^\s*-\s+(.+?)\s*$/);
    if (listMatch) {
      if (!currentListKey) {
        errors.push(`${relFile}: frontmatter 列表项缺少所属键: "${rawLine}"`);
        continue;
      }
      const value = unquoteYaml(listMatch[1]!);
      if (value) lists.get(currentListKey)!.push(value);
      continue;
    }

    const kvMatch = rawLine.match(/^([a-zA-Z_][a-zA-Z0-9_-]*):\s*(.*)$/);
    if (!kvMatch) {
      errors.push(`${relFile}: 无法解析 frontmatter 行: "${rawLine}"`);
      currentListKey = undefined;
      continue;
    }
    const key = kvMatch[1]!;
    const rest = kvMatch[2]!.trim();
    if (!rest) {
      currentListKey = key;
      if (!lists.has(key)) lists.set(key, []);
    } else if (rest === '[]') {
      currentListKey = undefined;
      lists.set(key, []);
    } else {
      currentListKey = undefined;
      scalars.set(key, unquoteYaml(rest));
    }
  }

  const pageType = scalars.get('type') ?? '';
  if (!VALID_TYPES.has(pageType)) {
    errors.push(
      `${relFile}: frontmatter.type 必须是 architecture | subsystem | operations | governance，当前为 "${pageType || '(空)'}"`,
    );
  }

  const title = scalars.get('title') ?? '';
  if (!title) {
    errors.push(`${relFile}: frontmatter.title 不能为空`);
  }

  const updated = scalars.get('updated') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(updated)) {
    errors.push(`${relFile}: frontmatter.updated 必须是 YYYY-MM-DD 格式，当前为 "${updated || '(空)'}"`);
  }

  const sources = lists.get('sources') ?? [];
  if (sources.length === 0) {
    errors.push(`${relFile}: frontmatter.sources 至少需要列出 1 个权威源码、内容或测试路径`);
  }

  const related = lists.get('related') ?? [];
  if (errors.length > 0) return { errors };

  return {
    frontmatter: {
      type: pageType as WikiPageType,
      title,
      updated,
      sources,
      related,
    },
    errors,
  };
}

function stripCodeFromMarkdown(markdown: string): string {
  const withoutFences = markdown.replace(/^(?:```|~~~)[\s\S]*?^(?:```|~~~)[ \t]*$/gm, '');
  return withoutFences.replace(/`[^`\n]+`/g, '');
}

export function extractRelativeMarkdownLinks(markdown: string): string[] {
  const stripped = stripCodeFromMarkdown(markdown.replace(/\r\n/g, '\n'));
  const targets: string[] = [];
  const linkPattern = /!?\[[^\]]*\]\(([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = linkPattern.exec(stripped)) !== null) {
    let rawTarget = match[1]!.trim();
    if (!rawTarget) continue;
    if (rawTarget.startsWith('<') && rawTarget.endsWith('>')) {
      rawTarget = rawTarget.slice(1, -1).trim();
    } else {
      const spaceIdx = rawTarget.search(/\s+['"]/);
      if (spaceIdx !== -1) rawTarget = rawTarget.slice(0, spaceIdx).trim();
    }
    if (
      !rawTarget ||
      rawTarget.startsWith('#') ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawTarget)
    ) {
      continue;
    }
    const cleanPath = rawTarget.split('#')[0]!.split('?')[0]!.trim();
    if (cleanPath) targets.push(cleanPath);
  }
  return targets;
}

function scanAgentAndClaudeFiles(
  rootDir: string,
): { agentFiles: string[]; claudeFiles: string[] } {
  const agentFiles: string[] = [];
  const claudeFiles: string[] = [];

  function walk(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.build-') || IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        if (entry.name === 'CLAUDE.md') {
          claudeFiles.push(toPosix(path.relative(rootDir, fullPath)));
        }
        continue;
      }
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (entry.isFile()) {
        if (entry.name === 'AGENTS.md') {
          agentFiles.push(toPosix(path.relative(rootDir, fullPath)));
        } else if (entry.name === 'CLAUDE.md') {
          claudeFiles.push(toPosix(path.relative(rootDir, fullPath)));
        }
      }
    }
  }

  walk(rootDir);
  agentFiles.sort();
  claudeFiles.sort();
  return { agentFiles, claudeFiles };
}

export function lintWiki(rootDir: string): WikiLintResult {
  const resolvedRoot = path.resolve(rootDir);
  const errors: string[] = [];
  const docsDir = path.join(resolvedRoot, 'docs');

  if (!fs.existsSync(docsDir) || !fs.statSync(docsDir).isDirectory()) {
    return {
      ok: false,
      errors: ['docs/: 缺少 Wiki 目录'],
      wikiPages: [],
      agentFiles: [],
    };
  }

  const indexFile = path.join(docsDir, 'index.md');
  const logFile = path.join(docsDir, 'log.md');
  if (!fs.existsSync(indexFile)) {
    errors.push('docs/index.md: 缺少全局 Wiki 导航目录');
  }
  if (!fs.existsSync(logFile)) {
    errors.push('docs/log.md: 缺少 Wiki 编译与巡检日志');
  } else {
    const logContent = fs.readFileSync(logFile, 'utf8').replace(/\r\n/g, '\n');
    if (!/^## \[\d{4}-\d{2}-\d{2}\] (?:ingest|update|lint) \| .+/m.test(logContent)) {
      errors.push(
        'docs/log.md: 至少需要包含一条标准日志标题，格式为 "## [YYYY-MM-DD] ingest|update|lint | 摘要"',
      );
    }
  }

  const docEntries = fs
    .readdirSync(docsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort();

  for (const subEntry of fs.readdirSync(docsDir, { withFileTypes: true })) {
    if (subEntry.isDirectory()) {
      errors.push(`docs/${subEntry.name}: docs/ 下保持扁平概念页结构，不应存在未登记子目录`);
    }
  }

  const wikiPages = docEntries
    .filter((name) => name !== 'index.md' && name !== 'log.md')
    .map((name) => `docs/${name}`);

  for (const name of docEntries) {
    if (name === 'index.md' || name === 'log.md') continue;
    const relDoc = `docs/${name}`;
    const fullDoc = path.join(docsDir, name);
    const content = fs.readFileSync(fullDoc, 'utf8');
    const parsed = parseWikiFrontmatter(content, relDoc);
    errors.push(...parsed.errors);
    if (!parsed.frontmatter) continue;

    for (const sourceRel of parsed.frontmatter.sources) {
      const target = path.resolve(resolvedRoot, sourceRel);
      const relBack = path.relative(resolvedRoot, target);
      if (relBack.startsWith('..') || path.isAbsolute(relBack)) {
        errors.push(`${relDoc}: frontmatter.sources 不允许越出仓库根目录: "${sourceRel}"`);
        continue;
      }
      if (!fs.existsSync(target)) {
        errors.push(`${relDoc}: frontmatter.sources 引用的路径不存在: "${sourceRel}"`);
      }
    }

    for (const relatedDoc of parsed.frontmatter.related) {
      if (relatedDoc === name) {
        errors.push(`${relDoc}: frontmatter.related 不应引用自身: "${relatedDoc}"`);
        continue;
      }
      const targetDoc = path.resolve(docsDir, relatedDoc);
      if (path.dirname(targetDoc) !== docsDir || !fs.existsSync(targetDoc)) {
        errors.push(`${relDoc}: frontmatter.related 指向的 Wiki 页不存在: "${relatedDoc}"`);
      }
    }
  }

  const { agentFiles, claudeFiles } = scanAgentAndClaudeFiles(resolvedRoot);
  const agentDirSet = new Set(agentFiles.map((file) => path.posix.dirname(file)));

  for (const agentRel of agentFiles) {
    const dirRel = path.posix.dirname(agentRel);
    const claudeAbs = path.join(resolvedRoot, dirRel === '.' ? '' : dirRel, 'CLAUDE.md');
    const claudeRel = dirRel === '.' ? 'CLAUDE.md' : `${dirRel}/CLAUDE.md`;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(claudeAbs);
    } catch {
      errors.push(`${agentRel}: 缺少同目录的 ${claudeRel} 符号链接`);
      continue;
    }
    if (!stat.isSymbolicLink()) {
      errors.push(`${claudeRel}: 必须是指向 AGENTS.md 的符号链接，不能是独立普通文件`);
      continue;
    }
    const linkTarget = fs.readlinkSync(claudeAbs);
    const resolvedTarget = path.resolve(path.dirname(claudeAbs), linkTarget);
    const expectedTarget = path.join(path.dirname(claudeAbs), 'AGENTS.md');
    if (resolvedTarget !== expectedTarget) {
      errors.push(`${claudeRel}: 符号链接目标错误（当前指向 "${linkTarget}"，应指向 "AGENTS.md"）`);
    }
  }

  for (const claudeRel of claudeFiles) {
    const dirRel = path.posix.dirname(claudeRel);
    if (!agentDirSet.has(dirRel)) {
      errors.push(`${claudeRel}: 存在孤立的 CLAUDE.md，同目录缺少 AGENTS.md`);
    }
  }

  if (fs.existsSync(indexFile)) {
    const indexContent = fs.readFileSync(indexFile, 'utf8');
    const indexResolvedTargets = new Set<string>();
    for (const linkTarget of extractRelativeMarkdownLinks(indexContent)) {
      const absTarget = path.resolve(docsDir, linkTarget);
      indexResolvedTargets.add(toPosix(path.relative(resolvedRoot, absTarget)));
    }

    for (const wikiPage of wikiPages) {
      if (!indexResolvedTargets.has(wikiPage)) {
        errors.push(`docs/index.md: 发现孤儿 Wiki 页（未在 index.md 建立链接）: "${wikiPage}"`);
      }
    }
    if (fs.existsSync(logFile) && !indexResolvedTargets.has('docs/log.md')) {
      errors.push('docs/index.md: 未链接演进日志 "docs/log.md"');
    }
    for (const agentRel of agentFiles) {
      if (!indexResolvedTargets.has(agentRel)) {
        errors.push(`docs/index.md: 未索引目录护栏文件 "${agentRel}"`);
      }
    }
  }

  const markdownFilesToCheck = [
    ...docEntries.map((name) => `docs/${name}`),
    ...agentFiles,
    ...['README.md', 'README.zh-CN.md'].filter((name) =>
      fs.existsSync(path.join(resolvedRoot, name)),
    ),
  ];

  for (const relMd of markdownFilesToCheck) {
    const absMd = path.join(resolvedRoot, relMd);
    const content = fs.readFileSync(absMd, 'utf8');
    for (const rawLink of extractRelativeMarkdownLinks(content)) {
      const resolvedLink = path.resolve(path.dirname(absMd), rawLink);
      if (!fs.existsSync(resolvedLink)) {
        errors.push(`${relMd}: 存在失效的相对链接 "${rawLink}"`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    wikiPages,
    agentFiles,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const result = lintWiki(root);
  if (!result.ok) {
    console.error(`LLM Wiki 巡检失败（共 ${result.errors.length} 处问题）：`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
  } else {
    console.log(
      `LLM Wiki 巡检通过：${result.wikiPages.length} 篇概念页、${result.agentFiles.length} 个 AGENTS.md 护栏、全部链接与源码锚点有效。`,
    );
  }
}
