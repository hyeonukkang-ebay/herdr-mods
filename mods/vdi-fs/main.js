// VDI source viewer (read-only) for a Windows VDI behind the vdi-fs MCP server. No LLM tokens: curl only.
//   tree.js    the tabbed source tree (floating window via `mod.open:vdi-fs`, or a right-hand pane)
//   viewer.js  the popup that opens when a file is clicked: split diff (original | modified) or the file
// One mod, two faces: the popup is this same mod opened with props.view. Settings: config.js / README.md.
import { View } from "gpui-kit";
import { props } from "herdr";
import { TreePart } from "./tree.js";
import { ViewerPart } from "./viewer.js";

export default class VdiFiles extends View {
  init(_props, cx) {
    this.part = props()?.view ? new ViewerPart() : new TreePart();
    this.part.init(cx);
  }

  render(cx) {
    return this.part.render(cx);
  }
}
