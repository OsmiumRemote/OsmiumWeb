import { DOM_CODE_TO_VK } from "./protocol.js";

export const KEYBOARD_ROWS = [
  [["Esc","Escape"],...Array.from({length:12},(_,i)=>[`F${i+1}`,`F${i+1}`]),["PrtSc","PrintScreen"],["ScrLk","ScrollLock"],["Pause","Pause"]],
  [["`","Backquote"],...Array.from("1234567890",x=>[x,`Digit${x}`]),["-","Minus"],["=","Equal"],["⌫","Backspace"],["Ins","Insert"],["Home","Home"],["PgUp","PageUp"],["Num","NumLock"],["/","NumpadDivide"],["*","NumpadMultiply"],["−","NumpadSubtract"]],
  [["Tab","Tab"],...Array.from("QWERTYUIOP",x=>[x,`Key${x}`]),["[","BracketLeft"], ["]","BracketRight"],["\\","Backslash"],["Del","Delete"],["End","End"],["PgDn","PageDown"],["7","Numpad7"],["8","Numpad8"],["9","Numpad9"],["+","NumpadAdd"]],
  [["Caps","CapsLock"],...Array.from("ASDFGHJKL",x=>[x,`Key${x}`]),[";","Semicolon"],["'","Quote"],["Enter","Enter"],["4","Numpad4"],["5","Numpad5"],["6","Numpad6"]],
  [["Shift","ShiftLeft"],...Array.from("ZXCVBNM",x=>[x,`Key${x}`]),[",","Comma"],[".","Period"],["/","Slash"],["Shift","ShiftRight"],["↑","ArrowUp"],["1","Numpad1"],["2","Numpad2"],["3","Numpad3"],["Enter","NumpadEnter"]],
  [["Ctrl","ControlLeft"],["Win","MetaLeft"],["Alt","AltLeft"],["Space","Space"],["Alt","AltRight"],["Win","MetaRight"],["Menu","ContextMenu"],["Ctrl","ControlRight"],["←","ArrowLeft"],["↓","ArrowDown"],["→","ArrowRight"],["0","Numpad0"],[".","NumpadDecimal"]]
];

export function keySpec(code) {
  return DOM_CODE_TO_VK[code] || null;
}


