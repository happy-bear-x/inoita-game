import fs from 'node:fs/promises';
import path from 'node:path';

interface ContentManifest {
  schema: 1;
  contentVersion: string;
  required: Record<string, string[]>;
}

const CONTENT_MANIFEST_FILENAME = 'content-manifest.json';

const CONTENT_REQUIRED_KEYS: Readonly<Record<string, readonly string[]>> = {
  'content/campaign.json': ['version', 'start', 'scripts', 'quests'],
  'content/battle.json': ['classes', 'skills', 'enemies'],
};

export async function buildContentManifest(contentDir: string, contentVersion: string): Promise<ContentManifest> {
  const required: Record<string, string[]> = {};
  for (const [file, keys] of Object.entries(CONTENT_REQUIRED_KEYS)) {
    const relative = file.replace(/^content\//, '');
    const value = JSON.parse(await fs.readFile(path.join(contentDir, relative), 'utf8')) as Record<string, unknown>;
    for (const key of keys) if (!(key in value)) throw new Error(`内容清单缺少必需字段：${file} ${key}`);
    required[file] = [...keys];
  }
  return { schema: 1, contentVersion, required };
}

export async function writeContentManifest(outputDir: string, contentDir: string, contentVersion: string): Promise<ContentManifest> {
  const manifest = await buildContentManifest(contentDir, contentVersion);
  await fs.writeFile(path.join(outputDir, CONTENT_MANIFEST_FILENAME), JSON.stringify(manifest) + '\n');
  return manifest;
}
