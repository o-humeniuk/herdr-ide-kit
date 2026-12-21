// A working agent's icon, instead of Herdr's turning circle at the other end of the row: in the sidebar and the tab row it
// plays a small act where it stands, in the pane header, right under the tab, it only breathes. The installer puts this file into the kit's copies of those
// three mods. The loops run natively, without a render, and only while they are drawn.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, checking, window } from "herdr";

// The acts are drawn on a stage of 38 x 24 and shown at this scale.
const SCALE = 0.85, k = n => n * SCALE;
const fade = (from, to, period) => ({ from, to, period });
const swing = (from, to, period, easing) => ({ from: k(from), to: k(to), period, ...(easing ? { easing } : {}) });
const at = (el, left, top) => el.absolute().left(k(left)).top(k(top));
const bar = (left, top, w, h, colour) => at(div(), left, top).w(k(w)).h(k(h)).rounded(k(Math.min(w, h) / 2)).bg(colour);
const FLOOR = 22;
// What moves up and down over the floor has a shadow that shrinks as it rises.
const shadow = (x, c, period) => at(h_flex(), x, FLOOR).w(k(21)).h(k(1.5)).justify_center()
  .child(div().h(k(1.5)).rounded(1).bg(c).loop("width", swing(18, 7, period)));
const STEEL = "#ff6a3d", CUP = "#d5d8dd", BALL = "#e08a4f";

// Dark glasses, the right eye glowing red through them; lenses of w x h.
const glasses = (left, top, w, h) => at(div(), left, top).w(k(w * 2 + 2)).h(k(h))
  .child(at(div(), 0, 0).w(k(w)).h(k(h)).rounded_b(1).bg("#0b0c0e")).child(at(div(), w + 2, 0).w(k(w)).h(k(h)).rounded_b(1).bg("#0b0c0e")).child(at(div(), 0, 0).w(k(w * 2 + 2)).h(k(1.2)).bg("#0b0c0e"))
  .child(bar(w * 1.5 + 2 - h * 0.35, h * 0.15, h * 0.7, h * 0.7, "#ff2a2a").loop("opacity", fade(1, 0.45, 900)));

// icon(size) is the agent's picture, standing on its feet; c the colour of work;
// x where one that plays alone stands. A loop swings there and back; so an act is made to look right both ways.
const ACTS = {
  // Jumps.
  hop: (box, icon, c, x) => box.child(at(icon(21), x, 1).loop("top", swing(1, -4, 850))).child(shadow(x, c, 850)),
  // Programs: taps along at a screen whose lines of code grow.
  code: (box, icon, c) => box.child(at(icon(19), 0, 3).loop("top", swing(3, 1.5, 380)))
    .child(at(div(), 21, 4).w(k(17)).h(k(14)).rounded(2).border(1.2).border_color(c)
      .child(bar(2, 2.3, 9, 1.4, c).loop("width", swing(2, 10, 1300))).child(bar(2, 5.2, 5, 1.4, c).loop("width", swing(9, 3, 1000)))
      .child(bar(2, 8.1, 7, 1.4, c).loop("width", swing(1, 8, 1700))))
    .child(bar(28.5, 18, 2, 4, c)).child(bar(0, FLOOR, 38, 1.5, c)),
  // Ducks behind its desk and looks over it.
  peek: (box, icon, c, x) => box.child(at(div(), x - 3, -1).w(k(27)).h(k(21)).overflow_hidden().child(at(icon(21), 3, 0).loop("top", swing(0, 21, 2600))))
    .child(bar(x - 2, 20, 25, 2.5, c)),
  // Lifts weights.
  lift: (box, icon, c) => box.child(at(icon(19), 9.5, 3))
    .child(at(h_flex(), 1, 8).w(k(36)).h(k(9)).items_center().loop("top", swing(8, -4, 1700))
      .child(div().w(k(3.5)).h(k(9)).rounded(1).bg(c)).child(div().flex_1().h(k(1.6)).bg(c)).child(div().w(k(3.5)).h(k(9)).rounded(1).bg(c)))
    .child(bar(6, FLOOR, 26, 1.5, c)),
  // A somersault. Only a one-colour picture can be turned, so Codex's icon does not have this one.
  flip: (box, _icon, c, x, turn) => box.child(at(turn(24).spin(1800), x - 1.5, 0).loop("top", swing(0, -3, 900))).child(shadow(x, c, 900)),
  // The Terminator: dark glasses, one red eye, sinks into the molten steel, its thumb last, and is back. Claude's
  // picture is flatter than Codex's: it is drawn larger, and stands in the steel up to its body.
  terminator: (box, icon, c, x, _turn, skin) => box
    .child(at(div(), 0, -4).w(k(36)).h(k(23.5)).overflow_hidden()
      .child(skin === CLAUDE
        ? at(div(), 0, 0).size(k(28)).loop("top", swing(0, 16, 4600)).child(at(icon(23.4), 2.3, 4)).child(glasses(6.5, 13, 6.5, 4.6))
        : at(div(), 3, 1).size(k(23)).loop("top", swing(1, 23, 4600)).child(at(icon(23), 0, 0)).child(glasses(2.6, 9, 7.7, 5)))
      .child(at(div(), 28, 8).w(k(6)).h(k(18)).loop("top", swing(8, 14, 4600))
        .child(bar(1.8, 7, 2.6, 11, skin)).child(at(div(), 0, 3.5).w(k(6)).h(k(5)).rounded(1).bg(skin)).child(bar(0, 0, 2.3, 5, skin))))
    .child(at(div(), 1, 19).w(k(36)).h(k(4.5)).rounded(1).bg(STEEL).loop("opacity", fade(0.75, 1, 1100))),
  // Has a coffee: the cup comes over and goes back.
  coffee: (box, icon, c) => box.child(at(icon(19), 0, 3))
    .child(at(h_flex(), 27, 12).items_center().loop("left", swing(27, 19, 2800))
      .child(div().w(k(8)).h(k(9)).rounded_b(2.5).bg(CUP)).child(div().w(k(3)).h(k(5)).rounded_r(2).border(1).border_color(CUP)))
    .child(bar(29.5, 6, 1.4, 4, CUP).loop("opacity", fade(0.1, 0.8, 1200))).child(bar(33, 4, 1.4, 5, CUP).loop("opacity", fade(0.8, 0.1, 1200)))
    .child(bar(0, FLOOR, 38, 1.5, c)),
  // Bounces a ball.
  ball: (box, icon, c) => box.child(at(icon(19), 0, 3).loop("top", swing(3, 2, 760)))
    .child(at(div(), 26, 14).size(k(8)).rounded(k(4)).bg(BALL).loop("top", swing(14, 0, 760, "ease-out"))).child(bar(0, FLOOR, 38, 1.5, c)),
  // Walks up and down in small steps, thinking.
  pace: (box, icon, c) => box.child(at(div(), 0, 2).size(k(19)).loop("left", swing(0, 19, 4200)).child(at(icon(19), 0, 1).loop("top", swing(1, -1, 420))))
    .child(bar(0, FLOOR, 38, 1.5, c)),
};
export const acts = Object.keys(ACTS);
// The acts that need no room beside the icon, for the narrow places: the folded sidebar, tabs squeezed together.
const ALONE = ["hop", "peek", "flip"];
// Claude's picture can be drawn in one colour. It is a flat creature with air above and below: it is drawn a fifth larger,
// which also puts its feet on the lower edge.
const CLAUDE = "#D97757";
// How long one act plays.
const ACT = 10000;

// Draws the view again as each act ends, while the window shows and an agent works. The clock picks the act, so the
// tab and the sidebar change together.
export function workingStart(cx) {
  if (checking()) return;
  cx.spawn(async cx => {
    for (;;) {
      await cx.sleep(ACT - Date.now() % ACT + 20);
      if (window()?.visible !== false && agents().some(a => a.status === "working")) cx.notify();
    }
  });
}

// `ink` colours an icon that has no colours of its own; `narrow` keeps to the icon's own room.
export function working(program, t, ink, narrow = false, act = null) {
  const claude = String(program.icon).includes("claude"), tint = ink ?? t.foreground;
  const list = (narrow ? ALONE : acts).filter(a => a !== "flip" || claude || program.tint);
  const icon = size => {
    const drawn = claude ? size * 1.2 : size;
    return div().size(k(size)).child(at((program.tint ? svg(program.icon).text_color(tint) : image(program.icon)).size(k(drawn)), (size - drawn) / 2, 0));
  };
  const turn = size => svg(program.icon).text_color(program.tint ? tint : CLAUDE).size(k(size));
  const name = act && list.includes(act) ? act : list[Math.floor(Date.now() / ACT) % list.length];
  // Taller than the row's text without making the row higher.
  return ACTS[name](div().relative().w(k(narrow ? 21 : 38)).h(k(24)).my(-4).flex_none(), icon, t.working, narrow ? 0 : 8.5, turn,
    program.tint ? tint : claude ? CLAUDE : "#8f9bff");
}

// The quiet one, for the pane header: the icon as it always is, slowly fading and coming back.
export function breathing(program, t, ink) {
  const icon = program.tint ? svg(program.icon).text_color(ink ?? t.foreground) : image(program.icon);
  return div().size(14).flex_none().child(icon.size(14)).loop("opacity", fade(1, 0.4, 2800));
}
