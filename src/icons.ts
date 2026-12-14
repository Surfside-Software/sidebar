import type { Html } from "effect/ui/html";

const paths = {
  tools:
    "M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M13 17a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  send: "M3 4l18 8-18 8 3-8z M6 12h15",
  chevron: "m6 9 6 6 6-6",
  arrow: "m9 6 6 6-6 6",
};

/** Decorative line icons inherit their control's colour. */
export const icon = <M>(h: Html.H<M>, name: keyof typeof paths) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: "18",
      height: "18",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.75",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(h.path.attr("d", paths[name]));
