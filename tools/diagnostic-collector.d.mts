import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * 诊断上报中间件：处理 POST /__diagnostics/report，其它请求交给 next()。
 * `root` 必须是 story-game 项目根，日志写到 `<root>/.diagnostics/client-errors.jsonl`。
 */
export function createDiagnosticMiddleware(
  root: string,
): (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/** 判断诊断条目是否属于错误流。 */
export function isErrorEntry(entry: { kind?: unknown } | null | undefined): boolean;
