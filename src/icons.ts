import type { Html } from "effect/ui/html";

const paths = {
  inbox: "M3 13 6 4h12l3 9v7H3z M3 13h5l2 3h4l2-3h5",
  check: "M8 12l3 3 6-7 M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  open: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 8v4l3 2",
  hash: "M10 3 6 21M18 3l-4 18M4 9h17M3 15h17",
  plus: "M12 5v14M5 12h14",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  chat: "M20 15a3 3 0 0 1-3 3H9l-6 3V7a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3z",
  file: "M5 3h9l5 5v13H5z M13 3v6h6 M9 13h6m-6 4h4",
  back: "M20 12H4m7-7-7 7 7 7",
  send: "M3 4l18 8-18 8 3-8z M6 12h15",
  arrow: "m9 6 6 6-6 6",
  laptop: "M4 5h16v12H4z M2 20h20",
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
