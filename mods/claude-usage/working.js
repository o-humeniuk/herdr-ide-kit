// A working agent's icon in the sidebar and the tab row, instead of Herdr's turning circle at the other end of the row: it
// slowly fades and comes back. One time in ten the sidebar plays the Terminator. The installer puts this file into the
// kit's copies of those two mods. The loops run natively, without a render, and only while they are drawn.
import { div, svg, image } from "gpui-kit";
import { agents, checking, window } from "herdr";

export function breathing(program, t, ink) {
  const icon = program.tint ? svg(program.icon).text_color(ink ?? t.foreground) : image(program.icon);
  return div().size(14).flex_none().child(icon.size(14)).loop("opacity", { from: 1, to: 0.35, period: 2800 });
}

// Which of its ten turns the clock is at, and how long one is. The Terminator has the first.
const TURN = 10000, turn = () => Math.floor(Date.now() / TURN) % 10;

// The sidebar's icon.
export const working = (program, t) => turn() === 0 ? terminator(program, t) : breathing(program, t);

// Draws the sidebar again as the Terminator comes and goes, while the window shows and an agent works.
export function workingStart(cx) {
  if (checking()) return;
  cx.spawn(async cx => {
    for (;;) {
      await cx.sleep(TURN - Date.now() % TURN + 20);
      if (turn() < 2 && window()?.visible !== false && agents().some(a => a.status === "working")) cx.notify();
    }
  });
}

// Drawn in units of a stage of 34 x 24 and shown at this scale.
const SCALE = 0.76, k = n => n * SCALE;
const CLAUDE = "#D97757", CODEX = "#8f9bff", STEEL = "#ff6a3d", BLACK = "#0b0c0e";
const box = (left, top, w, h, colour, round = 1) => div().absolute().left(k(left)).top(k(top)).w(k(w)).h(k(h)).rounded(round).when(Boolean(colour), el => el.bg(colour));
const sink = (el, from, to) => el.loop("top", { from: k(from), to: k(to), period: 4600 });

// Dark glasses, the right eye glowing red through them; lenses of w x h.
const glasses = (left, top, w, h) => box(left, top, w * 2 + 2, h)
  .child(box(0, 0, w, h, BLACK)).child(box(w + 2, 0, w, h, BLACK)).child(box(0, 0, w * 2 + 2, 1.2, BLACK, 0))
  .child(box(w * 1.5 + 2 - h * 0.35, h * 0.15, h * 0.7, h * 0.7, "#ff2a2a", 2).loop("opacity", { from: 1, to: 0.45, period: 900 }));

// It sinks into the molten steel, its thumb last, and is back. It takes no more room in the row than the icon: the stage
// lies over the icon's place and the gaps beside it. Claude's picture is flatter than Codex's: it is drawn larger, and
// stands in the steel up to its body.
function terminator(program, t) {
  const claude = String(program.icon).includes("claude"), skin = program.tint ? t.foreground : claude ? CLAUDE : CODEX;
  const picture = size => (program.tint ? svg(program.icon).text_color(skin) : image(program.icon)).size(k(size));
  return div().relative().size(14).flex_none().child(div().absolute().left(-6).top(-2).w(k(34)).h(k(24))
    .child(box(1, -4, 34, 23.5, null, 0).overflow_hidden()
      .child(claude
        ? sink(box(0, 7, 23, 23), 7, 20).child(picture(22.8)).child(glasses(5.3, 7.3, 5.1, 3.8))
        : sink(box(2, 5, 19, 19), 5, 24).child(picture(19)).child(glasses(2.1, 7.4, 6.4, 4.1)))
      .child(sink(box(24.5, 10, 5, 16), 10, 15.5)
        .child(box(1.5, 6, 2.2, 10, skin)).child(box(0, 3, 5, 4.2, skin)).child(box(0, 0, 2, 4.5, skin))))
    .child(box(0, 19, 32, 4, STEEL).loop("opacity", { from: 0.75, to: 1, period: 1100 })));
}
