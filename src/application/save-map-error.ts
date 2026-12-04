/**
 * 读档或恢复云存档时，地图内容拉取失败（断网、超时或构建目录正在替换）。
 * 它表示网络/内容问题，不是存档损坏；云恢复遇到它应停止整批而不是标记槽位损坏。
 */
export class SaveMapLoadError extends Error {
  override readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'SaveMapLoadError';
    this.cause = cause;
  }
}

export function isSaveMapLoadError(error: unknown): error is SaveMapLoadError {
  return error instanceof SaveMapLoadError;
}
