// The look of the kit's mods, in one place: flat surfaces, cards with a thin edge, filled pills, quiet secondary text,
// Segoe UI with Consolas for numbers. Copied into the other mods by src/sync.py: change it here only.
// Herdr's own theme still says whether it is dark or light, and gives every colour not named here (the terminal
// colours that diffs, git states and file types use).
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme as herdr, settings, fonts, checking } from "herdr";

// The text is a step quieter than Pulse's own (f2f3f5), which was too bright for whole pages of it.
// `selected` is the accent at a fifth over the panel: the row Enter acts on, told from `hover`, the row under the mouse.
const DARK = { bg: "#111214", panel: "#191b1e", hover: "#2b2e33", selected: "#2a4039", edge: "#303337", fg: "#d5d8dd", sub: "#a8adb6", dim: "#7f858f",
  green: "#70d5a3", orange: "#ffb66b", red: "#ff8386", soft: "#202327", ink: "#111214" };
const LIGHT = { bg: "#f5f6f8", panel: "#ffffff", hover: "#e5e9ed", selected: "#cfe3da", edge: "#dce0e5", fg: "#1c2026", sub: "#5e6672", dim: "#717985",
  green: "#117448", orange: "#995400", red: "#c02f3c", soft: "#f1f3f5", ink: "#ffffff" };

// The fonts where the machine has them, else the app's own.
let families = null;
function family(name) {
  if (!families) { try { families = new Set(fonts()); } catch { return null; } }
  return families.has(name) ? name : null;
}

// Herdr's names for the colours with this look's values, so a view that uses t.border or t.muted follows without
// a change of its own. `panel` is a card, `soft` a pill at rest or a field, `ui` and `num` the fonts.
export function theme() {
  const c = settings()?.dark === false ? LIGHT : DARK;
  return { ...herdr(), background: c.bg, surface: c.panel, canvas: c.bg, popover: c.bg, raised: c.panel, panel: c.panel, soft: c.soft,
    hover: c.hover, selected: c.selected, border: c.edge, input: c.edge, foreground: c.fg, muted: c.sub, dim: c.dim,
    accent: c.green, accent_foreground: c.ink, working: c.orange, blocked: c.red, done: c.green, idle: c.sub,
    ui: family("Segoe UI"), num: family("Consolas") };
}

const font = name => el => name ? el.font_family(name) : el;
// A view's root: the page colour, the text and its font.
export const page = (el, t) => font(t.ui)(el.bg(t.background).text_color(t.foreground));
// A card: the panel colour with a thin edge.
export const card = (el, t) => el.rounded(10).border(1).border_color(t.border).bg(t.panel);
// A button, a filter or a tab: filled, and lighter while it is on.
export const pill = (el, on, t) => el.rounded(7).bg(on ? t.hover : t.soft).text_color(on ? t.foreground : t.muted);
// Numbers that stand in columns.
export const num = (el, t) => font(t.num)(el);

// Shows an error of a view's render in the kit's own look, with what is needed to report it, instead of Herdr's dialog.
// `herdr-app check` still sees the error itself. A render over Herdr's time limit cannot be caught: Herdr shows that.
export function guard(View) {
  const render = View.prototype.render;
  View.prototype.render = function (...args) {
    try { return render.apply(this, args); } catch (e) {
      if (checking()) throw e;
      const t = theme(), text = `${View.name}: ${e?.message ?? e}\n${String(e?.stack ?? "").trim()}`;
      return page(v_flex(), t).size_full().items_center().justify_center().p(16).text_size(13)
        .child(card(v_flex(), t).w_full().max_w(560).p(16).gap(10)
          .child(h_flex().gap(8).items_center().child(div().size(8).flex_none().rounded(4).bg(t.blocked)).child(div().font_semibold().child("This view ran into an error")))
          .child(num(div(), t).text_size(12).text_color(t.muted).child(text.slice(0, 900)))
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).text_size(12).text_color(t.dim).child("It is drawn again with the next change."))
            .child(pill(h_flex(), true, t).id("kit-error-copy").px(10).h(26).flex_none().items_center().cursor_pointer().text_size(12)
              .on_click((_e, cx) => cx.write_to_clipboard(text)).child("Copy details"))));
    }
  };
}
