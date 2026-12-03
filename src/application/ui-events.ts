export const UI_EVENTS = {
  /** 按钮被点选或键盘激活；`main.ts` 听它播选中音。 */
  select: 'ui-select',
  /** 取消当前输入：拖拽、滚动与按下态都要复位。 */
  cancelInput: 'ui-cancel-input',
  /** 小地图重排，载荷是它占用的高度。 */
  minimapLayout: 'minimap-layout',
} as const;
