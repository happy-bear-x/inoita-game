import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractRelativeMarkdownLinks, lintWiki } from '../tools/lint-wiki.ts';

async function buildMinimalWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'inoita-wiki-lint-'));
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src', 'app.ts'), 'export const ok = 1;\n', 'utf8');
  await writeFile(
    path.join(root, 'AGENTS.md'),
    '# Root Rules\n\n入口见 [知识库目录](docs/index.md)。\n',
    'utf8',
  );
  await symlink('AGENTS.md', path.join(root, 'CLAUDE.md'));

  await writeFile(
    path.join(root, 'src', 'AGENTS.md'),
    '# src\n\n关联 [架构总览](../docs/architecture.md)。\n',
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
    '# Wiki Log\n\n## [2026-11-30] ingest | 初始化知识库\n\n- 建立基础架构页。\n',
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
      '详见 [源码目录护栏](../src/AGENTS.md)。示例代码 `[假链接](missing.md)` 不计入校验。',
      '',
    ].join('\n'),
    'utf8',
  );
  return root;
}

test('extractRelativeMarkdownLinks ignores code blocks, inline code and external URLs', () => {
  const sample = [
    '正常链接 [架构](architecture.md#state) 与 [规则](../AGENTS.md)。',
    '外链 [网站](https://catgo.online/path) 与锚点 [本页](#top) 忽略。',
    '行内代码 `[伪链接](not-a-real-file.md)` 忽略。',
    '```markdown',
    '[代码块内链接](also-ignored.md)',
    '```',
  ].join('\n');
  assert.deepEqual(extractRelativeMarkdownLinks(sample), ['architecture.md', '../AGENTS.md']);
});

test('minimal compliant workspace passes lintWiki', async () => {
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

test('lintWiki catches missing frontmatter, stale sources, orphan pages, dead links and broken symlinks', async () => {
  const root = await buildMinimalWorkspace();
  try {
    // 1. 孤儿页 + 缺失 frontmatter
    await writeFile(path.join(root, 'docs', 'orphan.md'), '# 孤儿页\n', 'utf8');
    // 2. sources 指向不存在源码 & Markdown 相对死链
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
        '死链 [不存在](ghost.md)。',
      ].join('\n'),
      'utf8',
    );
    // 3. 删除 src/CLAUDE.md 软链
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
  assert.equal(result.wikiPages.length, 11);
  assert.equal(result.agentFiles.length, 20);
});
