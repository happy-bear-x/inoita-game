import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  extractNpmRunScripts,
  extractRelativeMarkdownLinks,
  extractRepoCodePaths,
  lintWiki,
  MAX_SUBDIR_AGENTS_LINES,
} from '../tools/lint-wiki.ts';

async function buildMinimalWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'inoita-wiki-lint-'));
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts: { typecheck: 'tsc --noEmit', 'lint:wiki': 'node tools/lint-wiki.ts' } }),
    'utf8',
  );
  await writeFile(path.join(root, 'src', 'app.ts'), 'export const ok = 1;\n', 'utf8');
  await writeFile(
    path.join(root, 'AGENTS.md'),
    '# Root Rules\n\n入口见 [知识库目录](docs/index.md)，运行 `npm run typecheck` 与 `npm run lint:wiki`。\n',
    'utf8',
  );
  await symlink('AGENTS.md', path.join(root, 'CLAUDE.md'));

  await writeFile(
    path.join(root, 'src', 'AGENTS.md'),
    '# src\n\n核心入口 `src/app.ts`，关联 [架构总览](../docs/architecture.md)。\n',
    'utf8',
  );
  await symlink('AGENTS.md', path.join(root, 'src', 'CLAUDE.md'));

  await writeFile(
    path.join(root, 'docs', 'index.md'),
    [
      '# Wiki Index',
      '',
      '- [架构总览](architecture.md)',
      '- [演进日志](log.md)',
      '- [根规则](../AGENTS.md)',
      '- [源码规则](../src/AGENTS.md)',
      '',
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    path.join(root, 'docs', 'log.md'),
    '# Wiki Log\n\n## [2026-11-30] ingest | 初始化知识库\n\n- 移除旧文件 `src/legacy-removed.ts`，建立基础架构页。\n',
    'utf8',
  );
  await writeFile(
    path.join(root, 'docs', 'architecture.md'),
    [
      '---',
      'type: architecture',
      'title: 系统架构',
      'updated: 2026-11-30',
      'sources:',
      '  - src/app.ts',
      '---',
      '',
      '# 系统架构',
      '',
      '详见 [源码目录护栏](../src/AGENTS.md) 与 `src/app.ts`。通配 `src/story-*.ts` 与示例代码 `[假链接](missing.md)` 不误报。',
      '',
    ].join('\n'),
    'utf8',
  );
  return root;
}

test('extractRelativeMarkdownLinks, extractRepoCodePaths and extractNpmRunScripts handle code fences and wildcards safely', () => {
  const sample = [
    '正常链接 [架构](architecture.md#state) 与 [规则](../AGENTS.md)。',
    '外链 [网站](https://catgo.online/path) 与锚点 [本页](#top) 忽略。',
    '行内代码 `[伪链接](not-a-real-file.md)`、`src/app.ts`、`src/domain/story-*.ts`、`src/ui/`。',
    '命令 `npm run lint:wiki`、`npm run atlas:{icons,props}`、`npm run typecheck`。',
    '```markdown',
    '[代码块内链接](also-ignored.md) `src/inside-fence.ts`',
    '```',
  ].join('\n');
  assert.deepEqual(extractRelativeMarkdownLinks(sample), ['architecture.md', '../AGENTS.md']);
  assert.deepEqual(extractRepoCodePaths(sample), ['src/app.ts', 'src/ui']);
  assert.deepEqual(extractNpmRunScripts(sample), ['lint:wiki', 'typecheck']);
});

test('minimal compliant workspace passes lintWiki and tolerates historical paths in log.md', async () => {
  const root = await buildMinimalWorkspace();
  try {
    const result = lintWiki(root);
    assert.equal(result.ok, true, result.errors.join('\n'));
    assert.deepEqual(result.wikiPages, ['docs/architecture.md']);
    assert.deepEqual(result.agentFiles, ['AGENTS.md', 'src/AGENTS.md']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('lintWiki catches missing frontmatter, stale sources/code paths/scripts, orphan pages, dead links, missing wiki backlink, line bloat and broken symlinks', async () => {
  const root = await buildMinimalWorkspace();
  try {
    // 1. 孤儿页 + 缺失 frontmatter
    await writeFile(path.join(root, 'docs', 'orphan.md'), '# 孤儿页\n', 'utf8');
    // 2. sources 指向不存在源码、正文反引号失效路径、失效 npm 脚本 & Markdown 相对死链
    await writeFile(
      path.join(root, 'docs', 'architecture.md'),
      [
        '---',
        'type: architecture',
        'title: 系统架构',
        'updated: 2026-11-30',
        'sources:',
        '  - src/deleted-file.ts',
        '---',
        '',
        '死链 [不存在](ghost.md)，正文失效路径 `src/missing-in-prose.ts`，失效命令 `npm run ghost:script`。',
      ].join('\n'),
      'utf8',
    );
    // 3. 子目录 AGENTS.md 缺少 docs/ 链接且超出行数上限，同时删除 src/CLAUDE.md 软链
    await writeFile(
      path.join(root, 'src', 'AGENTS.md'),
      Array.from({ length: MAX_SUBDIR_AGENTS_LINES + 5 }, (_, index) => `- line ${index + 1}`).join('\n') + '\n',
      'utf8',
    );
    await unlink(path.join(root, 'src', 'CLAUDE.md'));
    // 4. 破坏 log.md 标题格式
    await writeFile(path.join(root, 'docs', 'log.md'), '# 空日志\n', 'utf8');

    const result = lintWiki(root);
    assert.equal(result.ok, false);
    const joined = result.errors.join('\n');
    assert.match(joined, /docs\/orphan\.md: 缺少顶层 YAML frontmatter/);
    assert.match(joined, /发现孤儿 Wiki 页.*docs\/orphan\.md/);
    assert.match(joined, /frontmatter\.sources 引用的路径不存在: "src\/deleted-file\.ts"/);
    assert.match(joined, /存在失效的相对链接 "ghost\.md"/);
    assert.match(joined, /正文引用的代码路径不存在 "src\/missing-in-prose\.ts"/);
    assert.match(joined, /引用的 npm 脚本不存在 "npm run ghost:script"/);
    assert.match(joined, /src\/AGENTS\.md: 行数超出护栏上限/);
    assert.match(joined, /src\/AGENTS\.md: 子目录护栏缺少指向 docs\/ 概念页的有效相对链接/);
    assert.match(joined, /src\/AGENTS\.md: 缺少同目录的 src\/CLAUDE\.md 符号链接/);
    assert.match(joined, /docs\/log\.md: 至少需要包含一条标准日志标题/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('repository LLM Wiki and AGENTS.md guardrails pass lintWiki', () => {
  const repoRoot = fileURLToPath(new URL('../', import.meta.url));
  const result = lintWiki(repoRoot);
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.ok(result.wikiPages.length >= 11);
  assert.ok(result.agentFiles.length >= 20);
  for (const required of ['docs/architecture.md', 'docs/ui-and-rendering.md', 'docs/patches.md']) {
    assert.ok(result.wikiPages.includes(required), `缺少核心 Wiki 页 ${required}`);
  }
  for (const required of ['AGENTS.md', 'src/AGENTS.md', 'src/domain/AGENTS.md', 'tools/AGENTS.md']) {
    assert.ok(result.agentFiles.includes(required), `缺少核心目录护栏 ${required}`);
  }
});
