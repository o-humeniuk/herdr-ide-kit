// A working agent's icon in the sidebar and the tab row, instead of Herdr's turning circle at the other end of the row: it
// slowly fades and comes back. The installer puts this file into the kit's copies of those two mods. The loop runs
// natively, without the script, and only while it is drawn.
import { div, svg, image } from "gpui-kit";

export function breathing(program, t, ink) {
  const icon = program.tint ? svg(program.icon).text_color(ink ?? t.foreground) : image(program.icon);
  return div().size(14).flex_none().child(icon.size(14)).loop("opacity", { from: 1, to: 0.35, period: 2800 });
}
