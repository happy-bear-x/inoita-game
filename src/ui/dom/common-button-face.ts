import { COMMON_BUTTON } from '../common-button.ts';

export function paintCommonButtonFace(element:HTMLElement,url:string,cap:string):void {
  Object.assign(element.style,{
    boxSizing:'border-box',borderStyle:'solid',borderColor:'transparent',
    borderWidth:`0 ${cap}`,borderImageSource:`url(${JSON.stringify(url)})`,
    borderImageSlice:`0 ${COMMON_BUTTON.cap} fill`,borderImageWidth:`0 ${cap}`,borderImageRepeat:'stretch',
  });
}
